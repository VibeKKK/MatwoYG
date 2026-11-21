// lib/tourney.mjs —— 锦标赛：同一个任务派 N 路竞争，先过验收的赢，其余作废。
//
// 与 fanout 的区别（这是整个文件存在的理由，别把它当「另一种 fanout」）：
//   fanout  = 分治 —— 一个任务切成 N 片，各做一片，合并。吞吐上限 = 路数。
//             每一片的质量都要靠父审去修，返工成本摊在每一片上。
//   tourney = 选拔 —— N 路做同一件事，只取第一个过验收的。吞吐上限 = 过判率。
//             输的那几路是纯浪费，但并行做，浪费的是槽位不是墙钟。
//
// 两条硬判断，写在代码里免得以后被「看起来更聪明」的方案覆盖：
//   1) tourney 只在槽位有富余时划算。8 个通道只用 1 个的时候，多派 2 路几乎免费；
//      通道打满时它比分治更贵 —— 那时该做的是分治，不是竞争。
//   2) 先到先得不等于最好。first-win 是唯一能省墙钟的规则（best-win 要等全部跑完，
//      那和串行没区别，只是多花了钱）。要「最好」就用 fanout 出多解再人挑，
//      别用「竞技」伪装成「择优」—— 那是两件事。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { runOnePart } from './writeback.mjs';

export const TOURNEY_CONTRACT = 'atwo-tourney/1';
// 上限 3：写活是 CPU + 文件系统重活，同一台机器超过 3 路 worktree，收益被争抢吃掉
// （writeback 的 MAX_WRITE_PARTS 也是 3，同一个实测结论，不重复猜）。
export const MAX_ARMS = 3;
export const LEDGER = path.join('.atw', 'tourney.jsonl');
const NL = String.fromCharCode(10);

export function clampArms(n) {
  const v = Math.floor(Number(n));
  if (!Number.isFinite(v) || v < 1) return 1;
  return Math.min(MAX_ARMS, v);
}

// 任务指纹：账本要能回答「同一件事以前跑成过没有」。取前 12 位足够区分，
// 也短到能打印进产物标题（完整的 64 位 sha 只会让日志难读）。
export function taskKey(task) {
  return crypto.createHash('sha256').update(String(task || '')).digest('hex').slice(0, 12);
}

function stampOf() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return String(d.getFullYear()) + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}

/**
 * 跑一次锦标赛。
 * opts: { task, cwd, arms|parts, armDefs:[{ask,lane,model}], timeoutMs, maxTurns, testCmd, model, ask, awaitAll, onProgress }
 *
 * awaitAll 默认 false：赢家一出现就返回，其余路作废但仍在跑（各自 finally 会释放 worktree）。
 * 这是锦标赛省墙钟的唯一来源 —— 一并等完就退化成「多花了钱串行」。
 * 实验要完整数据时传 awaitAll: true。
 */
export async function runTourney(opts = {}) {
  const started = Date.now();
  const cwd = path.resolve(opts.cwd || process.cwd());
  const task = String(opts.task || '');
  if (!task.trim()) throw new Error('tourney：缺少任务（--task）');
  const armDefs = Array.isArray(opts.armDefs) && opts.armDefs.length ? opts.armDefs : null;
  const n = clampArms(armDefs ? armDefs.length : (opts.arms || opts.parts || 2));
  const defs = [];
  for (let i = 0; i < n; i++) {
    const d = armDefs && armDefs[i] ? armDefs[i] : { ask: opts.ask || opts.writeAsk, lane: 'codebuddy' };
    if (typeof d.ask !== 'function') throw new Error('tourney：第 ' + (i + 1) + ' 路没有写入通道（ask 未注入）');
    defs.push({ ask: d.ask, lane: d.lane || 'codebuddy', model: d.model || opts.model || null });
  }
  const stamp = stampOf() + '-' + String(process.pid);
  const base = {
    cwd, task,
    timeoutMs: Number(opts.timeoutMs) || 600000,
    maxTurns: Number(opts.maxTurns) || 24,
    testCmd: opts.testCmd || null,
    onProgress: opts.onProgress,
  };

  const results = new Array(n).fill(null);
  let winnerArm = 0;
  let firstWinAt = 0;
  let settled = 0;
  let resolveWin = null;
  const winP = new Promise((res) => { resolveWin = res; });
  const all = [];
  for (let i = 0; i < n; i++) {
    const def = defs[i];
    const p = runOnePart({ ...base, ask: def.ask, model: def.model }, i + 1, n, stamp)
      .then((r) => {
        r.lane = def.lane;
        r.arm = i + 1;
        results[i] = r;
        if (r.ok && !winnerArm) { winnerArm = i + 1; firstWinAt = Date.now() - started; }
        settled++;
        if (winnerArm || settled === n) resolveWin();
        return r;
      })
      .catch((err) => {
        results[i] = { arm: i + 1, lane: def.lane, ok: false, reason: 'exception: ' + ((err && err.message) || err), elapsedMs: 0 };
        settled++;
        if (winnerArm || settled === n) resolveWin();
        return results[i];
      });
    all.push(p);
  }
  await winP;

  const winner = winnerArm ? results[winnerArm - 1] : null;
  const awaitAll = opts.awaitAll === true;
  if (awaitAll) await Promise.all(all);
  const stillRunning = awaitAll ? 0 : Math.max(0, n - settled);

  const done = results.filter(Boolean);
  const losers = done.filter((r) => !r.ok);
  // 串行盲试成本：一路一路试，试到赢家那次为止（赢家之前的都白花了）。
  const serialMs = winner
    ? done.filter((r) => r.arm <= winnerArm).reduce((s, r) => s + (Number(r.elapsedMs) || 0), 0)
    : done.reduce((s, r) => s + (Number(r.elapsedMs) || 0), 0);
  const wallMs = winner ? firstWinAt : Date.now() - started;
  const out = {
    contract: TOURNEY_CONTRACT,
    task, taskKey: taskKey(task), cwd, arms: n,
    winner: winner ? { arm: winner.arm, lane: winner.lane, patchPath: winner.patchPath || null, elapsedMs: winner.elapsedMs, diffStat: winner.diffStat || '' } : null,
    losers: losers.map((r) => ({ arm: r.arm, lane: r.lane, reason: r.reason, elapsedMs: r.elapsedMs || 0, rejectedPath: r.rejectedPath || null })),
    results: done,
    wallMs, armMs: done.reduce((s, r) => s + (Number(r.elapsedMs) || 0), 0), serialMs,
    // 省下的比例只在「赢家不是第一路」时才有意义：赢家是第一路时，
    // 串行本来也会在那一次停手，省的是「不必再试后面那些注定失败的」—— 那个数不体现在时间上。
    saving: serialMs > 0 ? Math.max(0, 1 - wallMs / serialMs) : 0,
    stillRunning,
    passRate: done.length ? done.filter((r) => r.ok).length / done.length : 0,
    elapsedMs: Date.now() - started,
  };
  try { recordRun(cwd, out); } catch { /* 记账失败不该带崩一次真跑 */ }
  return out;
}

export function recordRun(cwd, r) {
  const file = path.join(cwd, LEDGER);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const row = {
    at: new Date().toISOString(),
    contract: TOURNEY_CONTRACT,
    taskKey: r.taskKey,
    arms: r.results.map((x) => ({ lane: x.lane, ok: !!x.ok, reason: x.reason || null, ms: Number(x.elapsedMs) || 0 })),
    winner: r.winner ? { arm: r.winner.arm, lane: r.winner.lane } : null,
    wallMs: r.wallMs, serialMs: r.serialMs, saving: Number(r.saving.toFixed(3)),
  };
  fs.appendFileSync(file, JSON.stringify(row) + NL, 'utf8');
  return file;
}

export function readLedger(cwd) {
  const file = path.join(cwd, LEDGER);
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8')
    .split(NL)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter(Boolean);
}

/**
 * 通道脾气：每一路「一次就过」的比例和平均耗时。
 * 这是伪 owta 账本（docs/pseudo-owta-in-atwo.md）的第一个真数据源 ——
 * 在此之前，「codebuddy 出码、trae 评审最强、workbuddy 瞎答」全是印象，从没被数过。
 */
export function laneStats(cwd) {
  const rows = readLedger(cwd);
  const m = new Map();
  for (const r of rows) {
    for (const a of r.arms || []) {
      const k = a.lane || 'unknown';
      const s = m.get(k) || { lane: k, arms: 0, wins: 0, fails: 0, totalMs: 0 };
      s.arms++;
      if (a.ok) s.wins++; else s.fails++;
      s.totalMs += Number(a.ms) || 0;
      m.set(k, s);
    }
  }
  return [...m.values()]
    .map((s) => ({ ...s, passRate: s.arms ? s.wins / s.arms : 0, avgMs: s.arms ? Math.round(s.totalMs / s.arms) : 0 }))
    .sort((a, b) => b.passRate - a.passRate || a.avgMs - b.avgMs);
}

function sec(ms) {
  return (Math.round(Number(ms) / 100) / 10) + 's';
}

export function formatTourney(r) {
  if (!r) return '（没有结果）';
  const L = [];
  L.push('锦标赛 · ' + r.arms + ' 路 · ' + (r.winner ? '首胜 ' + sec(r.wallMs) : '无一路通过') + ' · 任务 ' + r.taskKey);
  for (const x of r.results) {
    if (x.ok) {
      L.push('  ✓ 第 ' + x.arm + ' 路（' + x.lane + '）' + sec(x.elapsedMs) + (r.winner && x.arm === r.winner.arm ? '  ← 冠军' : ''));
      if (x.patchPath) L.push('     patch：' + x.patchPath);
    } else {
      L.push('  ✗ 第 ' + x.arm + ' 路（' + x.lane + '）' + sec(x.elapsedMs || 0) + '  ' + (x.reason || '未通过'));
      if (x.rejectedPath) L.push('     它写了什么（已丢弃）：' + x.rejectedPath);
    }
  }
  if (r.stillRunning) L.push('  … 还有 ' + r.stillRunning + ' 路在跑（冠军已定，它们作废；worktree 各自释放）');
  if (r.winner && r.winner.arm > 1) L.push('  代价：' + sec(r.wallMs) + '（并行） vs ' + sec(r.serialMs) + '（串行试到冠军那次）→ 省 ' + Math.round(r.saving * 100) + '%');
  if (r.winner && r.winner.arm === 1) L.push('  代价：' + sec(r.wallMs) + ' —— 第一路就过，省的是「不必再试后面那些注定失败的」');
  if (r.winner && r.winner.patchPath) L.push('  合：git apply ' + r.winner.patchPath);
  return L.join(NL);
}

export function formatLaneStats(stats, { minArms = 3 } = {}) {
  if (!stats || !stats.length) return '还没有锦标赛记录（跑一次 atwo tourney 就有了）';
  const L = ['通道 · 一次过率（样本 <' + minArms + ' 路的不下结论）'];
  for (const s of stats) {
    const thin = s.arms < minArms ? '（样本少，别当结论）' : '';
    L.push('  ' + String(s.lane).padEnd(11) + Math.round(s.passRate * 100) + '%  ' + s.wins + '/' + s.arms + ' 路  平均 ' + sec(s.avgMs) + thin);
  }
  return L.join(NL);
}
