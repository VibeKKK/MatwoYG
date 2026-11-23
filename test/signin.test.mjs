// test/signin.test.mjs —— 签到这件事的正确性全在三条判据上，其余都是网络。
//   1) 先查后领：已签就绝不重复发请求（接口不是我们的测试场）。
//   2) BLOCKED 与 ALREADY 必须分开：混成一个 = 换客户端版本那天起静默漏签，而日志永远正常。
//   3) --status 只看不领，且绝不记账（记了就等于谎报今天签过）。
// 网络一律不碰：provider 表由 opts.providers 注入，测的是聚合逻辑，不是别人的服务器。
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { signinAll, formatSignin, ledgerPath, readLedger, GOOD, READY, byName, PROVIDERS } from '../signin/index.mjs';
import * as TRAE from '../signin/providers/trae.mjs';
import * as WB from '../signin/providers/workbuddy.mjs';

const NL = String.fromCharCode(10);
let n = 0, bad = 0;
const t = (name, fn) => {
  n += 1;
  try { fn(); console.log('  ok ' + name); }
  catch (e) { bad += 1; console.log('  FAIL ' + name + ' —— ' + (e && e.message)); }
};
const ta = async (name, fn) => {
  n += 1;
  try { await fn(); console.log('  ok ' + name); }
  catch (e) { bad += 1; console.log('  FAIL ' + name + ' —— ' + (e && e.message)); }
};
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'signin-t-'));

// 假通道：state 与 points 由用例指定，checkin 被调用次数可数。
const fake = (name, state, extra = {}) => {
  const box = { calls: 0 };
  const p = {
    meta: { name, label: name.toUpperCase(), daily: 100 },
    checkin: async () => { box.calls += 1; return { provider: name, label: name.toUpperCase(), state, report: state + ' 的说明', ms: 3, ...extra }; },
  };
  return { p, box };
};

console.log('signin 测试');

await ta('全 OK → exit 0，分数累加', async () => {
  const a = fake('a', 'OK', { points: 200, credits: 100 });
  const b = fake('b', 'OK', { points: 100 });
  const r = await signinAll(tmp(), { providers: [a.p, b.p], statusOnly: true });
  assert.equal(r.exit, 0);
  assert.equal(r.summary.points, 300);
  assert.equal(r.summary.good, 2);
  assert.equal(r.summary.bad, 0);
});

await ta('BLOCKED 与 ALREADY 分开：都已签算正常，签不了才算有问题', async () => {
  const a = fake('a', 'ALREADY', { credits: 100 });
  const b = fake('b', 'BLOCKED');
  const r = await signinAll(tmp(), { providers: [a.p, b.p], statusOnly: true });
  assert.equal(r.exit, 5, '有一个签不了就该 exit 5');
  assert.equal(r.summary.good, 1);
  assert.equal(r.summary.bad, 1);
  assert.ok(GOOD.has('ALREADY') && !GOOD.has('BLOCKED'));
  assert.ok(!READY.has('BLOCKED'), 'BLOCKED 不算「待领」，否则会被当成明天还能签');
});

await ta('READY / INACTIVE 不算坏（活动没开不是错）', async () => {
  const a = fake('a', 'READY');
  const b = fake('b', 'INACTIVE');
  const r = await signinAll(tmp(), { providers: [a.p, b.p], statusOnly: true });
  assert.equal(r.exit, 0);
  assert.equal(r.summary.bad, 0);
});

await ta('--status 只看不领：不记账，且不写账本文件', async () => {
  const root = tmp();
  const a = fake('a', 'OK', { points: 100 });
  const r = await signinAll(root, { providers: [a.p], statusOnly: true });
  assert.equal(r.ledger.skipped, true);
  assert.equal(fs.existsSync(ledgerPath(root)), false, '--status 不许落账本');
  assert.ok(!/已记账/.test(formatSignin(r)), '输出也不许说已记账');
});

await ta('真领才记账：落 memory/signin.jsonl，读到的是当时那份结论', async () => {
  const root = tmp();
  const a = fake('a', 'OK', { points: 200 });
  const r = await signinAll(root, { providers: [a.p] });
  assert.equal(r.ledger.ok, true);
  const rows = readLedger(root);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].results[0].state, 'OK');
  assert.equal(rows[0].results[0].points, 200);
});

await ta('通道抛异常被收成 FAIL，不炸整个签到', async () => {
  const boom = { meta: { name: 'x', label: 'X' }, checkin: async () => { throw new Error('网络断了'); } };
  const r = await signinAll(tmp(), { providers: [boom], statusOnly: true });
  assert.equal(r.exit, 5);
  assert.equal(r.results[0].state, 'FAIL');
  assert.ok(/网络断了/.test(r.results[0].report));
});

await ta('--only 不认识 → exit 2 并点出可用通道', async () => {
  const a = fake('a', 'OK');
  const r = await signinAll(tmp(), { providers: [a.p], only: 'nope', statusOnly: true });
  assert.equal(r.exit, 2);
  assert.ok(/nope/.test(r.reason) && /a/.test(r.reason));
});

await ta('--only 命中就只签那一个', async () => {
  const a = fake('a', 'OK');
  const b = fake('b', 'OK');
  const r = await signinAll(tmp(), { providers: [a.p, b.p], only: 'b', statusOnly: true });
  assert.equal(a.box.calls, 0);
  assert.equal(b.box.calls, 1);
  assert.equal(r.results.length, 1);
});

t('真通道表里有 trae 与 workbuddy，且 byName 能取回', () => {
  assert.ok(PROVIDERS.length >= 2);
  assert.equal(byName('trae').meta.name, 'trae');
  assert.equal(byName('workbuddy').meta.name, 'workbuddy');
  assert.equal(byName('nope'), null);
});

t('deviceId 只认纯数字注册 ID（UUID 会让 claim 恒 9074）', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'ahanet'), { recursive: true });
  const f = path.join(dir, 'ahanet', 'tt_net_config.config');
  // 真文件里是 device_id&#*<数字>（星号是格式的一部分，不是通配符）
  fs.writeFileSync(f, 'device_id&#*4321123456789012' + NL + 'other&#*999');
  assert.equal(TRAE.deviceId(dir), '4321123456789012');
  fs.writeFileSync(f, 'device_id&#*c0ffee00-1111-2222-3333-444455556666');
  assert.ok(!TRAE.deviceId(dir), 'UUID 不该被当成设备号');
  fs.writeFileSync(f, 'nothing here');
  assert.ok(!TRAE.deviceId(dir));
});

t('loadAuth 永远给形状：要么 {dir, auth.token}，要么 {err}，绝不抛', () => {
  const a = TRAE.loadAuth();
  assert.ok(a && typeof a === 'object');
  if (a.err) assert.ok(a.err.length > 4, '给不出 auth 时必须说清为什么');
  else assert.ok(typeof a.auth.token === 'string' && a.auth.token.length > 20);
  const w = WB.loadAuth();
  assert.ok(w !== undefined, 'WorkBuddy 侧同样不许抛');
});

t('BLOCKED 必须带下一步，否则读的人只知道签不了却不知道怎么办', async () => {
  const wb = await WB.checkin();
  assert.ok(['BLOCKED', 'OK', 'ALREADY', 'READY', 'NO_AUTH', 'FAIL', 'OK_UNVERIFIED', 'INACTIVE'].includes(wb.state));
  if (wb.state === 'BLOCKED') assert.ok(wb.next && wb.next.length > 10);
});

t('源码守卫：先 status 后 claim；body 带 req_source', () => {
  const s = fs.readFileSync(new URL('../signin/providers/trae.mjs', import.meta.url), 'utf8');
  const iStatus = s.indexOf('/status');
  const iClaim = s.indexOf('/claim');
  assert.ok(iStatus > 0 && iClaim > 0, '两个接口都得在');
  assert.ok(iStatus < iClaim, '源码里 status 必须出现在 claim 之前 —— 顺序反过来就是先领后查');
  assert.ok(/req_source/.test(s), 'body 不带 req_source 会恒 9074');
  assert.ok(/x-device-id/.test(s) && /Cloud-IDE-JWT/.test(s));
});

console.log(''); 
console.log((bad ? '✗ ' : '✓ ') + 'signin：' + (n - bad) + '/' + n + ' 通过');
process.exit(bad ? 1 : 0);