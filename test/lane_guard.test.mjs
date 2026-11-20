// 守护者的契约。判断层（lib/lane-guard.mjs）是 owta 进化出来的，
// 这里除了重复那 15 条判据，还给动作层（lib/lane-guard-live.mjs）配假重启器 ——
// 真去重启 GUI 客户端不该发生在测试里，但「什么时候该重启、退避有没有生效」必须能被测。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { summarizeProbe, decideRestart, formatGuardReport } from '../lib/lane-guard.mjs';
import { guardOnce, readGuardState } from '../lib/lane-guard-live.mjs';

let pass = 0;
const fails = [];
function ok(cond, name) {
  if (cond) { pass += 1; return; }
  fails.push(name);
}

// —— 判断层：与 owta 判官同一份判据 ——
const r0 = summarizeProbe([]);
ok(r0.allDown === false, '空数组 allDown=false');
const r1 = summarizeProbe([{ lane: 'a', open: true }, { lane: 'b', open: true }]);
ok(r1.alive.join(',') === 'a,b' && r1.dead.length === 0 && r1.allDown === false, '全活');
const r2 = summarizeProbe([{ lane: 'a', open: false }, { lane: 'b', open: false }]);
ok(r2.dead.join(',') === 'a,b' && r2.allDown === true, '全挂给 allDown');
const r3 = summarizeProbe([{ lane: 'a', open: null }, { lane: 'b', open: false }]);
ok(r3.unknown.join(',') === 'a' && r3.dead.join(',') === 'b' && r3.allDown === false, 'null 算 unknown 不算死');

ok(decideRestart({ now: 1e5 }).action === 'idle', '没见过活是 idle');
ok(/没见过/.test(decideRestart({ now: 1e5 }).reason), 'idle 时说明「还没见过」');
ok(decideRestart({ now: 1e5, lastAliveAt: 9e4, graceMs: 6e4 }).action === 'idle', '刚活着 idle');
ok(decideRestart({ now: 2e5, lastAliveAt: 1e5, graceMs: 6e4 }).action === 'restart', '超宽限且没重启过 → restart');
const w = decideRestart({ now: 2e5, lastAliveAt: 1e5, graceMs: 6e4, lastRestartAt: 1.9e5, backoffMs: 3e5 });
ok(w.action === 'wait' && w.waitMs === 2.9e5, '退避期内 wait 且 waitMs 正确');
ok(decideRestart({ now: 6e5, lastAliveAt: 1e5, graceMs: 6e4, lastRestartAt: 2e5, backoffMs: 3e5 }).action === 'restart', '退避过后 → restart');
ok(decideRestart({ now: 7e5, lastAliveAt: 6.6e5 }).action === 'idle', '默认 grace 生效（差 40s）');
ok(String(formatGuardReport({})).length > 0, '空对象也出字符串');
ok(formatGuardReport({ alive: [], dead: ['a'], unknown: [], allDown: true }).includes('全挂'), '全挂要写全挂');

// —— 动作层：假重启器 ——
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-'));

// 1) 第一次探测就是活的 → 只记 lastAliveAt，不重启
let calls = 0;
const g1 = await guardOnce({
  cwd: dir, now: 1000, probes: [{ lane: 'trae', open: true }],
  restart: async () => { calls += 1; return { ok: true }; },
});
ok(calls === 0, '活着不该重启');
ok(readGuardState(dir).lanes.trae.lastAliveAt === 1000, '活着要记 lastAliveAt');
ok(g1.actions[0].action === 'idle', '活着应报 idle');

// 2) 40 秒后探测死 → 仍在宽限期内，不重启
const g2 = await guardOnce({
  cwd: dir, now: 41000, probes: [{ lane: 'trae', open: false }],
  restart: async () => { calls += 1; return { ok: true }; },
});
ok(calls === 0, '宽限期内不该重启');
ok(g2.actions[0].action === 'idle', '宽限期内应报 idle');

// 3) 70 秒后仍死 → 重启一次（宽限改成 1s，好让后面几步的时间点可算）
const g3 = await guardOnce({
  cwd: dir, now: 71000, probes: [{ lane: 'trae', open: false }],
  graceMs: 1000, backoffMs: 300000,
  restart: async () => { calls += 1; return { ok: true, detail: 'fake' }; },
});
ok(calls === 1, '超宽限应重启一次，实际 ' + calls);
ok(g3.actions[0].action === 'restarted', '重启成功应报 restarted');
ok(readGuardState(dir).lanes.trae.lastRestartAt === 71000, '重启要落盘');

// 4) 4 秒后又死 → 退避期内不许再掐（此时已过 1s 宽限，才轮到退避说话）
const g4 = await guardOnce({
  cwd: dir, now: 75000, probes: [{ lane: 'trae', open: false }],
  graceMs: 1000, backoffMs: 300000,
  restart: async () => { calls += 1; return { ok: true }; },
});
ok(calls === 1, '退避期内不该重启，实际 ' + calls);
ok(g4.actions[0].action === 'wait', '退避期内应报 wait');
ok(g4.actions[0].waitMs > 0, 'waitMs 应为正');

// 5) 重启失败也要落盘时间戳，否则会每一轮都掐一次
const g5 = await guardOnce({
  cwd: dir, now: 999000, probes: [{ lane: 'workbuddy', open: false }],
  restart: async () => ({ ok: false, detail: '起不来' }),
  graceMs: 1,
});
ok(g5.actions[0].action === 'idle', '没见过的通道先 idle 不掐');
const g5b = await guardOnce({
  cwd: dir, now: 999000, probes: [{ lane: 'workbuddy', open: true }],
  restart: async () => ({ ok: false, detail: '起不来' }),
});
ok(readGuardState(dir).lanes.workbuddy.lastAliveAt === 999000, '活着要刷新');
const g5c = await guardOnce({
  cwd: dir, now: 999000 + 5000, probes: [{ lane: 'workbuddy', open: false }],
  restart: async () => ({ ok: false, detail: '起不来' }),
  graceMs: 1,
});
ok(g5c.actions[0].action === 'restart-failed', '失败应如实报 restart-failed');
ok(readGuardState(dir).lanes.workbuddy.lastRestartAt === 999000 + 5000, '失败也要落盘，避免每轮都掐');

// 6) 探不到（null）时不掐正在干活的客户端
const g6 = await guardOnce({
  cwd: dir, now: 2000000, probes: [{ lane: 'doubao', open: null }],
  restart: async () => { calls += 100; return { ok: true }; },
});
ok(g6.actions[0].action === 'idle' && g6.summary.unknown.join(',') === 'doubao', 'null 不该触发重启');

assert.equal(fails.length, 0, '失败项：' + fails.join(' | '));
console.log(pass + ' 通过 / 0 失败');
