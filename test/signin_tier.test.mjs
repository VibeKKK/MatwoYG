// 签到退出码分档：0 全绿 / 5 有新问题 / 6 只有已知问题。
// 为什么值得测：以前只有 0 和 5，于是「早就知道签不了」每天都把任务计划染红，
// 红到没人看的时候，真正新坏的通道也一起被忽略 —— 分档就是为了让红色保留信息量。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { signinAll, readKnown, knownPath, fpOf } from '../signin/index.mjs';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-signin-tier-'));
let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + ' —— ' + e.message); }
}

// 假通道：state 由外部指定，绝不发请求（真实通道表永远是真表，这里只测判据）
const fake = (name, state) => ({ meta: { name, label: name }, checkin: async () => ({ provider: name, label: name, state, report: '假的', ms: 1 }) });

await t('全绿 → 0', async () => {
  const r = await signinAll(TMP, { providers: [fake('a', 'OK'), fake('b', 'ALREADY'), fake('c', 'READY')], statusOnly: true });
  assert.equal(r.exit, 0);
  assert.equal(r.summary.newBad, 0);
});

await t('第一次坏（还没接管）→ 5，并记为 newBad', async () => {
  const r = await signinAll(TMP, { providers: [fake('a', 'OK'), fake('x', 'NO_AUTH')], statusOnly: true });
  assert.equal(r.exit, 5);
  assert.equal(r.summary.newBad, 1);
  assert.equal(r.summary.knownBad, 0);
});

await t('--accept-known 接管后 → 6，且 knownBad 记 1', async () => {
  const r1 = await signinAll(TMP, { providers: [fake('x', 'NO_AUTH')], acceptKnown: true });
  assert.equal(r1.summary.accepted, 1);
  const known = readKnown(TMP);
  assert.ok(known.has(fpOf({ provider: 'x', state: 'NO_AUTH' })), '接管后账本里应有 x|NO_AUTH');
  const r2 = await signinAll(TMP, { providers: [fake('x', 'NO_AUTH')], statusOnly: true });
  assert.equal(r2.exit, 6, '已知坏不该再报 5');
  assert.equal(r2.summary.knownBad, 1);
  assert.equal(r2.summary.newBad, 0);
});

await t('已知坏 + 今天新坏 → 回到 5（新问题必须吵）', async () => {
  const r = await signinAll(TMP, { providers: [fake('x', 'NO_AUTH'), fake('y', 'FAIL')], statusOnly: true });
  assert.equal(r.exit, 5);
  assert.equal(r.summary.newBad, 1);
  assert.equal(r.summary.knownBad, 1);
});

await t('状态变了算新坏（FAIL vs BLOCKED 不是同一件事）', async () => {
  const r = await signinAll(TMP, { providers: [fake('x', 'FAIL')], statusOnly: true });
  assert.equal(r.exit, 5, 'x 之前是 NO_AUTH，现在 FAIL —— 换了故障形态，得重新看一眼');
});

await t('账本落在 memory/signin-known.json，且是合法 JSON', async () => {
  const p = knownPath(TMP);
  assert.ok(p.endsWith(path.join('memory', 'signin-known.json')));
  const j = JSON.parse(fs.readFileSync(p, 'utf8'));
  assert.ok(j && j.entries && typeof j.entries === 'object');
});

await t('坏账本文件不该让签到崩（读不到就当空集）', async () => {
  fs.writeFileSync(knownPath(TMP), '{ this is not json', 'utf8');
  assert.equal(readKnown(TMP).size, 0);
  const r = await signinAll(TMP, { providers: [fake('x', 'NO_AUTH')], statusOnly: true });
  assert.equal(r.exit, 5);
});

try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { }
console.log('');
console.log(pass + ' 通过 / ' + fail + ' 失败');
if (fail) process.exit(1);
