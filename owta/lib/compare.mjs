// owta/lib/compare.mjs —— 两组世界跑完之后的对照器。
//
// 为什么要单独一个：定律改完，人最容易被自己的结论说服（「我看它就是变了」）。
// 判据必须先写死、再由一段代码算，不能事后肉眼调。
//
// 度量用总变差距离（TVD = 半个各动作占比差的绝对值之和，范围 0..1）：
// 它比「某一项涨了」严格 —— 一项涨必然有另一项跌，单独看涨会高估变化。

import { readHistory } from './world.mjs';

export const COMPARE_CONTRACT = 'owta-compare/1';

/** 判据：总变差小于这个数，说明个体根本没感觉到这条定律。 */
export const TVD_LIMIT = 0.2;

/** 这几件事在对照里单独点名（它们就是经济活着没活着的体温）。 */
export const KEY_ACTIONS = ['write', 'read', 'answer', 'predict', 'buy', 'claim'];

function rowsOf(root) {
  const raw = readHistory(root);
  if (!raw) return [];
  return raw.split(String.fromCharCode(10)).filter(Boolean).map((l) => {
    try { return JSON.parse(l); } catch { return null; }
  }).filter(Boolean);
}

/** 一组世界的画像：动作分布、关键计数、参与人数、轮数。 */
export function profile(root) {
  const rows = rowsOf(root);
  const dist = {};
  const byAgent = {};
  const rounds = new Set();
  for (const r of rows) {
    const a = String(r.action || 'unknown');
    dist[a] = (dist[a] || 0) + 1;
    if (r.by) byAgent[r.by] = (byAgent[r.by] || 0) + 1;
    if (r.round != null) rounds.add(Number(r.round));
  }
  const total = rows.length;
  return {
    root,
    total,
    dist,
    key: Object.fromEntries(KEY_ACTIONS.map((a) => [a, dist[a] || 0])),
    agents: Object.keys(byAgent).length,
    byAgent,
    rounds: rounds.size ? Math.max(...rounds) + 1 : 0,
  };
}

/** 两组世界的行为分布差异。 */
export function compareRoots(rootA, rootB, opts = {}) {
  const a = profile(rootA);
  const b = profile(rootB);
  const names = Array.from(new Set([...Object.keys(a.dist), ...Object.keys(b.dist)])).sort();
  const rows = names.map((name) => {
    const ca = a.dist[name] || 0;
    const cb = b.dist[name] || 0;
    const pa = a.total ? ca / a.total : 0;
    const pb = b.total ? cb / b.total : 0;
    return { name, a: ca, b: cb, pa, pb, delta: pb - pa };
  }).sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta) || (y.a + y.b) - (x.a + x.b));
  const tvd = rows.reduce((s, r) => s + Math.abs(r.delta), 0) / 2;
  const enough = a.total > 0 && b.total > 0;
  return {
    contract: COMPARE_CONTRACT,
    a: { ...a, label: opts.labelA || 'A' },
    b: { ...b, label: opts.labelB || 'B' },
    rows,
    tvd,
    limit: TVD_LIMIT,
    felt: enough ? tvd >= TVD_LIMIT : null,
    note: enough ? null : '有一边一次动作都没有，比不了 —— 不是「没变化」，是没有数据',
  };
}

const pp = (x) => (x >= 0 ? '+' : '') + Math.round(x * 100) + 'pp';
const pct = (x) => Math.round(x * 100) + '%';

export function formatCompare(r) {
  const out = [];
  out.push('对照 ' + r.a.label + '：' + r.a.agents + ' 人 · ' + r.a.rounds + ' 轮 · ' + r.a.total + ' 次动作');
  out.push('对照 ' + r.b.label + '：' + r.b.agents + ' 人 · ' + r.b.rounds + ' 轮 · ' + r.b.total + ' 次动作');
  if (!r.rows.length) return out.concat(['', '两边都没有动作记录 —— 先确认 root 指对了']).join(String.fromCharCode(10));
  out.push('');
  const w = Math.max(6, ...r.rows.map((x) => x.name.length));
  out.push('动作'.padEnd(w + 2) + 'A'.padEnd(12) + 'B'.padEnd(12) + '占比差');
  for (const x of r.rows) {
    out.push(x.name.padEnd(w + 2) + ((x.a + ' ' + pct(x.pa)).padEnd(12)) + ((x.b + ' ' + pct(x.pb)).padEnd(12)) + pp(x.delta));
  }
  out.push('');
  out.push('总变差 TVD = ' + r.tvd.toFixed(3) + '（判据线 ' + r.limit.toFixed(2) + '）');
  if (r.note) out.push('比不了：' + r.note);
  else if (r.felt) out.push('结论：个体感觉到了这条定律 —— 行为分布真的变了。');
  else out.push('结论：没感觉到。这条定律改的是账，不是它们看得见的东西 —— 换一种说法重写，别加力度。');
  const kb = r.b.key;
  out.push('');
  out.push('关键行为（B 相对 A）：' + KEY_ACTIONS.map((k) => k + ' ' + (r.a.key[k] || 0) + '→' + (kb[k] || 0)).join(' · '));
  return out.join(String.fromCharCode(10));
}

