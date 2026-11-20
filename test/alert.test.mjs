// 告警的契约：一定能落到 memory/alerts.log；同一内容 10 分钟只喊一次；发不出去也不许抛。
// 桌面通知走不通是本机常态（勿扰模式、无通知权限），所以「落盘」才是主证据。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sendAlert, alertStop } from '../lib/alert.mjs';

let pass = 0;
const fails = [];
function ok(cond, name) {
  if (cond) { pass += 1; return; }
  fails.push(name);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alert-'));

// 1) quiet 模式：不弹窗，但一定落盘
const r1 = sendAlert('单元测试告警', '第一行', { cwd: dir, quiet: true });
ok(r1.logged === true, 'quiet 也应落盘');
ok(r1.sent === false, 'quiet 不该真发');
const log1 = fs.readFileSync(path.join(dir, 'memory', 'alerts.log'), 'utf8');
ok(/单元测试告警/.test(log1), '日志里应包含标题');
ok(/\[info\]/.test(log1), '日志应带级别');

// 2) 去重：同内容 10 分钟内第二次被压掉
const r2 = sendAlert('单元测试告警', '第一行', { cwd: dir, quiet: true, now: Date.now() + 1000 });
ok(r2.deduped === true, '短时间去重应生效');

// 3) 超过去重窗口后可以再发
const r3 = sendAlert('单元测试告警', '第一行', { cwd: dir, quiet: true, now: Date.now() + 11 * 60 * 1000 });
ok(r3.deduped === false, '过了窗口不该再被压');

// 4) 内容不同不去重
const r4 = sendAlert('另一条告警', '另一种内容', { cwd: dir, quiet: true });
ok(r4.deduped === false, '不同内容不该被判重');

// 5) alertStop 走 warn 级别，并且把原因写清楚
alertStop('circuit', 'queue 熔断中：连续失败 3 次', { cwd: dir, quiet: true });
const log2 = fs.readFileSync(path.join(dir, 'memory', 'alerts.log'), 'utf8');
ok(/无人值守已停止/.test(log2), '停止告警应有固定标题');
ok(/\[warn\]/.test(log2), '停止告警应是 warn');
ok(/熔断中/.test(log2), '停止原因应落进日志');

// 6) 绝不抛：给一个写不进去的目录也得返回结果
const bad = path.join(dir, 'not-a-dir', '\u0000bad');
let threw = false;
try { sendAlert('x', 'y', { cwd: bad, quiet: true }); } catch { threw = true; }
ok(threw === false, '告警失败不该抛异常');

assert.equal(fails.length, 0, '失败项：' + fails.join(' | '));
console.log(pass + ' 通过 / 0 失败');
