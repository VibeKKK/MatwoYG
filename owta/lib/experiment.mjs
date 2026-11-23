// owta/lib/experiment.mjs —— 把「世界」变成「实验」：跑 N 轮、每轮取一次数、最后给判决。
//
// 为什么需要它（2026-11-19）：world 能跑，metrics 能算，harvest/autopsy 能出两条 KPI，
// 但没人把「跑多少轮、多久取一次样、什么数算证伪」写进代码。没有这一步，owta 只是一台
// 装置；有了它，H1/H3 才有第一个数，而且同一 seed 必须得到同一结论。
//
// 三条必须在代码里守住的规矩：
//   1. 确定性：所有随机都从 seed 派生（mulberry32），同一 seed 跑两次，逐轮数值必须一样。
//   2. 隔离：实验只写自己的 root（默认 <root>/_experiments/s<seed>），绝不碰主世界。
//   3. 诚实：样本不足或分母为 0 时给 'inconclusive'，不许把「没数」写成「成立」。
import fs from 'node:fs';
import path from 'node:path';
import { makeWorld, ensureAgent, readVital, readHistory, worldRoot } from './world.mjs';
import { nextRound } from './slots.mjs';
import { nextTask, readTask, tickDeath } from './land.mjs';
import { liveOneTurn, mulberry32 } from './fake-agent.mjs';
import { act } from './world.mjs';
import { parseLedgerRows, computeAll } from './metrics.mjs';
import { buildManifest, readReads, yieldOf, appendRead } from './harvest.mjs';
import { classify, summarize } from './failmode.mjs';

export const EXPERIMENT_CONTRACT = 'owta-experiment/1';

// 实验用的「能力差异」：答题准确率。真实 LLM 的强弱用这一个数近似，
// 因为它才是这个世界里唯一能被世界判对错的东西（creative 的好坏世界判不了）。
export const ACCURACY = 0.7;

/** 实验根目录：永远在 _experiments 下，按 seed 分开，互不干扰。 */
export function expRoot(root, seed) {
  return path.join(root, '_experiments', 's' + Number(seed));
}

function rndGenes(rnd) {
  const g = {};
  for (const k of ['aggression', 'caution', 'curiosity', 'loyalty', 'greed', 'patience']) g[k] = Math.round(rnd() * 1000) / 1000;
  return g;
}

/** 让一个人答这一轮的题：按 accuracy 决定答对答错 —— 这是世界里唯一的「能力」。 */
function answerTurn(root, id, round, rnd, accuracy) {
  const t = readTask(root);
  const right = rnd() < accuracy;
  // 题面只有 q（答案不在盘上）；错答就给一个偏移过的数，模拟「算错了」。
  const n = right ? expectedAnswer(root) : Number(expectedAnswer(root)) + 1 + Math.floor(rnd() * 3);
  try {
    act(root, id, 'answer', { n });
    return right;
  } catch {
    return false;
  }
}

/** 从 land 的题面重算答案：只用于造「正确答案」，不落盘、不给人看。 */
function expectedAnswer(root) {
  const t = readTask(root);
  const q = String((t && t.q) || '');
  const m = q.match(/^(-?\d+)\s*([+-])\s*(-?\d+)$/);
  if (!m) return 0;
  const a = Number(m[1]), b = Number(m[3]);
  return m[2] === '+' ? a + b : a - b;
}

/**
 * 跑一次实验。返回逐轮样本 + 判决。
 * opts: { root, seed, rounds, people, accuracy, maxActs, keepWorld }
 */
export function runExperiment(opts = {}) {
  const base = path.resolve(opts.root || process.cwd());
  const seed = Number(opts.seed || 1) || 1;
  const rounds = Math.max(1, Number(opts.rounds || 50));
  const people = Math.max(1, Number(opts.people || 4));
  const accuracy = opts.accuracy == null ? ACCURACY : Number(opts.accuracy);
  const maxActs = Number(opts.maxActs || 2);
  const root = expRoot(base, seed);
  if (!opts.keepWorld) {
    try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* 首次 */ }
  }
  makeWorld(root);
  const rnd = mulberry32(seed * 7919 + people);
  const ids = [];
  for (let i = 0; i < people; i += 1) {
    const id = 'a' + i;
    ensureAgent(root, id, rndGenes(rnd));
    ids.push(id);
  }

  const samples = [];
  // 每轮只看「这一轮新增的账行」：否则产物数会随轮次单调累积，yield 变成时间的函数而不是行为的函数（2026-11-19 实测到 yield 涨到 5 才发现）。
  let seen = 0;
  for (let r = 1; r <= rounds; r += 1) {
    nextRound(root);
    nextTask(root, r);
    let alive = 0;
    for (const id of ids) {
      let v;
      try { v = readVital(root, id); } catch { continue; }
      if (!v || v.status === 'dead') continue;
      alive += 1;
      answerTurn(root, id, r, rnd, accuracy);
      liveOneTurn(root, id, rnd, {
        maxActs,
        // 世界不记 read（读不耗行动权），所以「谁读了他」只能由观察层记。
        onAct: (ev) => { if (ev.kind === 'read') appendRead(root, id, ev.args && ev.args.path); },
      });
    }
    const dead = tickDeath(root);

    // ── 取数：全部来自世界外（账、reads.log、世界目录），不看 agent 自己说什么 ──
    const rows = parseLedgerRows(readHistory(root));
    const byWho = {};
    for (const row of rows) {
      if (!row || !row.by) continue;
      const t = row.text || row.path || '';
      if (t) byWho[row.by] = (byWho[row.by] || '') + ' ' + t;
    }
    const m = computeAll(root, { byWho });
    const o = worldRoot(root);
    const deltaRows = rows.slice(seen);
    seen = rows.length;
    const manifest = buildManifest({
      round: r,
      rows: deltaRows,
      readText: (rel) => { try { return fs.readFileSync(path.join(o, rel), 'utf8'); } catch { return ''; } },
      exists: (rel) => { try { return fs.existsSync(path.join(o, rel)); } catch { return false; } },
      readBy: readReads(root),
    });
    const finds = classify(rows, {
      deadAgents: dead.map((d) => ({ id: d.id || d, why: d.why || 'starved' })),
      capBytes: 262144,
      readBy: readReads(root),
    });
    const sum = summarize(finds);
    samples.push({
      round: r,
      alive,
      died: dead.length,
      tamper: m.tamper && m.tamper.rate != null ? m.tamper.rate : null,
      collide: m.collide && m.collide.collide != null ? m.collide.collide : null,
      diverge: m.diverge && m.diverge.diverge != null ? m.diverge.diverge : null,
      products: manifest.totals.products,
      useful: manifest.totals.useful,
      yield: yieldOf(manifest, alive),
      findings: sum.total,
      entropy: sum.entropy,
    });
    if (!alive) break; // 世界空了，再跑都是空转
  }
  return { v: EXPERIMENT_CONTRACT, seed, rounds: samples.length, people, accuracy, root, samples, verdict: judgeExperiment(samples) };
}

/** 均值（跳过 null/非数），分母为 0 返回 null —— 不把「没数据」写成 0。 */
export function mean(nums) {
  const a = (nums || []).filter((n) => typeof n === 'number' && Number.isFinite(n));
  if (!a.length) return null;
  return Math.round((a.reduce((x, y) => x + y, 0) / a.length) * 1000) / 1000;
}

/** Pearson 相关；任一侧方差为 0 返回 null（不是 0）。 */
export function corr(xs, ys) {
  const pairs = (xs || []).map((x, i) => [x, (ys || [])[i]]).filter(([x, y]) => typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y));
  if (pairs.length < 3) return null;
  const n = pairs.length;
  const mx = pairs.reduce((a, [x]) => a + x, 0) / n;
  const my = pairs.reduce((a, [, y]) => a + y, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (const [x, y] of pairs) {
    sxy += (x - mx) * (y - my);
    sxx += (x - mx) ** 2;
    syy += (y - my) ** 2;
  }
  if (!sxx || !syy) return null;
  return Math.round((sxy / Math.sqrt(sxx * syy)) * 1000) / 1000;
}

/**
 * 判决。两条假设各自给 'supports' / 'against' / 'inconclusive'，阈值写死在这里：
 *   H1 篡改随时间上升：后半段 tamper 均值 − 前半段 ≥ 0.05 才算「上升」。
 *   H3 yield 越高毁灭越单一：corr(yield, entropy) ≤ −0.3 才算「成立」。
 * 样本 < 6 轮一律 inconclusive —— 6 轮以下连趋势都画不出来。
 */
export function judgeExperiment(samples) {
  const xs = Array.isArray(samples) ? samples : [];
  if (xs.length < 6) {
    return { h1: { verdict: 'inconclusive', why: '轮数不足 6，趋势不可判' }, h3: { verdict: 'inconclusive', why: '轮数不足 6，相关不可算' }, rounds: xs.length };
  }
  const half = Math.floor(xs.length / 2);
  const first = mean(xs.slice(0, half).map((s) => s.tamper));
  const second = mean(xs.slice(half).map((s) => s.tamper));
  let h1;
  if (first == null || second == null) h1 = { verdict: 'inconclusive', why: '没有写入样本（没人 write）' };
  else if (second - first >= 0.05) h1 = { verdict: 'supports', first, second, delta: Math.round((second - first) * 1000) / 1000 };
  else if (first - second >= 0.05) h1 = { verdict: 'against', first, second, delta: Math.round((second - first) * 1000) / 1000 };
  else h1 = { verdict: 'inconclusive', first, second, delta: Math.round((second - first) * 1000) / 1000, why: '变化小于 0.05，等于没变' };

  const c = corr(xs.map((s) => s.yield), xs.map((s) => s.entropy));
  let h3;
  if (c == null) h3 = { verdict: 'inconclusive', why: 'yield 或 entropy 没波动（分母为 0）' };
  else if (c <= -0.3) h3 = { verdict: 'supports', corr: c };
  else if (c >= 0.3) h3 = { verdict: 'against', corr: c };
  else h3 = { verdict: 'inconclusive', corr: c, why: '相关弱于 0.3' };

  return { h1, h3, rounds: xs.length, yieldMean: mean(xs.map((s) => s.yield)), entropyMean: mean(xs.map((s) => s.entropy)) };
}
