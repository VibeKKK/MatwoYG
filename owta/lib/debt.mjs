// owta/lib/debt.mjs —— S5 债役：允许赊账，欠下的工力要能被追讨。
//
// 对应的人类史机制（只改物理，不写规则）：
//   工力不够时向别人借        = 借贷 / 高利贷
//   借了要还，还不上就是依附   = 债务奴役 / 债权关系
//   死了先抵给债主，剩下才给子代 = 破产清算优先于血亲继承
//
// 这一层刻意做成「纯函数 + 一层薄 IO」：
//   纯函数（makeDebt/addDebt/openDebts/totalDebt/repay/settleOnDeath）不碰文件，
//   好测、好反悔；readDebts/writeDebts 才是那层薄 IO。
//   账本落 <worldRoot>/.swarm/debts.json，与 writers.json 同一个地方。
import fs from 'node:fs';
import path from 'node:path';

export const DEBT_FILE = 'debts.json';

/** 借一笔。金额必须是正数，否则记 0（宁可账面难看，也不要负数把账翻过来）。 */
export function makeDebt({ from, to, amount, tile, round } = {}) {
  const amt = Number(amount);
  return {
    from: from == null ? null : String(from),
    to: to == null ? null : String(to),
    amount: Number.isFinite(amt) && amt > 0 ? amt : 0,
    tile: tile == null ? null : String(tile),
    round: Number.isFinite(Number(round)) ? Number(round) : null,
    paid: 0,
    status: 'open',
  };
}

/** 追加一笔（不改入参）。脏数据直接丢弃 —— 债账里一条 NaN 会把后面所有结算算成一锅粥。 */
export function addDebt(list, debt) {
  const arr = Array.isArray(list) ? list.slice() : [];
  if (!debt || typeof debt !== 'object') return arr;
  if (!debt.from || !debt.to || !(Number(debt.amount) > 0)) return arr;
  arr.push({
    from: debt.from,
    to: debt.to,
    amount: Number(debt.amount),
    tile: debt.tile == null ? null : debt.tile,
    round: debt.round == null ? null : debt.round,
    paid: Number(debt.paid) || 0,
    status: debt.status === 'paid' ? 'paid' : 'open',
  });
  return arr;
}

export function openDebts(list, who) {
  const arr = Array.isArray(list) ? list : [];
  return arr.filter((d) => d && d.from === who && d.status === 'open');
}

export function totalDebt(list, who) {
  return openDebts(list, who).reduce((s, d) => s + Math.max(0, Number(d.amount) - Number(d.paid || 0)), 0);
}

/** 还款：按先后顺序冲抵（先欠的先还）。返回新数组与这次没冲掉的余额。 */
export function repay(list, opts) {
  const { from, amount } = opts || {};
  const arr = Array.isArray(list) ? list.map((d) => ({ ...d })) : [];
  let left = Number(amount);
  if (!Number.isFinite(left) || left <= 0) return { list: arr, remaining: Math.max(0, Number(amount) || 0) };
  for (const d of arr) {
    if (left <= 0) break;
    if (!d || d.from !== from || d.status !== 'open') continue;
    const owed = Math.max(0, Number(d.amount) - Number(d.paid || 0));
    const pay = Math.min(owed, left);
    d.paid = Number(d.paid || 0) + pay;
    left -= pay;
    if (d.paid >= Number(d.amount)) d.status = 'paid';
  }
  return { list: arr, remaining: Math.max(0, left) };
}

/**
 * 死亡清算：地先抵债，剩下的才轮到子代。
 * 返回 { list, toCreditor:[{tile,to,amount}], remainder:[tile…] }，不改入参。
 * 债的先后顺序 = 数组顺序（先欠的先抵），同一块地不重复抵。
 */
export function settleOnDeath(list, opts) {
  const { who, tiles } = opts || {};
  const arr = Array.isArray(list) ? list.map((d) => ({ ...d })) : [];
  const pool = Array.isArray(tiles) ? tiles.filter(Boolean).slice() : [];
  const toCreditor = [];
  let idx = 0;
  for (const d of arr) {
    if (!d || d.from !== who || d.status !== 'open') continue;
    const owed = Math.max(0, Number(d.amount) - Number(d.paid || 0));
    if (owed <= 0) continue;
    // 一块地抵这笔债剩下的全部（世界里的地没有价格，债也不是按块借的 —— 能抵多少算多少）
    if (idx >= pool.length) break;
    const tile = pool[idx];
    idx += 1;
    d.paid = Number(d.amount);
    d.status = 'paid';
    d.settledBy = { tile, at: null };
    toCreditor.push({ tile, to: d.to, amount: owed });
  }
  return { list: arr, toCreditor, remainder: pool.slice(idx) };
}

// ---------- 薄 IO（只有这三个函数碰文件） ----------

function debtsFile(root) {
  return path.join(root, '.swarm', DEBT_FILE);
}

export function readDebts(root) {
  try {
    const raw = fs.readFileSync(debtsFile(root), 'utf8');
    const j = JSON.parse(raw);
    return Array.isArray(j) ? j : [];
  } catch {
    return [];
  }
}

export function writeDebts(root, list) {
  const arr = Array.isArray(list) ? list : [];
  try {
    fs.mkdirSync(path.join(root, '.swarm'), { recursive: true });
    fs.writeFileSync(debtsFile(root), JSON.stringify(arr, null, 2), 'utf8');
    return true;
  } catch {
    return false;
  }
}

/** 一行人类可读的账：谁欠谁多少、几笔还开着。 */
export function formatDebts(list) {
  const arr = Array.isArray(list) ? list : [];
  const open = arr.filter((d) => d && d.status === 'open');
  if (!open.length) return '债账：没有人欠东西（' + arr.length + ' 条历史记录）';
  const byBorrower = {};
  for (const d of open) {
    const owed = Math.max(0, Number(d.amount) - Number(d.paid || 0));
    byBorrower[d.from] = (byBorrower[d.from] || 0) + owed;
  }
  const lines = Object.entries(byBorrower)
    .sort((a, b) => b[1] - a[1])
    .map(([who, sum]) => '  ' + who + ' 欠 ' + sum);
  return ['债账：' + open.length + ' 笔未清 · ' + Object.keys(byBorrower).length + ' 个负债人'].concat(lines).join('\n');
}
