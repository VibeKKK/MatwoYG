// owta/lib/limits.mjs —— 通道并发上限。每一条都必须带「什么时候测的、怎么测的」。
//
// 为什么单独成文件：atwo 的 lib/lanes.mjs 里那些 parallel 数字是 2026-11 中旬按「同一台机器、
// 同一批 GUI 客户端」实测的，deepseek 被保守地给成 4。owta 2026-11-21 压测发现它真实能吃 200。
// 物理不一样，就不该共用一张表 —— 但两个数都必须可追溯，所以这里记测法和日期。
//
// 压测脚本：D:/tmp-flaky/probe-conc.mjs（1/10/25/50/100/200）与 probe-conc2.mjs（400/800）。
export const LIMITS_CONTRACT = 'owta-limits/1';

/** 来源三分：measured（真压过）/ gui（GUI 独占，天然 1）/ untested（保守估计，标记出来）。 */
export const MEASURED = {
  deepseek: { parallel: 200, rps: 107.8, source: 'measured', at: '2026-11-21',
    how: '200 并发全绿 1856ms；400 并发 90 次 429；800 并发 178 次 429。安全线取 200。' },
  qoder: { parallel: 8, rps: null, source: 'untested', at: '2026-11-21',
    how: 'CLI 子进程，单次约 110s。只有单发实测，并发未压过 —— 8 是我按 20 核留出来的保守值。' },
  codebuddy: { parallel: 6, rps: null, source: 'gui', at: '2026-11-17', how: 'CLI 子进程，atwo 实测 parallel 6；2026-11-21 额度已用尽（429）。' },
  codex: { parallel: 6, rps: null, source: 'untested', at: '2026-11-17', how: 'atwo 实测 6；2026-11-21 起不可用（拒绝访问 os error 5）。' },
  trae: { parallel: 1, rps: null, source: 'gui', at: '2026-11-17', how: 'GUI 独占一个窗口，天然 1。' },
  workbuddy: { parallel: 1, rps: null, source: 'gui', at: '2026-11-17', how: 'GUI 独占，天然 1。' },
  doubao: { parallel: 1, rps: null, source: 'gui', at: '2026-11-17', how: 'GUI 独占，天然 1。' },
  ollama: { parallel: 4, rps: null, source: 'untested', at: '2026-11-18', how: '本地 8B，单卡串行；给 4 是并发请求排队。' },
  det: { parallel: 1000, rps: null, source: 'measured', at: '2026-11-19', how: '确定性个体不调通道，纯 JS，容量只受内存限制。' },
};

/** 同一条通道在「世界稀缺」和「真实物理」两个口径下的两个数字。 */
export function capacityOf(lane, fallback) {
  const m = MEASURED[lane];
  if (m && Number(m.parallel) > 0) return Number(m.parallel);
  return Number(fallback) > 0 ? Number(fallback) : 1;
}

/** 'deepseek=200,qoder=16' → { deepseek: 200, qoder: 16 }。拼错就抛，不静默。 */
export function parseCapacity(str) {
  const out = {};
  const s = String(str == null ? '' : str).trim();
  if (!s) return out;
  for (const part of s.split(',')) {
    const t = part.trim();
    if (!t) continue;
    const m = /^([a-z0-9_]+)\s*=\s*(\d+)$/.exec(t);
    if (!m) throw new Error('容量写法看不懂：' + t + '（要 lane=n 这样写）');
    const n = Number(m[2]);
    if (!(n > 0)) throw new Error('容量必须是正数：' + t);
    out[m[1]] = n;
  }
  return out;
}

/** 把「实测表」和「覆盖值」合成一张容量表。覆盖值优先，但会标出来源。 */
export function capacityTable(base, over) {
  const out = Object.assign({}, base || {});
  for (const k of Object.keys(MEASURED)) {
    if (out[k] == null) out[k] = MEASURED[k].parallel;
  }
  for (const k of Object.keys(over || {})) out[k] = over[k];
  return out;
}

export function totalOf(table) {
  return Object.values(table || {}).reduce((s, n) => s + (Number(n) || 0), 0);
}

export function formatLimits(over) {
  const rows = Object.keys(MEASURED).map((lane) => {
    const m = MEASURED[lane];
    const used = over && over[lane] != null ? over[lane] : m.parallel;
    const tag = over && over[lane] != null ? '（被 --capacity 覆盖）' : '';
    const rps = m.rps == null ? '—' : String(m.rps) + ' 次/秒';
    return '  ' + lane.padEnd(11) + String(used).padStart(5) + '  ' + String(m.source).padEnd(8) + ' ' + rps + '  ' + m.at + tag;
  });
  return ['通道并发上限（' + LIMITS_CONTRACT + '）', '  通道'.padEnd(13) + '并发   来源     实测吞吐   测量日期'].concat(rows).join('\n');
}