// lib/artifact-index.mjs —— 把「跑过的产物」编成索引，让它们能被第二次读到。
//
// 为什么这件事归适配层：只有它同时知道两个引擎产物的形状，也只有它给每份产物算了稳定 ID。
// 索引不评价产物好坏，只做一件客观的事：把它放进三档之一。
//
// 三档（客观，不是评分）：
//   verifiable  有机器可读的裁定（judged=true）
//   replayable  没有裁定，但能重算出同样的东西（有 seed 或有快照钉住的行号）
//   prose-only  两样都没有 —— 只剩一段散文，谁也没法核对
//
// 三档之外还有一层：认不出的目录（只有 notes.md 之类）不算产物，只计数。

import fs from 'node:fs';
import { flattenRow } from './index-query.mjs';
import path from 'node:path';
import { engines, sniff, stableId } from './adapter.mjs';

export const INDEX_CONTRACT = 'matwoyg-index/1';
export const TIERS = ['verifiable', 'replayable', 'prose-only'];

const listDirs = (p) => {
  try { return fs.readdirSync(p, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => path.join(p, d.name)); }
  catch { return []; }
};

// 裁定书存在 ≠ 有人判过。2026-11-28 实测：.atw/fanout/20261126-180935 的 VERDICT.json
// 自己写着 state=unreviewed、PASS 0 / REVISE 0 / unreviewed 2，而 check 仍报「可核 · 有裁定」、
// 退出码 0 —— 一份 0 张票的裁定书被当成了「有人核过」。这是本项目最反对的那类假答案：
// 它不撒谎，它把「没人核」显示成「核过了」。
// 判据改成：有裁定文件，且里面至少一张真票（PASS 或 REVISE）。0 张票 = 没人核，只能往下档降。
export function verdictVotes(result) {
  const c = (result && result.verdictCounts) || null;
  if (!c || typeof c !== 'object') return null; // 老产物没 counts：不追溯改命，维持原判
  const n = Number(c.PASS || 0) + Number(c.REVISE || 0);
  return Number.isFinite(n) ? n : null;
}

// 一份 EngineResult 落在哪一档。判据只有两个字段，不引入任何主观分。
export function tierOf(result) {
  const r = result || {};
  const votes = verdictVotes(r);
  // 父审是 injected（宿主模型就地代跑）时，票再多也不算「可核」：那是自己判自己，
  // 没有第二个通道的可核对引文。不剥这一层，这类产物会被记成 verifiable 骗过统计。
  const selfJudged = r.reviewLane === 'injected' || r.reviewSource === 'injected' || r.injectedReview === true;
  if (r.judged && !selfJudged && (votes === null || votes > 0)) return 'verifiable';
  if (r.reproducible && r.reproducible.ok) return 'replayable';
  return 'prose-only';
}

// 顶层缺口里最该先修的那一件 —— 按出现次数，不按我猜的重要性。
export function topGap(rows) {
  const count = {};
  for (const r of rows) for (const g of r.gaps) { const k = g.slice(0, 42); count[k] = (count[k] || 0) + 1; }
  const best = Object.entries(count).sort((a, b) => b[1] - a[1])[0];
  return best ? { gap: best[0], n: best[1] } : null;
}

// 扫一批目录。认不出的只计数，不伪造行。
export function indexOf(roots, opts = {}) {
  const list = (Array.isArray(roots) ? roots : [roots]).filter(Boolean).map((p) => path.resolve(p));
  const reg = engines();
  const base = opts.base ? path.resolve(opts.base) : null;
  const rows = [];
  const unknown = [];
  for (const dir of list) {
    for (const d of listDirs(dir)) {
      const eng = sniff(d);
      if (!eng) { unknown.push(d); continue; }
      let r;
      try { r = reg.get(eng).ingest(d); } catch (e) { unknown.push(d); continue; }
      const where = base ? path.relative(base, d).replace(/\\/g, '/') : d;
      rows.push({
        id: stableId(r),
        engine: r.engine,
        where,
        tier: tierOf(r),
        ok: !!r.ok,
        n: r.n == null ? (r.units || []).length : r.n,
        reproducible: r.reproducible ? { ok: !!r.reproducible.ok, how: r.reproducible.how } : null,
        gaps: r.gaps || [],
      });
    }
  }
  rows.sort((a, b) => (a.engine + a.where).localeCompare(b.engine + b.where));
  const buckets = {};
  for (const t of TIERS) buckets[t] = rows.filter((r) => r.tier === t).length;
  const byEngine = {};
  for (const r of rows) {
    const e = (byEngine[r.engine] = byEngine[r.engine] || { n: 0, units: 0, tiers: {} });
    e.n += 1;
    e.units += r.n || 0;
    e.tiers[r.tier] = (e.tiers[r.tier] || 0) + 1;
  }
  return {
    contract: INDEX_CONTRACT,
    at: new Date().toISOString(),
    roots: list,
    rows,
    total: rows.length,
    unrecognised: unknown.length,
    buckets,
    byEngine,
    units: rows.reduce((s, r) => s + (r.n || 0), 0),
    topGap: topGap(rows),
    note: '索引不评价好坏，只把每份产物放进三档之一 —— 有裁定 / 能重算 / 只剩散文。',
  };
}

export function writeIndex(file, idx) {
  const p = path.resolve(file);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const head = ['# ' + INDEX_CONTRACT + ' ' + idx.at + '  共 ' + idx.total + ' 份（认不出 ' + idx.unrecognised + '）'];
  // 落盘写扁平行（index-query 定义），不再只写 6 个字段 —— 否则「为什么不能重算」
  // 在落盘那一刻就丢了，想看交叉表只能重扫磁盘。
  const body = idx.rows.map((r) => JSON.stringify(flattenRow(r)));
  fs.writeFileSync(p, head.concat(body).join(String.fromCharCode(10)) + String.fromCharCode(10));
  return { ok: true, file: p, lines: body.length };
}

export function formatIndex(idx) {
  const L = [];
  L.push('中间适配层 · 索引 ' + idx.total + ' 份产物');
  for (const e of Object.keys(idx.byEngine).sort()) {
    const v = idx.byEngine[e];
    const t = TIERS.map((k) => k + ' ' + (v.tiers[k] || 0)).join(' / ');
    L.push('  ' + e.padEnd(6) + ' ' + String(v.n).padStart(4) + ' 份  ' + String(v.units).padStart(5) + ' 单元   ' + t);
  }
  L.push('  ' + '认不出'.padEnd(6) + ' ' + String(idx.unrecognised).padStart(4) + ' 个目录（结构不像任何一个引擎的产物，不计入）');
  if (idx.topGap) L.push('  最该先修：' + idx.topGap.gap + '（' + idx.topGap.n + ' 份）');
  L.push('');
  L.push('  ' + idx.note);
  return L.join(String.fromCharCode(10));
}