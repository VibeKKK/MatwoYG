// owta/lib/market.mjs —— credits 的硬用途。
//
// 2026-11-20 两组真世界（codebuddy · 2 人 4 轮、2 人 5 轮）共 18 次动手，**零押注**。
// 查下来根因不是没人想读心，是 credits 买不到任何生存优势：
// 答对一题 +1，只能拿去立碑（2 点，纯表演）或者押注（纯赌博）。
// **一个只能拿去赌的货币，理性的人不会持有，也不会拿它去读心。**
//
// 所以这里只做一件事：让 credits 买得到命。
// 价格递增（1 → 2 → 4 → 8），不是平价 —— 平价会让最富的人永远不死，世界失去淘汰；
// 递增让最强者也终有一天买不起。这才是马尔萨斯，不是许愿池。
import { readVital, writeVital, BELLY_CAP_DEFAULT } from './world.mjs';
import { EXIT } from './cli-spec.mjs';

export const PRICE_BASE = 1;

// 第二件商品（2026-11-21）：memory —— 给自己的胃扩容。
//
// 胃是这个世界唯一「空间维度」的稀缺：读东西占自己的上下文预算。
// 但只能缩不能扩的稀缺是惩罚，不是经济 —— 所以给一条花 credits 换空间的路。
// 定价比 life 贵（3 起，翻倍）：命是要紧的，多记一点不是。
// 这两样一起构成 credits 的第一个真实用途：活下来，并且装得下更多。
export const MEMORY_GRANT = 1000;
export const MEMORY_PRICE_BASE = 3;

/** 这个世界卖的东西。以后真要加，必须能被外部事实证明（见 repair.mjs 的三条原则）。 */
export const WHAT = ['life', 'memory'];

/** 第 n 次买同一件东西的价钱。n 从 0 开始。 */
export function priceOf(n) {
  const k = Math.max(0, Number(n) || 0);
  return PRICE_BASE * Math.pow(2, k);
}

/** 每件东西可以有自己的起价：life 1 → 2 → 4 → 8，memory 3 → 6 → 12。 */
export function priceOfWhat(what, n) {
  const k = Math.max(0, Number(n) || 0);
  const base = String(what) === 'memory' ? MEMORY_PRICE_BASE : PRICE_BASE;
  return base * Math.pow(2, k);
}

/** 下一次买要多少钱 —— 个体得先知道贵不贵，才谈得上决策。 */
export function nextPrice(root, id, what) {
  const v = readVital(root, id);
  if (!v) return null;
  const n = (v.bought && v.bought[what]) || 0;
  return priceOfWhat(what, n);
}

/**
 * 买。目前只有 life 一件：把「连续记过」清零。
 * 不是无限命，是「这次没死成」—— 下一次记过照样从头开始数。
 * 不在这里记账：和 predict 一样，账由 act 统一写，一处写一处可追。
 */
export function buy(root, id, what) {
  const w = String(what || '').trim();
  if (!WHAT.includes(w)) {
    return { ok: false, exit: EXIT.USAGE, reason: '这个世界只卖 ' + WHAT.join(' / ') + '，不卖「' + w + '」' };
  }
  // readVital 对不存在的人会抛 WorldError（exit 3）。这里是市场不是身份部 ——
  // 买不成要回一个统一的形状，让调用方（act / CLI / 个体会话）不用分两套处理。
  let v = null;
  try { v = readVital(root, id); } catch { v = null; }
  if (!v) return { ok: false, exit: EXIT.REFUSED, reason: '世界还不认识你：' + id };
  if (v.status === 'dead') return { ok: false, exit: EXIT.REFUSED, reason: '死人买不回命 —— 钱得在还活着的时候花' };
  const n = (v.bought && v.bought[w]) || 0;
  const price = priceOfWhat(w, n);
  const credits = Number(v.credits) || 0;
  if (credits < price) {
    return { ok: false, exit: EXIT.REFUSED, reason: '买 ' + w + ' 要 ' + price + ' 点，你只有 ' + credits + ' 点（这是你第 ' + (n + 1) + ' 次买，越买越贵）' };
  }
  v.credits = credits - price;
  const beforeMisses = Number(v.misses) || 0;
  const beforeCap = v.belly ? Number(v.belly.cap) || 0 : 0;
  if (w === 'life') v.misses = 0;
  if (w === 'memory') {
    v.belly = Object.assign({ entries: [] }, v.belly || {});
    v.belly.cap = beforeCap + MEMORY_GRANT;
  }
  v.bought = Object.assign({}, v.bought || {}, { [w]: n + 1 });
  writeVital(root, id, v);
  return {
    ok: true, exit: EXIT.OK, what: w, paid: price, nth: n + 1,
    creditsLeft: v.credits, missesBefore: beforeMisses, misses: v.misses,
    capBefore: beforeCap, cap: w === 'memory' ? v.belly.cap : beforeCap,
    next: priceOfWhat(w, n + 1),
  };
}

export function formatBuy(r) {
  if (!r.ok) return '  买不成：' + r.reason;
  const head = '  买了 ' + r.what + '（第 ' + r.nth + ' 次），花掉 ' + r.paid + ' 点，剩 ' + r.creditsLeft + ' 点。';
  const tail = '下一次要买就要 ' + r.next + ' 点 —— 越买越贵。';
  if (r.what === 'memory') {
    return [head, '  脑子从 ' + (r.capBefore || 0) + ' 个字扩到 ' + r.cap + ' 个字。' + tail].join(String.fromCharCode(10));
  }
  return [head, '  记过从 ' + r.missesBefore + ' 清零。' + tail].join(String.fromCharCode(10));
}