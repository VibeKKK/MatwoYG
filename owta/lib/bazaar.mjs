// Bazaar —— 验收即货币。
//
// 这块要回答一个 owta 一直没答的问题：credits 到底代表什么。
// 之前我给的定义是「被读过就给钱」，真跑了 16 次动作，零次去挣 —— 因为「被读」是别人决定的，
// 个体既不能控制也不缺这份钱。一个自己挣不到、也花不掉的币，不是货币，是记分牌。
//
// 这里改成：**credits 是别人替你验收通过之后才进账的东西**。
// 关键差别是「谁来决定」——被读是运气，被验收是别人对你的判断做了背书。
// 而背书是会算错的，所以背书的人自己也要有信誉；背书错了，他的信誉掉。
//
// 三条硬规矩（都是为了让币有主）：
//   ① 自己不能给自己判 —— by === id 的结算一律拒，不进链。
//   ② 信誉只从审阅者来 —— 没人判过你，你信誉是 0，不是「默认及格」。
//   ③ 后代继承打折 —— 孩子从父母那里拿到的不是钱，是 0.8 倍的起点。
//
// 它读 Ground，只读。所有数都从链上现算：不存 acc.json，因为缓存一定和真相发散，
// 而一个会发散的账本比没有账本更坏 —— 它让人以为自己知道。
import fs from 'node:fs';
import path from 'node:path';
import { readChain, append, meter } from './ground.mjs';

export const PASS_SCORE = 1;
export const FAIL_SCORE = -1;
export const INHERIT = 0.8;
export const KIND_OF = { write: 'write', answer: 'answer', claim: 'claim' };

/**
 * 结算一次验收。verdict: 'pass' | 'fail'。
 * by 是判的人。自己判自己、或者没写 by，都不进链 —— 不是报错退出，是根本不记，
 * 因为「记了但不算」会让人以为发生过。
 */
export function settle(root, ev) {
  const id = String(ev.id || '').trim();
  const by = String(ev.by || '').trim();
  const verdict = String(ev.verdict || '').trim();
  if (!id) return { ok: false, exit: 2, reason: '要结算谁？给个 id' };
  if (verdict !== 'pass' && verdict !== 'fail') return { ok: false, exit: 2, reason: 'verdict 只能是 pass 或 fail（没有「差不多」）' };
  if (!by) return { ok: false, exit: 2, reason: '谁判的？（by 必填）没人背书的验收不算验收' };
  if (by === id) return { ok: false, exit: 4, reason: '自己不能给自己判 —— 这一条不进链，当没发生' };
  const e = append(root, { by, t: 'verdict', v: { id, verdict, kind: ev.kind || null, note: String(ev.note || '').slice(0, 300) } });
  return { ok: true, exit: 0, seq: e.seq, sig: e.sig, id, by, verdict };
}

/**
 * 一个人的信誉 = 别人给他判过的一切之和。没有任何一条 → 0。
 * 注意 0 不是「及格」，是「没人评过你」—— 这两件事在制度上必须分开。
 */
export function reputationOf(root, id) {
  let sum = 0;
  const rows = [];
  for (const e of readChain(root)) {
    if (!e || e.broken || e.t !== 'verdict') continue;
    const v = e.v || {};
    if (v.id !== id) continue;
    const d = v.verdict === 'pass' ? PASS_SCORE : (v.verdict === 'fail' ? FAIL_SCORE : 0);
    sum += d;
    rows.push({ seq: e.seq, by: e.by, verdict: v.verdict, delta: d, note: v.note || '', at: e.at });
  }
  return { id, score: sum, reviews: rows.length, rows, reviewed: rows.length > 0 };
}

/** 判过多少人 —— 信誉的另一半：一个从不被判的人也从不判别人，这种人不可信。 */
export function fairnessOf(root, id) {
  let pass = 0; let fail = 0;
  for (const e of readChain(root)) {
    if (!e || e.broken || e.t !== 'verdict' || e.by !== id) continue;
    if ((e.v || {}).verdict === 'pass') pass += 1; else fail += 1;
  }
  return { id, judged: pass + fail, pass, fail };
}

/**
 * 继承：新个体从父母那里拿到 0.8 倍的信誉起点。
 * 这不是转账 —— 父母的信誉不减。继承的是「社会的预期」，不是财产。
 */
export function inherit(root, parentId, childId) {
  const p = reputationOf(root, parentId);
  const start = Math.round(p.score * INHERIT * 1000) / 1000;
  const e = append(root, { by: parentId, t: 'birth', v: { child: childId, parent: parentId, inherited: start } });
  return { ok: true, exit: 0, seq: e.seq, child: childId, parent: parentId, inherited: start };
}

/** 一个人现在的「身价」= 信誉 × 被读次数 + 账面 credits。给 Bazaar 定价用，也是这个人值不值得雇的粗判。 */
export function priceOf(root, id, credits) {
  const rep = reputationOf(root, id).score;
  const reads = meter(root, id, 'write') + meter(root, id, 'answer');
  const c = Number(credits) || 0;
  return { id, reputation: rep, produced: reads, credits: c, price: Math.round((Math.max(0, rep) * 2 + reads * 0.5 + c) * 100) / 100 };
}

export function formatReputation(r) {
  if (!r.reviewed) return '  ' + r.id + '：还没有人判过他（信誉 0 —— 这不是及格，是没人背书）';
  const lines = ['  ' + r.id + '：信誉 ' + r.score + '（' + r.reviews + ' 次评审）'];
  for (const x of r.rows.slice(-6)) lines.push('    #' + x.seq + '  ' + x.by + ' 判 ' + x.verdict + (x.note ? '  ' + x.note : ''));
  return lines.join('\n');
}

export function formatSettle(s) {
  if (!s.ok) return '  没记：' + s.reason;
  return '  已记入事实层 #' + s.seq + '：' + s.by + ' 判 ' + s.id + ' ' + s.verdict;
}

export function formatPrice(p) {
  return '  ' + p.id + '：身价 ' + p.price + '（信誉 ' + p.reputation + ' × 2 + 产出 ' + p.produced + ' × 0.5 + 现金 ' + p.credits + '）';
}