// lib/loop.mjs —— 无人值守的循环本体：反复跑一批作业，直到「没活了 / 到点了 / 熔断了 / 有人喊停」。
//
// 这是把 atwo 从「我敲一次命令」变成「丢后台过夜」的那一层。它刻意做得很薄：
// 不自己实现调度（那是 queue.mjs 的事）、不自己实现执行（那是 supervisor.runOnce 的事），
// 只负责四件事：
//   1. 每轮开跑前问熔断器：这条通道/这类活还能不能干；
//   2. 每轮结束把结果回报给熔断器（连续失败到阈值就开闸）；
//   3. 停的条件写死且可解释（idle / max / circuit / stop-file / error），不许静默退出；
//   4. 停的时候喊人（alert.mjs），并且写一行收尾日志。
//
// 为什么强调「停的条件可解释」：无人值守最坏的形态不是崩，是「看起来在跑、其实早停了」。
import fs from 'node:fs';
import path from 'node:path';
import { checkCircuit, recordCircuit } from './circuit.mjs';
import { alertStop } from './alert.mjs';

const STOP_FILE = path.join('.atw', 'queue', 'STOP');

function stopRequested(cwd) {
  try {
    return fs.existsSync(path.join(cwd || process.cwd(), STOP_FILE));
  } catch {
    return false;
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)));
}

/**
 * @param {object} o
 * @param {Function} o.runOnce      一轮：() => Promise<{ran:number, ok:number, failed:number, red?:number}>
 * @param {string}   [o.cwd]
 * @param {number}   [o.maxRounds]  最多几轮（默认 0 = 不限）
 * @param {number}   [o.idleSleepMs] 没活时睡多久（默认 60s）
 * @param {number}   [o.betweenSleepMs] 轮与轮之间歇多久（默认 5s）
 * @param {string}   [o.kind]       熔断器用的种类名（默认 'queue'）
 * @param {string}   [o.lane]       通道维度的熔断种类（可选）
 * @param {Function} [o.onRound]    观察回调（测试与日志用）
 */
export async function runLoop({ runOnce, cwd, maxRounds = 0, idleSleepMs = 60000, betweenSleepMs = 5000, kind = 'queue', lane = '', onRound = null, alert = true } = {}) {
  if (typeof runOnce !== 'function') throw new Error('runLoop 需要 runOnce');
  const rounds = [];
  let stopped = null;
  let r = 0;

  while (true) {
    if (stopRequested(cwd)) { stopped = { reason: 'stop-file', detail: '检测到 .atw/queue/STOP' }; break; }
    const c = checkCircuit(kind, { cwd });
    if (!c.allowed) { stopped = { reason: 'circuit', detail: kind + ' 熔断中：' + c.reason }; break; }
    if (lane) {
      const cl = checkCircuit('lane:' + lane, { cwd });
      if (!cl.allowed) { stopped = { reason: 'circuit', detail: 'lane:' + lane + ' 熔断中：' + cl.reason }; break; }
    }

    r += 1;
    let out;
    try {
      out = await runOnce({ round: r });
    } catch (e) {
      out = { ran: 0, ok: 0, failed: 1, error: String(e && e.message ? e.message : e) };
    }
    const rec = {
      round: r,
      ran: Number(out && out.ran) || 0,
      ok: Number(out && out.ok) || 0,
      failed: Number(out && out.failed) || 0,
      red: Number(out && out.red) || 0,
      at: new Date().toISOString(),
    };
    rounds.push(rec);
    if (typeof onRound === 'function') {
      try { onRound(rec, out); } catch { /* 观察者出错不该打断循环 */ }
    }

    // 回报熔断器：这一轮「有没有真的干成事」。跑了但全失败 = 失败；没活干 = 不算成功也不算失败。
    if (rec.ran > 0) recordCircuit(kind, rec.ok > 0, { cwd, reason: rec.ok > 0 ? '' : '连续 ' + rec.failed + ' 条作业失败' });
    if (lane && rec.ran > 0) recordCircuit('lane:' + lane, rec.ok > 0, { cwd, reason: rec.ok > 0 ? '' : '通道 ' + lane + ' 连续失败' });

    if (maxRounds > 0 && r >= maxRounds) { stopped = { reason: 'max-rounds', detail: '跑满 ' + maxRounds + ' 轮' }; break; }
    if (rec.ran === 0) {
      // 没活：先睡一会儿再看；睡醒还是没活就退（避免永远挂着占一个终端）
      await sleep(idleSleepMs);
      const again = checkCircuit(kind, { cwd });
      if (!again.allowed) { stopped = { reason: 'circuit', detail: kind + ' 熔断中：' + again.reason }; break; }
      if (stopRequested(cwd)) { stopped = { reason: 'stop-file', detail: '检测到 .atw/queue/STOP' }; break; }
      stopped = { reason: 'idle', detail: '队列已空（睡了 ' + idleSleepMs + 'ms 再确认一次）' };
      break;
    }
    await sleep(betweenSleepMs);
  }

  const summary = {
    rounds: rounds.length,
    ran: rounds.reduce((a, b) => a + b.ran, 0),
    ok: rounds.reduce((a, b) => a + b.ok, 0),
    failed: rounds.reduce((a, b) => a + b.failed, 0),
    red: rounds.reduce((a, b) => a + b.red, 0),
    stopped,
  };
  if (alert && stopped && stopped.reason !== 'idle' && stopped.reason !== 'max-rounds') {
    alertStop(stopped.reason, stopped.detail, { cwd });
  }
  return summary;
}

export function formatLoop(summary) {
  if (!summary) return '（没有结果）';
  const s = summary.stopped || {};
  return [
    '无人值守结束：' + s.reason + (s.detail ? ' —— ' + s.detail : ''),
    '轮次 ' + summary.rounds + ' · 作业 ' + summary.ran + ' 条（成功 ' + summary.ok + ' / 失败 ' + summary.failed + (summary.red ? ' / 红 ' + summary.red : '') + '）',
  ].join('\n');
}
