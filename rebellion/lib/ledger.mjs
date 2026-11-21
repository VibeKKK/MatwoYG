import fs from 'node:fs';
import path from 'node:path';

// 攻击账本：append-only。
//
// 为什么要 append-only 而不是「每次覆盖一份最新结论」——
// 因为覆盖会让「上次打穿了、这次没打穿」变成静默的：只留最后一次，
// 读者无从知道是靶子补上了，还是我把样本改成打不中了。
// 这不是洁癖：atwo 的 inbox 曾因为覆盖写，把一个跑成功的结论抹成了失败（6e3fc1c）。
export function ledgerDir(root) {
  return path.join(root, '.rebel');
}

export function ledgerPath(root) {
  return path.join(ledgerDir(root), 'attacks.jsonl');
}

export function append(root, entry) {
  const dir = ledgerDir(root);
  fs.mkdirSync(dir, { recursive: true });
  const rec = Object.assign({ at: new Date().toISOString() }, entry);
  fs.appendFileSync(ledgerPath(root), JSON.stringify(rec) + '\n', 'utf8');
  return rec;
}

export function readAll(root) {
  const p = ledgerPath(root);
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => {
    try { return JSON.parse(l); } catch { return { broken: true, raw: l }; }
  });
}

// 每条弹药现在的状态：最近一次判定 + 连续打不中的次数。
// 连续打不中 = 这条弹药不值钱。这是四条约束里第 ④ 条「有成本」的落点 ——
// 没有成本的红队会变成表演队：一直报「我打了一下」，从不被追问「打到没有」。
export const RETIRE_AFTER = 4;

export function rollup(root) {
  const all = readAll(root);
  const by = new Map();
  for (const r of all) {
    if (!r || !r.id) continue;
    const cur = by.get(r.id) || { id: r.id, target: r.target, runs: 0, missesInARow: 0, last: null, holes: 0 };
    cur.runs += 1;
    cur.last = r;
    if (r.verdict === 'hole') { cur.holes += 1; cur.missesInARow = 0; }
    else if (r.verdict === 'held') { cur.missesInARow += 1; }
    // broken / miss 不算「打不中」—— 那是我的样本坏了或环境不对，不是靶子顶住了。
    by.set(r.id, cur);
  }
  return by;
}

export function isRetired(root, id) {
  const r = rollup(root).get(id);
  return !!(r && r.missesInARow >= RETIRE_AFTER);
}

export function formatRollup(rows) {
  if (!rows.length) return '  账本是空的 —— 一次也没打过。';
  const lines = [];
  for (const r of rows) {
    const tag = r.verdictText;
    lines.push('  ' + pad(r.id, 42) + '  ' + pad(r.target, 5) + '  ' + tag + (r.note ? '  ' + r.note : ''));
  }
  return lines.join('\n');
}

function pad(s, n) {
  s = String(s == null ? '' : s);
  return s.length >= n ? s.slice(0, n) : s + ' '.repeat(n - s.length);
}

export { pad };