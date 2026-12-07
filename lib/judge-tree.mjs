// lib/judge-tree.mjs —— G3：置信门控 + 早停 + 树形账（depth / budget / lineage）。
//
// 为什么这三件要放一处：它们是同一句话的三个面 ——
// 「这一层够不够硬，硬到下一位判官（或下一层递归）值得为它花一次模型调用」。
// 分开写就会各自漂：门控说 90% 才加深、早停说 80% 就停、账又说没记 calls，
// 事后没人能复算「这次为什么停了」。
//
// 铁律：这里全是纯函数，不读盘、不调模型 —— 门控自己必须先能被机械核验。

export const CONF = {
  deepen: 0.9,   // 核过率 ≥90% 才允许加深（否则加深只是把不确定放大一层）
  human: 0.6,    // <60% 判「判不了」交人工，不许自动出结论
  earlyStop: 0.8, // 机械失败率 ≥80% 不进语义审（父审再便宜也不该读一堆编的引文）
};

/** 核过率 → 下一步动作。rate=null（一条可核行都没有）按 0 处理：空≠满分。 */
export function confidenceGate(rate, opts = {}) {
  const deepen = num(opts.deepen, CONF.deepen);
  const human = num(opts.human, CONF.human);
  const r = rate === null || rate === undefined ? 0 : Number(rate);
  if (!Number.isFinite(r)) return { action: 'human', rate: null, why: '核过率不是数字，判不了' };
  if (r >= deepen) return { action: 'deepen', rate: r, why: '核过率 ' + pct(r) + ' ≥ ' + pct(deepen) + '，这一层可信到可以加深' };
  if (r >= human) return { action: 'retry', rate: r, why: '核过率 ' + pct(r) + ' 在 ' + pct(human) + '–' + pct(deepen) + ' 之间，原地补一轮，不加深' };
  return { action: 'human', rate: r, why: '核过率 ' + pct(r) + ' < ' + pct(human) + '，判不了 —— 交人工队列，不许自动出结论' };
}

/** 早停：机械层先说「这批货连位置都对不上」，就别再花父审的钱读它。 */
export function earlyStopOf(children, opts = {}) {
  const maxFailRate = num(opts.maxFailRate, CONF.earlyStop);
  const list = Array.isArray(children) ? children.filter(Boolean) : [];
  if (!list.length) return { stop: true, failRate: 1, why: '一个子会话都没有' };
  let rows = 0;
  let failed = 0;
  let noFold = 0;
  for (const c of list) {
    const f = c.fold;
    if (!f || f.verdict === 'NOFOLD' || !f.total) { noFold += 1; continue; }
    rows += f.total;
    failed += Number(f.failed) || 0;
  }
  // 没有可核行 = 全员没交位置：这不是「失败率 0」，是最彻底的核不过。
  const failRate = rows ? failed / rows : 1;
  const stop = noFold === list.length || failRate >= maxFailRate;
  return {
    stop,
    failRate: +failRate.toFixed(4),
    rows,
    failed,
    noFold,
    why: stop
      ? (noFold === list.length
        ? '没有一个子会话给出可核对位置（' + noFold + '/' + list.length + '），早停不进语义审'
        : '机械失败率 ' + pct(failRate) + ' ≥ ' + pct(maxFailRate) + '，早停不进语义审')
      : '机械失败率 ' + pct(failRate) + ' 未达早停线',
  };
}

/** 树形账：一层派活必须能回答「我是第几层、我爸是谁、我花了多少」。 */
export function treeMeta(opts = {}) {
  const depth = Math.max(0, Math.floor(num(opts.depth, 0)));
  const depthMax = Math.max(1, Math.floor(num(opts.depthMax, 1)));
  const parent = opts.parentTaskId ? String(opts.parentTaskId) : null;
  const lineage = Array.isArray(opts.lineage) ? opts.lineage.map(String) : (parent ? [parent] : []);
  if (parent && lineage[lineage.length - 1] !== parent) lineage.push(parent);
  const children = Math.max(0, Math.floor(num(opts.children, 0)));
  const retries = Math.max(0, Math.floor(num(opts.retries, 0)));
  return {
    contract: 'atwo-tree/1',
    depth,
    depthMax,
    // 还能不能再往下长：这是机器判据，不是感觉
    canDeepen: depth < depthMax,
    parentTaskId: parent,
    lineage,
    budget: { children, calls: children + retries + (children ? 1 : 0), retries },
  };
}

function num(v, d) { const n = Number(v); return Number.isFinite(n) ? n : d; }
function pct(x) { return (x * 100).toFixed(0) + '%'; }
