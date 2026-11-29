/**
 * 世界侧的代价账：每轮一条，带墙钟 + 动作数 + 通过真值的条数。
 *
 * 为什么必须单独记：中间适配层要算「单位真值产出的代价」=(墙钟+token)/通过真值的改动数。
 * atwo 那边有 cost.jsonl，owta 这边原本只有 history.log（有动作、没时间）——
 * 一边有代价没真值、一边有真值没代价，两边都算不出来，配比表就只能永远等权。
 *
 * 真值取 clueRight：线索题的答案就在文件里，答对是可机械核对的，这是世界侧唯一硬的真值代理。
 * 它不是 Ground —— 名字里写清楚，别让人以为外部真值已经接上了。
 */
import fs from 'node:fs';
import path from 'node:path';

export const COSTLOG_CONTRACT = 'owta-costlog/1';

// 世界内容在 <root>/o 下（world.mjs 的 worldRoot），history.log 也在那儿。
// 代价账必须跟它放同一层 —— 放 <root>/ledger 会造出第二个「世界在哪」的答案，
// 而这套系统已经因为「两个入口对世界在哪有不同答案」吃过一次亏。
export function worldRootOf(root) {
  return path.join(String(root), 'o');
}

export function costPath(root) {
  return path.join(worldRootOf(root), 'ledger', 'cost.jsonl');
}

export function appendRound(root, rec) {
  const p = costPath(root);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const row = {
    contract: COSTLOG_CONTRACT,
    round: Number(rec.round) || 0,
    wallMs: Math.max(0, Number(rec.wallMs) || 0),
    actions: Number(rec.actions) || 0,
    clueRight: Number(rec.clueRight) || 0,
    at: new Date().toISOString(),
  };
  fs.appendFileSync(p, JSON.stringify(row) + String.fromCharCode(10));
  return row;
}

export function readRounds(root) {
  const p = costPath(root);
  if (!fs.existsSync(p)) return [];
  const out = [];
  for (const line of fs.readFileSync(p, 'utf8').split(String.fromCharCode(10))) {
    const s = line.trim();
    if (!s) continue;
    try { out.push(JSON.parse(s)); } catch { /* 半行不猜 */ }
  }
  return out;
}

export function totalsOf(root) {
  const rows = readRounds(root);
  const t = { rounds: rows.length, wallMs: 0, actions: 0, clueRight: 0 };
  for (const r of rows) {
    t.wallMs += Number(r.wallMs) || 0;
    t.actions += Number(r.actions) || 0;
    t.clueRight += Number(r.clueRight) || 0;
  }
  return t;
}