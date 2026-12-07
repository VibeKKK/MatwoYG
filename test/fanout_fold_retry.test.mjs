// test/fanout_fold_retry.test.mjs —— 把折叠核验跑在真正的 runFanout 路径上：
// 核不过就退回改（用注入的 ask 记账数调用次数，不烧真通道），改对了用新版、改不对最多 3 次。
//
// 为什么必须测「真路径」而不是只测 verifyWithRepair：
// 2026-12-07 抓到的真 bug 就在这里 —— `Number(opts.foldRetry) === true` 恒假，
// 于是 --fold-retry 从 CLI 一路传下来，到了核验层变成「形同不存在」，
// 单测 verifyWithRepair 看不出来（它收到的就是裸参数），只有走 runFanout 才暴露。
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runFanout } from '../lib/fanout-run.mjs';

let pass = 0, fail = 0;
async function ta(name, fn) { try { await fn(); pass += 1; console.log('  ✓ ' + name); } catch (e) { fail += 1; console.log('  ✗ ' + name + ' — ' + ((e && e.message) || e)); } }
console.log('fanout fold retry');

const BT = String.fromCharCode(96);
const PROBES = [{ lane: 'codebuddy', ready: true, parallel: 6, quality: 'high', roles: ['writer', 'review'] }];
// 投机重发（speculativeResend）与机械预检（preGate）都会额外调一次 ask —— 那两条链路有自己的测试，
// 这里要数的只是「折叠退回」多花的那一次，所以把它们关掉，否则数不清是谁调的。
const ISOLATE = { preGate: false, noPreGate: true, speculativeResend: false };
const reviewAsk = async () => ({ ok: true, addedText: JSON.stringify({ reviews: [{ id: 'child-1', verdict: 'PASS', why: 'w' }] }) });

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-foldretry-'));
  fs.writeFileSync(path.join(dir, 'demo.mjs'), ['// 头', 'export const A = 1;', 'export function b() {', '  return A + 1;', '}', ''].join('\n'));
  return dir;
}
const badAnswer = 'ANSWER:\nb 返回 A+1\nEVIDENCE:\ndemo.mjs:99 ' + BT + '这行根本不存在' + BT;
const goodAnswer = 'ANSWER:\nb 返回 A+1\nEVIDENCE:\ndemo.mjs:4 ' + BT + '  return A + 1;' + BT;

await ta('--fold-retry 打开：核不过就退回改，改对之后用新版、核过率 100%', async () => {
  const dir = fixture();
  let calls = 0;
  const ask = async () => { calls += 1; return { ok: true, addedText: calls === 1 ? badAnswer : goodAnswer }; };
  const r = await runFanout({ cwd: dir, task: 't', parts: 1, lanes: ['codebuddy'], autoLanes: false, probes: PROBES, ask, reviewAsk, reviewChunk: 0, foldRetry: true, ...ISOLATE });
  assert.strictEqual(calls, 2, '一次干活 + 一次退回改 = 2 次调用，实得 ' + calls);
  const c = r.children[0];
  assert.strictEqual(c.foldAttempts, 2, '退回次数必须跟着产物走，否则事后看不出它改过');
  assert.strictEqual(c.fold.verdict, 'PASS', '改对了就该判过');
  assert.ok(String(c.raw).includes('return A + 1;'), '采用的必须是改好那一版，不是原来那版');
  assert.strictEqual(r.fold.pass, true);
  assert.strictEqual(r.fold.rate, 1);
});

await ta('默认（不带 --fold-retry）：只核不重试，一次调用都不多发', async () => {
  const dir = fixture();
  let calls = 0;
  const ask = async () => { calls += 1; return { ok: true, addedText: badAnswer }; };
  const r = await runFanout({ cwd: dir, task: 't', parts: 1, lanes: ['codebuddy'], autoLanes: false, probes: PROBES, ask, reviewAsk, reviewChunk: 0, ...ISOLATE });
  assert.strictEqual(calls, 1, '核验本身免费，不许偷偷多调一次模型');
  assert.strictEqual(r.children[0].fold.verdict, 'REVISE');
  assert.strictEqual(r.fold.pass, false, '核不过的批次不许在汇总里显示放行');
  assert.ok(r.fold.failed >= 1);
});

await ta('子会话压根不给位置：NOFOLD 计进 noFold，汇总不算放行', async () => {
  const dir = fixture();
  const ask = async () => ({ ok: true, addedText: 'ANSWER:\nb 返回 A+1，具体哪一行我记不清了' });
  const r = await runFanout({ cwd: dir, task: 't', parts: 1, lanes: ['codebuddy'], autoLanes: false, probes: PROBES, ask, reviewAsk, reviewChunk: 0, ...ISOLATE });
  assert.strictEqual(r.fold.noFold, 1);
  assert.strictEqual(r.fold.rows, 0);
  assert.strictEqual(r.fold.pass, false);
});

await ta('--no-fold-verify 整个关掉时不留折叠字段（不是留一个假的 100%）', async () => {
  const dir = fixture();
  const ask = async () => ({ ok: true, addedText: 'ANSWER:\n随便说两句' });
  const r = await runFanout({ cwd: dir, task: 't', parts: 1, lanes: ['codebuddy'], autoLanes: false, probes: PROBES, ask, reviewAsk, reviewChunk: 0, foldVerify: false, ...ISOLATE });
  assert.strictEqual(r.children[0].fold, null);
  assert.strictEqual(r.fold.rows, 0);
  assert.strictEqual(r.fold.pass, false, '关掉核验不等于「放行」—— 它等于「没核」，两者都别冒充通过');
});

console.log('\n' + pass + ' 通过 / ' + fail + ' 失败');
if (fail) process.exit(1);
