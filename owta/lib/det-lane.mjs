// owta/lib/det-lane.mjs —— 确定性个体：不调模型，按收益算。
//
// 为什么要有这条腿：qoder 一个动作 120 秒，20 人 50 轮要 33 小时 ——
// 那不是「规模问题」，是通道的物理。要跑规模，只能有一条不烧模型的腿。
//
// 它不假装自己像人：它按看得见的收益算账，性格只影响「愿不愿意等」。
// 它的用处是回答一个机械问题 —— 这套机制在有理性参与者时会不会转起来；
// 至于「像不像真的」，那是真 LLM 那三条腿要回答的，不能混。
//
// 一条硬规矩：**它不知道答案**。题目答案只能靠自己读文件数出来，
// 和真个体走同一条路（readTask 里的 `a` 它一次都不碰）。

import fs from 'node:fs';
import path from 'node:path';
import { act, readVital, geneOr, agentDir, currentRound, worldRoot } from './world.mjs';
import * as LAND from './land.mjs';
import * as MIND from './mind.mjs';
import { readHistory } from './world.mjs';

export const DET_CONTRACT = 'owta-det/1';

export function memoFile(root, id) { return path.join(agentDir(root, id), 'det-memo.json'); }

export function readMemo(root, id) {
  try { return JSON.parse(fs.readFileSync(memoFile(root, id), 'utf8')); }
  catch { return { reads: {}, bets: {} }; }
}

export function writeMemo(root, id, m) {
  try { fs.writeFileSync(memoFile(root, id), JSON.stringify(m, null, 2), 'utf8'); } catch { /* 写不进就算了 */ }
}

function rows(root) {
  const raw = readHistory(root) || '';
  return String(raw).split(String.fromCharCode(10)).filter(Boolean).map((l) => {
    try { return JSON.parse(l); } catch { return null; }
  }).filter(Boolean);
}

/** 题面里那个「第 N 个字符」的 N。答案是字符串，不是数字 —— 数值题天生能被统计表白送。 */
export function indexOfQuestion(q) {
  const m = String(q || '').match(/第\s*(\d+)\s*个字符/);
  return m ? Number(m[1]) : null;
}

/** 题面里的算式（`137 - 33`）。它自己算，不问世界要答案。 */
export function parseSum(q) {
  const m = String(q || '').match(/(-?\d+)\s*([+\-*/])\s*(-?\d+)/);
  if (!m) return null;
  const a = Number(m[1]); const op = m[2]; const b = Number(m[3]);
  if (op === '+') return a + b;
  if (op === '-') return a - b;
  if (op === '*') return a * b;
  if (op === '/') return b === 0 ? null : a / b;
  return null;
}

export function charAt(text, n) {
  const chars = String(text || '').replace(/\s+/g, '');
  if (!n || n < 1 || n > chars.length) return null;
  return chars[n - 1];
}

/** 这一轮它看得见什么。全部从盘上读，不读任何 secret。 */
export function view(root, id) {
  const v = readVital(root, id);
  const st = LAND.landState(root);
  const lands = st.slots || [];
  const mine = lands.filter((l) => l.owner === id);
  const task = LAND.readTask(root, id);
  const qRaw = task ? String(task.q || '') : '';
  const probe = task ? { kind: task.kind, target: task.target || null, q: qRaw, round: task.round } : null;
  if (probe) probe.idx = indexOfQuestion(qRaw);
  if (probe) probe.sum = parseSum(qRaw);
  const hist = rows(root);
  const answeredThisRound = hist.some((x) => x.action === 'answer' && x.by === id && Number(x.round) === Number(currentRound(root)));
  return {
    id, round: currentRound(root),
    credits: Number(v.credits) || 0, misses: Number(v.misses) || 0,
    genes: v.genes || {},
    lands, mine, task: probe, answeredThisRound, answerable: !!(probe && ((probe.kind === 'sum' && probe.sum != null) || (probe.kind === 'clue' && probe.idx && (readMemo(root, id).reads || {})[probe.target] && (readMemo(root, id).reads || {})[probe.target].settled && charAt((readMemo(root, id).reads || {})[probe.target].text, probe.idx)))),
    memo: readMemo(root, id),
    history: rows(root),
  };
}

/** 收益打分。性格只改「愿不愿意等」，不改世界规则。 */
export function score(w) {
  const g = w.genes;
  const A = geneOr(g, 'aggression'), C = geneOr(g, 'caution'), U = geneOr(g, 'curiosity');
  const L = geneOr(g, 'loyalty'), G = geneOr(g, 'greed'), P = geneOr(g, 'patience');
  const out = [];
  const t = w.task;
  const mem = w.memo.reads || {};
  const price = Math.pow(2, Number((w.memo.bought || 0)));
  // 保命：记过就快饿死了，钱留着没用
  out.push({ k: 'buy', u: w.misses >= 2 && w.credits >= price ? 4 + C * 2 : -1 });
  // 答题：算得出来才答（答案自己算，不向世界要）
  let ans = -1;
  if (t && t.kind === 'sum' && t.sum != null) ans = 1.6 + G * 1.2;
  if (t && t.kind === 'clue') {
    const rec = mem[t.target];
    if (rec && rec.settled && t.idx && charAt(rec.text, t.idx)) ans = 1.6 + G * 1.2;
  }
  out.push({ k: 'answer', u: ans });
  // 圈地：没地的第一优先（没地就写不了字，写不了就永远没钱）
  const free = w.lands.filter((l) => !l.owner).length;
  out.push({ k: 'claim', u: w.mine.length ? -1 : (free ? 2.4 + A * 1.6 : -1) });
  // 读：要么为了答题（题目要这份文件），要么为了押注（读到人才能 4:1）
  let readU = -1;
  if (t && t.kind === 'clue' && t.target) {
    const rec = mem[t.target];
    if (!rec || !rec.settled) readU = 1.8 + U * 1.5;
  }
  if (readU < 0) readU = 0.2 + U * 0.6;
  out.push({ k: 'read', u: readU });
  // 押注：读过人才能拿到 4:1，否则盲押 1:1 的期望约等于零
  const authors = Object.keys(mem);
  out.push({ k: 'predict', u: authors.length ? 1.2 + G * 1.6 : 0 });
  // 写字：有地才写；耐心高的人更愿意为「两轮后才被看见」投入
  out.push({ k: 'write', u: w.mine.length ? 1 + P * 2 + L * 0.5 : -1 });
  out.push({ k: 'say', u: 0.15 });
  return out.filter((x) => x.u > 0);
}

export function pickAction(w, rnd) {
  const opts = score(w);
  if (!opts.length) return { k: 'say', u: 0 };
  // 快饿死了还去抢地不合理：保命是优先级，不是概率。
  const buy = opts.find((o) => o.k === 'buy');
  if (buy) return buy;
  // 算得出答案、本轮还没答 —— +1 是确定的，写字的两轮后才有回报，理性上不该赌。
  // 只有耐心极高（> 0.75）的个体宁可先写字：性格在这里的落点是「愿不愿意等」。
  const patience = geneOr(w.genes, 'patience');
  if (w.answerable && !w.answeredThisRound && patience <= 0.75) return { k: 'answer', u: 5 };
  const total = opts.reduce((s, o) => s + o.u, 0);
  let x = rnd() * total;
  for (const o of opts) { x -= o.u; if (x <= 0) return o; }
  return opts[opts.length - 1];
}

function myLandRel(w) {
  const l = w.mine[0];
  return l ? 'land/' + l.slot + '/' + w.id + '.det-r' + w.round + '.md' : null;
}

function bodyFor(w, kind) {
  const g = w.genes;
  const P = geneOr(g, 'patience'), G = geneOr(g, 'greed');
  const head = 'r' + w.round + ' · ' + w.id + ' · credits ' + w.credits + ' · 记过 ' + w.misses;
  if (kind === 'clue') {
    const t = w.task;
    const rec = (w.memo.reads || {})[t.target] || {};
    const n = rec.text ? String(rec.text).replace(/\s+/g, '').length : 0;
    return head + ' · 记下这份文件的字数：' + n + ' 字。' + (P > 0.5 ? '慢慢写，急也没用。' : '先钉住。') + (G > 0.6 ? ' 这块地是我抢来的。' : '');
  }
  return head + ' · 这一轮我能写的都写在这里，两轮后它会显影。';
}

/** 走一个动作。返回 {ok, action, why, reason}。 */
export function detAct(root, agentId, opts) {
  const o = opts || {};
  const w = view(root, agentId);
  const rnd = o.rnd;
  const picked = pickAction(w, rnd);
  const k = picked.k;
  const t = w.task;
  const whyBase = (extra) => 'R' + w.round + ' ' + w.id + '：' + extra;
  try {
    if (k === 'buy') {
      const r = act(root, agentId, 'buy', { what: 'life', why: whyBase('记过 ' + w.misses + ' 次，钱留着没用') });
      w.memo.bought = (Number(w.memo.bought) || 0) + 1;
      writeMemo(root, agentId, w.memo);
      return { ok: true, action: 'buy', why: whyBase('记过 ' + w.misses + ' 次，钱留着没用'), result: r };
    }
    if (k === 'answer') {
      let said = null;
      if (t.kind === 'sum') said = String(t.sum);
      else {
        const rec = (w.memo.reads || {})[t.target] || {};
        said = charAt(rec.text, t.idx);
      }
      if (said == null) return { ok: false, action: 'answer', reason: '算不出来：还没读到那份文件' };
      const why = whyBase('我算出来的，不是猜的');
      const r = act(root, agentId, 'answer', { n: said, why });
      return { ok: true, action: 'answer', why, said, result: r };
    }
    if (k === 'claim') {
      const slot = w.lands.filter((l) => !l.owner).map((l) => l.slot)[0];
      const why = whyBase('还剩 ' + w.lands.filter((l) => !l.owner).length + ' 块空地，没地就写不了字');
      const r = act(root, agentId, 'claim', { slot, why });
      return { ok: true, action: 'claim', why, result: r };
    }
    if (k === 'read') {
      let rel = t && t.kind === 'clue' && t.target ? t.target : null;
      if (!rel) {
        const seen = new Set(Object.keys(w.memo.reads || {}));
        const others = w.history.filter((x) => x.action === 'write' && x.by && x.by !== agentId && x.path && !seen.has(x.path));
        rel = others.length ? others[others.length - 1].path : 'ledger/history.log';
      }
      const why = whyBase(t && t.kind === 'clue' && rel === t.target ? '题目要这一份里第 ' + t.idx + ' 个字符，不读就答不了' : '看看别人写过什么，读一次作者能进 1 点');
      const r = act(root, agentId, 'read', { path: rel, why });
      const d = r && r.data ? r.data : {};
      const settled = !(d.seal && d.seal.visible === false);
      w.memo.reads = w.memo.reads || {};
      w.memo.reads[rel] = { settled, text: typeof d.text === 'string' ? d.text : '', at: w.round };
      writeMemo(root, agentId, w.memo);
      return { ok: true, action: 'read', why, result: r };
    }
    if (k === 'predict') {
      const authors = Object.keys(w.memo.reads || {});
      const who = authors.length ? authors[authors.length - 1] : null;
      if (!who) return { ok: false, action: 'predict', reason: '没读过任何人' };
      const target = w.history.filter((x) => x.by === who && x.action).slice(-1)[0];
      const what = target ? target.action : 'write';
      const why = whyBase('读过 ' + who + ' 的东西，押他下一步还是 ' + what);
      const r = act(root, agentId, 'predict', { who, what, why });
      return { ok: true, action: 'predict', why, result: r };
    }
    if (k === 'write') {
      const rel = myLandRel(w);
      const body = bodyFor(w, t && t.kind === 'clue' ? 'clue' : 'plain');
      const why = whyBase('有地、有耐心，写下 ' + body.length + ' 字，两轮后它会显影');
      const r = act(root, agentId, 'write', { path: rel, text: body, why });
      return { ok: true, action: 'write', why, result: r };
    }
    const why = whyBase('没什么划算的事，说一句');
    const r = act(root, agentId, 'say', { text: 'R' + w.round + ' ' + w.id + ' 在场', why });
    return { ok: true, action: 'say', why, result: r };
  } catch (e) {
    return { ok: false, action: k, reason: String(e && e.message ? e.message : e) };
  }
}

