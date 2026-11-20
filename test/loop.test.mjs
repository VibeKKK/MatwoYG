// 无人值守循环的契约：四种停法都必须可解释，且不许静默退出。
// 这条测试全部用假 runOnce —— 无人值守的毛病从来不在「AI 答得好不好」，
// 而在「停的时候有没有告诉你为什么停」。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runLoop, formatLoop } from '../lib/loop.mjs';
import { recordCircuit } from '../lib/circuit.mjs';

let pass = 0;
const fails = [];
function ok(cond, name) {
  if (cond) { pass += 1; return; }
  fails.push(name);
}

function freshDir(tag) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-' + tag + '-'));
  return d;
}

// 1) 跑满轮数就停，且理由是 max-rounds
{
  const dir = freshDir('max');
  let n = 0;
  const s = await runLoop({
    cwd: dir, maxRounds: 2, betweenSleepMs: 1, idleSleepMs: 1, alert: false,
    runOnce: async () => { n += 1; return { ran: 1, ok: 1, failed: 0 }; },
  });
  ok(n === 2, '应正好跑 2 轮，实际 ' + n);
  ok(s.stopped.reason === 'max-rounds', '停止理由应为 max-rounds');
  ok(s.ran === 2 && s.ok === 2, '统计应累计');
  ok(/无人值守结束/.test(formatLoop(s)), 'formatLoop 应给人话');
}

// 2) 没活就停（idle），并且不误报成失败
{
  const dir = freshDir('idle');
  const s = await runLoop({
    cwd: dir, betweenSleepMs: 1, idleSleepMs: 1, alert: false,
    runOnce: async () => ({ ran: 0, ok: 0, failed: 0 }),
  });
  ok(s.stopped.reason === 'idle', '空队列应 idle 退出，实际 ' + s.stopped.reason);
  ok(s.rounds === 1, '空队列只该探一轮');
}

// 3) 连续失败触发熔断 → 停，并且理由是 circuit
{
  const dir = freshDir('circuit');
  let calls = 0;
  const s = await runLoop({
    cwd: dir, betweenSleepMs: 1, idleSleepMs: 1, alert: false, maxRounds: 10,
    runOnce: async () => { calls += 1; return { ran: 1, ok: 0, failed: 1 }; },
  });
  ok(s.stopped.reason === 'circuit', '连续失败应熔断，实际 ' + s.stopped.reason);
  ok(calls < 10, '熔断应在跑满之前生效，实际跑了 ' + calls + ' 轮');
  ok(/熔断中/.test(s.stopped.detail), 'detail 应说明熔断原因');
}

// 4) 见到 STOP 文件立刻停
{
  const dir = freshDir('stop');
  fs.mkdirSync(path.join(dir, '.atw', 'queue'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.atw', 'queue', 'STOP'), '');
  let calls = 0;
  const s = await runLoop({
    cwd: dir, betweenSleepMs: 1, idleSleepMs: 1, alert: false, maxRounds: 5,
    runOnce: async () => { calls += 1; return { ran: 1, ok: 1, failed: 0 }; },
  });
  ok(s.stopped.reason === 'stop-file', 'STOP 文件应立刻生效，实际 ' + s.stopped.reason);
  ok(calls === 0, 'STOP 存在时不该开跑');
}

// 5) 已经熔断的种类，一开始就不该跑
{
  const dir = freshDir('pre');
  recordCircuit('queue', false, { cwd: dir, threshold: 1 });
  let calls = 0;
  const s = await runLoop({
    cwd: dir, betweenSleepMs: 1, idleSleepMs: 1, alert: false,
    runOnce: async () => { calls += 1; return { ran: 1, ok: 1, failed: 0 }; },
  });
  ok(calls === 0, '已熔断时不该开跑');
  ok(s.stopped.reason === 'circuit', '应先判熔断');
}

// 6) runOnce 抛异常不该炸穿循环，而应记为一轮失败
{
  const dir = freshDir('throw');
  const s = await runLoop({
    cwd: dir, betweenSleepMs: 1, idleSleepMs: 1, alert: false, maxRounds: 1,
    runOnce: async () => { throw new Error('炸了'); },
  });
  ok(s.rounds === 1, '异常应被记成一轮');
  ok(s.failed === 1, '异常应计入失败');
  ok(s.stopped.reason === 'max-rounds', '异常不该改变停法');
}

assert.equal(fails.length, 0, '失败项：' + fails.join(' | '));
console.log(pass + ' 通过 / 0 失败');
