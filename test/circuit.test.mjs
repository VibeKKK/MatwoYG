// 熔断器的契约：连续失败到阈值就开，成功清零，冷却到期只放一次试探。
// 这些断言都是「无人值守会真的踩到」的分支 —— 不是覆盖率凑数。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkCircuit, recordCircuit, resetCircuit, formatCircuit, readCircuit } from '../lib/circuit.mjs';

let pass = 0;
const fails = [];
function ok(cond, name) {
  if (cond) { pass += 1; return; }
  fails.push(name);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'circuit-'));

// 1) 初始放行
ok(checkCircuit('queue', { cwd: dir }).allowed === true, '没记录时放行');

// 2) 连续两次失败（阈值 3）仍未熔断
recordCircuit('queue', false, { cwd: dir, threshold: 3, reason: 'x' });
recordCircuit('queue', false, { cwd: dir, threshold: 3, reason: 'x' });
const c2 = checkCircuit('queue', { cwd: dir, threshold: 3 });
ok(c2.allowed === true, '未到阈值仍放行');
ok(c2.fails === 2, '失败计数应为 2，实际 ' + c2.fails);

// 3) 第三次失败 → 开
const r3 = recordCircuit('queue', false, { cwd: dir, threshold: 3, reason: '连续失败' });
ok(r3.justOpened === true, '第三次应刚刚熔断');
const c3 = checkCircuit('queue', { cwd: dir, threshold: 3 });
ok(c3.allowed === false, '熔断后不再放行');
ok(c3.open === true, 'open 标记应成立');
ok(/连续失败/.test(c3.reason), 'reason 应保留原因');

// 4) 冷却到期 → half-open 放一次
const late = Date.now() + 60 * 60 * 1000;
const c4 = checkCircuit('queue', { cwd: dir, threshold: 3, cooldownMs: 1000, now: late });
ok(c4.allowed === true && c4.halfOpen === true, '冷却到期应 half-open 放行');

// 5) 成功后清零并闭合
recordCircuit('queue', true, { cwd: dir });
const c5 = checkCircuit('queue', { cwd: dir });
ok(c5.allowed === true && c5.open === false && c5.fails === 0, '成功后应闭合清零');

// 6) 不同种类互不影响
recordCircuit('lane:codebuddy', false, { cwd: dir, threshold: 1 });
ok(checkCircuit('lane:codebuddy', { cwd: dir }).allowed === false, '单通道熔断应生效');
ok(checkCircuit('queue', { cwd: dir }).allowed === true, '别的种类不该被连累');

// 7) 复位
resetCircuit(null, { cwd: dir });
ok(Object.keys(readCircuit(dir).kinds).length === 0, '复位后应为空');
ok(/没有记录/.test(formatCircuit(dir)), '空状态文案');

// 8) 状态确实落盘（跨进程不丢）
recordCircuit('queue', false, { cwd: dir, threshold: 1 });
const saved = JSON.parse(fs.readFileSync(path.join(dir, 'memory', 'circuit.json'), 'utf8'));
ok(saved.kinds && saved.kinds.queue && saved.kinds.queue.openedAt > 0, '熔断状态应写进 memory/circuit.json');

assert.equal(fails.length, 0, '失败项：' + fails.join(' | '));
console.log(pass + ' 通过 / 0 失败');
