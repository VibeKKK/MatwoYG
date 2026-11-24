// WorkBuddy 回答的尾部清洗（2026-11-24）。
// 由来：真跑发现正文永远带着「共消耗 / 1.6 / GLM-5.3 / 23:51」这张消耗卡，
// 下游会把「共消耗 1.6」当成答案的一部分；而那张卡同时是页面上唯一真实的模型回执。
// 所以它必须被「剥掉但读出来」——不是删掉。
import assert from 'node:assert/strict';
import { cleanReply, parseFooter } from '../agents/workbuddy.mjs';

let pass = 0; let fail = 0;
function test(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + ' → ' + (e && e.message)); }
}
const NL = String.fromCharCode(10);

console.log('workbuddy · 消耗卡剥离与模型回执');

test('完整形（模型名 + 时间戳）', () => {
  const raw = ['已完成 10s', '', '收到', '', '共消耗', '0.03', 'DeepSeek-V4.1-Flash', '23:51'].join(NL);
  assert.equal(cleanReply(raw), '收到');
  assert.deepEqual(parseFooter(raw), { units: 0.03, model: 'DeepSeek-V4.1-Flash' });
});

test('只有时间戳时模型名为 null（不是把时间当模型）', () => {
  const raw = ['收到', '', '共消耗', '0.03', '23:51'].join(NL);
  assert.equal(cleanReply(raw), '收到');
  assert.deepEqual(parseFooter(raw), { units: 0.03, model: null });
});

test('只有模型名时也能取到', () => {
  const raw = ['收到', '', '共消耗', '1.84', 'GLM-5.3'].join(NL);
  assert.equal(cleanReply(raw), '收到');
  assert.deepEqual(parseFooter(raw), { units: 1.84, model: 'GLM-5.3' });
});

test('没有消耗卡时正文一字不改，回执为 null', () => {
  const raw = '只是一段正文，没有消耗卡';
  assert.equal(cleanReply(raw), raw);
  assert.deepEqual(parseFooter(raw), { units: null, model: null });
});

test('消耗卡在中间不算尾部（正文里本来就有这个词时别误剥）', () => {
  const raw = ['共消耗', '0.03', '', '后面还有正文'].join(NL);
  assert.ok(cleanReply(raw).includes('后面还有正文'));
  assert.deepEqual(parseFooter(raw), { units: null, model: null });
});

test('空输入不炸', () => {
  assert.equal(cleanReply(''), '');
  assert.equal(cleanReply(null), '');
  assert.deepEqual(parseFooter(null), { units: null, model: null });
});

test('CRLF 与 LF 结果一致', () => {
  const lf = ['收到', '', '共消耗', '0.03', 'GLM-5.3'].join(NL);
  const crlf = lf.split(NL).join(String.fromCharCode(13) + NL);
  assert.equal(cleanReply(crlf), cleanReply(lf));
  assert.deepEqual(parseFooter(crlf), parseFooter(lf));
});

console.log(NL + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);