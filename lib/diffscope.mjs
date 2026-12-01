// lib/diffscope.mjs —— 增量视野（吸收 CodeRabbit 的第一性做法：只审改动面）
//
// 为什么：全仓审查在每次 PR 上都跑一遍，等于把「没改的代码」当成待审材料 ——
// 父审的注意力被摊薄到几万行里，真正改的那 30 行反而没人细看。
// 商业产品的做法是：PR 给你一个 diff，审查就只在这个 diff 上说话。
//
// 这里提供三样东西：
//   1. changedFiles()：改了哪些文件（含增删行数），给人看的一行摘要；
//   2. diffScope()：把 diff 压成「带行号的改动片段」，可直接进父审提示词；
//   3. scopeOneLiner()：一句话报规模，不占上下文。
//
// 纪律：这不是「审得更少」，是「审得准」。改到依赖方而不自知，正是要抓的东西。

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

function git(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  if (r.status !== 0) return { ok: false, err: (r.stderr || '').trim().split('\n')[0] || ('git ' + args.join(' ') + ' 失败'), out: '' };
  return { ok: true, err: '', out: r.stdout || '' };
}

/** 改了哪些文件。[{path, status, add, del}]；status = M/A/D/R。 */
export function changedFiles(cwd, opts = {}) {
  const base = String(opts.base || 'HEAD');
  const numstat = git(cwd, ['diff', '--numstat', base]);
  const names = git(cwd, ['diff', '--name-status', base]);
  if (!numstat.ok) return { ok: false, err: numstat.err, files: [] };
  const stat = new Map();
  for (const line of numstat.out.split('\n')) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const add = parts[0] === '-' ? 0 : Number(parts[0]) || 0;
    const del = parts[1] === '-' ? 0 : Number(parts[1]) || 0;
    stat.set(parts[2], { add, del });
  }
  const files = [];
  for (const line of (names.ok ? names.out : '').split('\n')) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    const status = (parts[0] || 'M')[0];
    const p = parts[parts.length - 1];
    const s = stat.get(p) || { add: 0, del: 0 };
    files.push({ path: p, status, add: s.add, del: s.del });
  }
  if (!files.length) {
    for (const [p, s] of stat) files.push({ path: p, status: 'M', add: s.add, del: s.del });
  }
  files.sort((a, b) => (b.add + b.del) - (a.add + a.del) || (a.path < b.path ? -1 : 1));
  // 未跟踪文件也算「这次改的」：新人新文件不进 diff，但父审必须知道它存在。
  const untracked = git(cwd, ['ls-files', '--others', '--exclude-standard']);
  if (untracked.ok) {
    for (const p of untracked.out.split('\n').map((x) => x.trim()).filter(Boolean)) {
      if (files.some((f) => f.path === p)) continue;
      // 新文件没有 diff 正文，但「它有多少行」父审必须知道 —— 否则 300 行的新模块会被当成一行改动。
      let add = 0;
      try {
        const abs = path.join(cwd, p);
        const st = fs.statSync(abs);
        if (st.size <= 4 * 1024 * 1024) {
          const lines = fs.readFileSync(abs, 'utf8').split('\n');
          if (lines.length && lines[lines.length - 1] === '') lines.pop(); // 末尾换行不算一行
          add = lines.length;
        }
      } catch { add = 0; }
      files.push({ path: p, status: '?', add, del: 0 });
    }
  }
  return { ok: true, err: '', base, files };
}

/**
 * 把 diff 压成可直接进提示词的片段。
 * opts: { base, maxChars=8000, context=2, only:[...] }
 */
export function diffScope(cwd, opts = {}) {
  const base = String(opts.base || 'HEAD');
  const maxChars = Number(opts.maxChars) > 0 ? Number(opts.maxChars) : 8000;
  const ctx = Number.isFinite(Number(opts.context)) ? Number(opts.context) : 2;
  const ch = changedFiles(cwd, { base });
  if (!ch.ok) return { ok: false, err: ch.err, text: '', files: [], chars: 0 };
  const only = Array.isArray(opts.only) && opts.only.length ? new Set(opts.only) : null;
  const targets = ch.files.filter((f) => f.status !== '?' && (!only || only.has(f.path))).map((f) => f.path);
  let raw = '';
  if (targets.length) {
    const d = git(cwd, ['diff', '-U' + ctx, '--no-color', '--no-ext-diff', base, '--'].concat(targets));
    raw = d.ok ? d.out : '';
  }
  // 只留三段有用的：文件头（+++ b/path）、hunk 头、正负行。index/diff --git 这些是噪音。
  const keep = [];
  let kept = 0;
  let truncated = 0;
  for (const line of raw.split('\n')) {
    let out = null;
    if (line.startsWith('--- a/') || line.startsWith('--- /dev/null')) continue;
    if (line.startsWith('+++ b/')) out = '### ' + line.slice(6);
    else if (line.startsWith('+++ /dev/null')) out = '（整个文件被删了）';
    else if (line.startsWith('@@')) out = line;
    else if (line.startsWith('+') || line.startsWith('-') || line.startsWith(' ')) out = line;
    else if (line.startsWith('new file mode')) out = '（新文件）';
    else if (line.startsWith('deleted file mode')) out = '（删除文件）';
    if (out === null) continue;
    if (kept + out.length + 1 > maxChars) { truncated += 1; continue; }
    keep.push(out);
    kept += out.length + 1;
  }
  // 未跟踪文件没有 diff 正文，至少把名字和行数告诉父审。
  for (const f of ch.files) {
    if (f.status !== '?') continue;
    keep.push('### ' + f.path + '（未跟踪的新文件，没有 diff 正文）');
  }
  const head = '改动面：' + ch.files.length + ' 个文件（base ' + base + '）'
    + (truncated ? '，有 ' + truncated + ' 行因为预算被略过' : '');
  const text = [head].concat(keep).join('\n');
  return {
    ok: true, err: '', base, files: ch.files, chars: text.length,
    approxTokens: Math.round(text.length / 2.6), truncated, text,
  };
}

/** 一句话版：只报规模。 */
export function scopeOneLiner(scope) {
  if (!scope || !scope.ok) return '改动面：算不出来（' + ((scope && scope.err) || '未知') + '）';
  const add = scope.files.reduce((n, f) => n + f.add, 0);
  const del = scope.files.reduce((n, f) => n + f.del, 0);
  return '改动面 ' + scope.files.length + ' 个文件 · +' + add + ' −' + del
    + ' · ' + scope.chars + ' 字（≈' + scope.approxTokens + ' token）';
}
