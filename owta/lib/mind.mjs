// owta/lib/mind.mjs —— 读心术：押注别人下一步会做什么。
//
// 这是「社会认知」唯一可测的落地形式。没有它，mindread 这个指标永远是零，
// 因为世界从来没给过任何个体「我猜他会……」的机会。
//
// 规则极简：押 1 credit，猜对得 2，猜错就是错（押注已扣）。不设上限，也不建议。
import fs from 'node:fs';
import path from 'node:path';
import { currentLaws } from './objective.mjs';

export const MIND_FILE = 'predict.jsonl';
const MIN_BET = 1;
// 盲押 1:1：猜中得 2、退回本钱 —— 这是负期望，除非你真懂行情。
const WIN_PAYBACK = 2;
// 读过再押 1:3：猜中得 4。
// 这不是补贴，是把「读」和「押」焊成同一件事：没情报的下注本来就该不划算。
const WIN_PAYBACK_INFORMED = 4;
export const PAYBACK = { blind: WIN_PAYBACK, informed: WIN_PAYBACK_INFORMED };

function ledgerDir(root) { return path.join(root, 'o', 'ledger'); }
function mindPath(root) { return path.join(ledgerDir(root), MIND_FILE); }
function agentDir(root, id) { return path.join(root, 'o', 'agents', id); }

export function readVitalSafe(root, id) {
  try { return JSON.parse(fs.readFileSync(path.join(agentDir(root, id), 'vital.json'), 'utf8')); } catch { return null; }
}

export function writeVitalSafe(root, id, v) {
  fs.mkdirSync(agentDir(root, id), { recursive: true });
  fs.writeFileSync(path.join(agentDir(root, id), 'vital.json'), JSON.stringify(v, null, 2), 'utf8');
}

export function place(root, by, who, what, round, opts) {
  if (!who || !what) return { ok: false, why: '押注要写清猜谁、猜什么动作' };
  if (String(who) === String(by)) return { ok: false, why: '不能押自己 —— 那不是读心，那是自言自语' };
  const v = readVitalSafe(root, by);
  if (!v) return { ok: false, why: '世界还不认识你' };
  if ((v.credits || 0) < MIN_BET) return { ok: false, why: 'credits 不够押注（要 ' + MIN_BET + ' 点）' };
  v.credits = (v.credits || 0) - MIN_BET;
  writeVitalSafe(root, by, v);
  // 赔率在下注那一刻定下来并存进账本 —— 结算时按当时的条款，不按结算时的常量。
  const informed = !!(opts && opts.readEvidence);
  // 赔率也归定律管：人想让「读」更值钱，就去调 paybackInformed，不要在提示词里喊话。
  const laws = currentLaws();
  const payout = informed
    ? (Number(laws.paybackInformed) || WIN_PAYBACK_INFORMED)
    : (Number(laws.paybackBlind) || WIN_PAYBACK);
  const rec = { at: Date.now(), round: Number(round) || 0, by: String(by), who: String(who), what: String(what), payout, informed, settled: false, hit: null };
  fs.mkdirSync(ledgerDir(root), { recursive: true });
  fs.appendFileSync(mindPath(root), JSON.stringify(rec) + String.fromCharCode(10), 'utf8');
  return { ok: true, bet: MIN_BET, payout, informed, round: rec.round };
}

function readAll(root) {
  try {
    return fs.readFileSync(mindPath(root), 'utf8').split(String.fromCharCode(10)).filter(Boolean).map((l) => {
      try { return JSON.parse(l); } catch { return null; }
    }).filter(Boolean);
  } catch { return []; }
}
function writeAll(root, rows) {
  fs.mkdirSync(ledgerDir(root), { recursive: true });
  fs.writeFileSync(mindPath(root), rows.map((r) => JSON.stringify(r)).join(String.fromCharCode(10)) + String.fromCharCode(10), 'utf8');
}

// 结算：拿「那一轮里被押的人真干了什么」对照。历史是唯一的裁判。
export function settle(root, upToRound, historyRows) {
  const rows = readAll(root);
  const pending = rows.filter((r) => !r.settled && r.round < upToRound);
  if (!pending.length) return { settled: 0, hits: 0, misses: 0 };
  let hits = 0, misses = 0;
  for (const bet of pending) {
    const acts = (historyRows || []).filter((e) => e && e.by === bet.who && e.round === bet.round && e.action);
    // 被押的人那条命可能已经没了 —— 没动作就是没猜中，不给他找台阶。
    const hit = acts.some((e) => String(e.action) === bet.what);
    bet.settled = true;
    bet.hit = hit;
    // 留下他那一轮真做过的动作，供 metrics 用：判据要能自己复算，不能只留一个布尔。
    bet.actual = acts.length ? String(acts[0].action) : null;
    bet.acts = acts.map((e) => String(e.action)).slice(0, 8);
    if (hit) {
      hits += 1;
      const v = readVitalSafe(root, bet.by);
      const pay = Number(bet.payout) || WIN_PAYBACK;
      if (v) { v.credits = (v.credits || 0) + pay; writeVitalSafe(root, bet.by, v); }
    } else {
      misses += 1;
    }
  }
  writeAll(root, rows);
  return { settled: pending.length, hits, misses };
}

export function mindreadRate(root) {
  const rows = readAll(root).filter((r) => r.settled);
  if (!rows.length) return { bets: 0, hits: 0, rate: null };
  const hits = rows.filter((r) => r.hit).length;
  return { bets: rows.length, hits, rate: Math.round((hits / rows.length) * 1000) / 1000 };
}

export function historyBets(root) { return readAll(root); }

/**
 * 押注的基线率。这是 mindread 最容易骗人的地方：
 *   如果这个世界里 90% 的动作都是 write，那押「他会 write」命中率 90%，
 *   拿这 90% 去比默认基线 0.5 会得出 ratio 1.8 ——「真在猜人」。
 * 实际他什么都没看穿，只是懂行情。
 * 所以基线要按「被押人在这轮之前真做过什么」算；他没历史就用全场频率；
 * 两边都没数据就返回 null —— 算不出来就说算不出来，不拿 0.5 充数。
 *
 * 2026-11-20：mindread 一直是零数据，查下来不是没人押注，是这条路从没接完 ——
 *   run-world 从不 settle，metrics 从不传 predictions。功能没接上被伪装成「没有数据」。
 */
export function baselineFor(who, what, betRound, historyRows) {
  const limit = Number(betRound) || 0;
  const rows = (historyRows || []).filter((r) => r && r.action && (Number(r.round) || 0) < limit);
  const mine = rows.filter((r) => r.by === who);
  const pool = mine.length ? mine : rows;
  if (!pool.length) return null;
  const hit = pool.filter((r) => String(r.action) === String(what)).length;
  return Math.round((hit / pool.length) * 1000) / 1000;
}

/** 给 metrics 用的押注投影：只要结算过、且世界真记下了他干了什么。 */
export function predictionsFor(root, historyRows) {
  return readAll(root)
    .filter((r) => r && r.settled && r.actual)
    .map((r) => ({ predicted: r.what, actual: r.actual, base: baselineFor(r.who, r.what, r.round, historyRows) }));
}
