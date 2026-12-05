/**
 * 合并层（刀二）· 2026-12-03
 *
 * 为什么要有这一层：fanout 早就把活儿派成多份了，但「多份怎么变成一件成品」这一环从来不存在 ——
 * 拼装只发生在纯文本答案上（lib/split.mjs 的 mergeParts 把几段话按片序贴起来），
 * 一旦每份都产出对真文件的改动（.atw/patches/*.patch），就没有任何东西知道两片是不是改了同一个文件。
 * 于是「并行」的收益只能在报告层面兑现，落不到代码上。
 *
 * 这一层的两条纪律：
 * 1. **不调模型**。合并是机械动作，谁改了哪一行都能复算；一旦让模型「帮我合一下」，
 *    冲突就被一段看着通顺的话吃掉了。
 * 2. **不确定就不合**。同一个文件被两片碰过，默认判冲突交人二选一，
 *    而不是赌「行号不重叠就能拼」。想赌的话显式给 allowDisjoint，并且结果里留痕。
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const MERGE_CONTRACT = 'atwo-merge/1';

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** 解析一份 unified diff：按文件切段，每段记下它碰到的旧文件行号区间。 */
export function parsePatch(text) {
  const src = String(text || '').replace(/\r\n/g, '\n');
  const lines = src.split('\n');
  const files = [];
  let cur = null;
  const flush = () => {
    if (!cur) return;
    if (cur.path) files.push(cur);
    cur = null;
  };
  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      flush();
      const m = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
      cur = {
        path: m ? m[2].trim() : '',
        raw: [line],
        hunks: [],
        newFile: false,
        deleted: false,
        binary: false,
      };
      continue;
    }
    if (!cur) continue;
    cur.raw.push(line);
    if (line.startsWith('--- ')) {
      if (line.trim() === '--- /dev/null') cur.newFile = true;
      continue;
    }
    if (line.startsWith('+++ ')) {
      if (line.trim() === '+++ /dev/null') cur.deleted = true;
      else if (!cur.path) cur.path = line.slice(4).trim().replace(/^[ab]\//, '');
      continue;
    }
    if (/^Binary files .* differ$/.test(line)) { cur.binary = true; continue; }
    const h = HUNK_RE.exec(line);
    if (h) {
      cur.hunks.push({
        oldStart: Number(h[1]),
        oldCount: h[2] == null ? 1 : Number(h[2]),
        newStart: Number(h[3]),
        newCount: h[4] == null ? 1 : Number(h[4]),
      });
    }
  }
  flush();
  return files;
}

function rangeOf(h) {
  const start = h.oldStart;
  const end = start + Math.max(h.oldCount, 1) - 1;
  return [start, end];
}

function overlaps(a, b) {
  const [a1, a2] = rangeOf(a);
  const [b1, b2] = rangeOf(b);
  return a1 <= b2 && b1 <= a2;
}

/**
 * 算一份合并计划。纯函数：不读盘、不调模型、不写文件。
 *
 * @param {Array<{id:string,text:string}>} parts 每份补丁（id 只用于指认，建议用 child-1 / lane 名）
 * @param {{allowDisjoint?:boolean}} opts allowDisjoint=true 时，同一文件里行号区间不重叠的两片才算可合
 */
export function planMerge(parts, opts = {}) {
  const allowDisjoint = opts.allowDisjoint === true;
  const list = (parts || []).filter((p) => p && String(p.text || '').trim());
  const byPath = new Map();
  for (const p of list) {
    for (const f of parsePatch(p.text)) {
      if (!byPath.has(f.path)) byPath.set(f.path, []);
      byPath.get(f.path).push({ id: String(p.id || 'part'), file: f });
    }
  }
  const files = [];
  const conflicts = [];
  for (const [path, owners] of byPath) {
    const ids = owners.map((o) => o.id);
    let section = owners.map((o) => o.file.raw.join('\n').replace(/\n+$/, '')).join('\n');
    const entry = { path, ids, hunks: owners.reduce((s, o) => s + o.file.hunks.length, 0), identical: false, overlap: false, mergeable: owners.length === 1 };
    if (owners.length > 1) {
      const sameBody = new Set(owners.map((o) => o.file.raw.join('\n').replace(/^index [0-9a-f]+\.\.[0-9a-f]+ .*$/m, ''))).size === 1;
      if (sameBody) {
        entry.identical = true;
        entry.mergeable = true;
        entry.note = '两片改出完全一样的字节，合并只留一份';
        section = owners[0].file.raw.join('\n').replace(/\n+$/, '');
      } else {
        let hit = null;
        for (let i = 0; i < owners.length && !hit; i += 1) {
          for (let j = i + 1; j < owners.length && !hit; j += 1) {
            const A = owners[i].file.hunks;
            const B = owners[j].file.hunks;
            for (const a of A) {
              for (const b of B) {
                if (overlaps(a, b)) { hit = { by: [owners[i].id, owners[j].id], at: rangeOf(a) }; break; }
              }
              if (hit) break;
            }
          }
        }
        entry.overlap = Boolean(hit);
        if (hit) {
          entry.mergeable = false;
          // 新建文件没有「行号」可讲：两片都 new file 时报「第 0-0 行」等于没说（2026-12-03 真跑见过）
          const allNew = owners.every((o) => o.file.newFile);
          const why = allNew
            ? '两片都新建了同一个文件（内容不同）—— 选一份：' + owners.map((o) => o.id).join(' / ')
            : '两片改到同一段行（' + hit.by.join(' 与 ') + ' 都在第 ' + hit.at[0] + '-' + hit.at[1] + ' 行）';
          conflicts.push({ path, ids, why, kind: allNew ? 'both-new' : 'overlap' });
        } else if (allowDisjoint) {
          entry.mergeable = true;
          entry.note = '两片同文件但行号不重叠，按 allowDisjoint 合';
        } else {
          entry.mergeable = false;
          conflicts.push({ path, ids, why: '两片都动了同一个文件（行号不重叠，但默认不合：合出来是两份意图的叠加，没人核过）', kind: 'same-file' });
        }
      }
    }
    entry.section = section;
    files.push(entry);
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  const kept = files.filter((f) => f.mergeable);
  const text = kept.map((f) => f.section).join('\n');
  return {
    contract: MERGE_CONTRACT,
    ok: conflicts.length === 0,
    parts: list.length,
    files,
    conflicts,
    merged: { text, files: kept.length, chars: text.length },
    skipped: files.filter((f) => !f.mergeable).map((f) => f.path),
  };
}

/** 人读的一段话。不吹：合了几份、卡了哪几份、为什么卡。 */
export function renderMerge(plan) {
  const p = plan || {};
  const out = [];
  out.push('合并 ' + (p.parts || 0) + ' 份 · 文件 ' + ((p.files || []).length) + ' 个 · 可直接合 ' + ((p.merged && p.merged.files) || 0) + ' 个');
  for (const f of p.files || []) {
    if (f.mergeable) {
      out.push('  ✓ ' + f.path + (f.ids.length > 1 ? '（' + f.ids.join(' + ') + '）' : '') + (f.note ? ' · ' + f.note : ''));
    }
  }
  for (const c of p.conflicts || []) {
    out.push('  ✗ ' + c.path + ' —— ' + c.why);
  }
  if (p.conflicts && p.conflicts.length) {
    out.push('', '卡住的这几个不自动合。要合就人来挑一份，或者给 --disjoint（只合行号不重叠的）。');
  }
  return out.join('\n');
}

// ────────────────────────────────────────────────────────────────────────────
// IO 那半边（2026-12-03 接进 atwo patch --merge）
//
// planMerge 保持纯函数（不读盘、不写盘），因为「合并该不该发生」这个判断必须能离线复算。
// 这一段只负责把判断落到盘上，并且把「打不打得上」交给 git 自己说 ——
// 我们不再自己实现一遍上下文匹配，那是 git 的活。
// ────────────────────────────────────────────────────────────────────────────

/**
 * 把几份补丁文件合起来。
 * @param {Array<{id:string,path:string}>} parts 补丁文件
 * @param {{cwd?:string, write?:boolean, check?:boolean, apply?:boolean, allowDisjoint?:boolean, stamp?:string}} opts
 *   write=true 才落盘（.atw/merges/<stamp>.patch）；check=true 跑 git apply --check；apply=true 真打（先 check 过）
 */
export function mergePatchFiles(parts, opts = {}) {
  const cwd = opts.cwd || process.cwd();
  const loaded = [];
  for (const p of parts || []) {
    const abs = path.isAbsolute(p.path) ? p.path : path.resolve(cwd, p.path);
    if (!fs.existsSync(abs)) return { ok: false, error: '读不到补丁：' + p.path, plan: null, written: null, check: null, applied: null };
    loaded.push({ id: String(p.id || path.basename(p.path, '.patch')), text: fs.readFileSync(abs, 'utf8'), path: p.path });
  }
  const plan = planMerge(loaded, { allowDisjoint: opts.allowDisjoint === true });
  let written = null;
  let check = null;
  let applied = null;
  if (opts.write && plan.ok && plan.merged.text) {
    const dir = path.join(cwd, '.atw', 'merges');
    fs.mkdirSync(dir, { recursive: true });
    const stamp = opts.stamp || new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const abs = path.join(dir, stamp + '.patch');
    fs.writeFileSync(abs, plan.merged.text + '\n');
    written = path.relative(cwd, abs);
  }
  if (opts.check && written) {
    const r = spawnSync('git', ['apply', '--check', written], { cwd, encoding: 'utf8' });
    check = { ok: r.status === 0, why: r.status === 0 ? null : String(r.stderr || r.stdout || '').trim() || null };
  }
  if (opts.apply && written && check && check.ok) {
    const r = spawnSync('git', ['apply', written], { cwd, encoding: 'utf8' });
    applied = { ok: r.status === 0, why: r.status === 0 ? null : String(r.stderr || r.stdout || '').trim() || null };
  } else if (opts.apply && written && check && !check.ok) {
    applied = { ok: false, why: '没通过 git apply --check，没打' };
  }
  return { ok: plan.ok, plan, written, check, applied };
}

