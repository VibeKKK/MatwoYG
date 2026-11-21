// 盲测的两条线必须钉死，否则「meets-bar」是个空话：
//   ① 没票不算漏判也不算误杀 —— 于是 84% 没票也能算出 meets-bar（2026-11-21 真跑踩到）。
//   ② 通道额度用尽回的是「429 额度已用尽…购买加量包…」，被当成「模型不投票」记进报告。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scoreBlind } from '../lib/blind.mjs';
import { isChannelError } from '../agents/codebuddy.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const mk = (good, bad) => good.concat(bad);
const g = (n, verdict) => Array.from({ length: n }, (_, i) => ({ id: 'g' + i, label: 'good', verdict }));
const b = (n, verdict) => Array.from({ length: n }, (_, i) => ({ id: 'b' + i, label: 'bad', verdict }));

test('bad 少于 5 份 → not-enough-bad-cases（分母不够就不许下结论）', () => {
  const r = scoreBlind(mk(g(10, 'PASS'), b(3, 'REVISE')));
  assert.equal(r.verdict, 'not-enough-bad-cases');
  assert.equal(r.pass, false);
});

test('没票率过半 → not-enough-votes（51 份只有 8 份被看过不算通过）', () => {
  const r = scoreBlind(mk(g(10, 'unreviewed'), b(6, 'REVISE')));
  assert.equal(r.verdict, 'not-enough-votes');
  assert.equal(r.pass, false);
  assert.ok(r.unreviewedRate > 0.5);
});

test('真有票 + 误杀 1/10 + 零漏判 → meets-bar', () => {
  const good = g(10, 'PASS');
  good[0].verdict = 'REVISE';
  const r = scoreBlind(mk(good, b(6, 'REVISE')));
  assert.equal(r.verdict, 'meets-bar');
  assert.equal(r.falseAlarmRate, 0.1);
});

test('漏判 2 份 → below-bar（坏东西过去了两份）', () => {
  const bad = b(6, 'REVISE');
  bad[0].verdict = 'PASS';
  bad[1].verdict = 'PASS';
  const r = scoreBlind(mk(g(10, 'PASS'), bad));
  assert.equal(r.verdict, 'below-bar');
  assert.equal(r.missed.length, 2);
});

test('误杀率 0.3 超线 → below-bar', () => {
  const good = g(10, 'PASS');
  for (const c of good.slice(0, 3)) c.verdict = 'REVISE';
  const r = scoreBlind(mk(good, b(6, 'REVISE')));
  assert.equal(r.verdict, 'below-bar');
  assert.equal(r.falseAlarmRate, 0.3);
});

test('额度用尽被认成通道错（不是「模型不投票」）', () => {
  assert.equal(isChannelError('429 额度已用尽，请访问以下链接，购买加量包以获取更多额度：https://www.codebuddy.cn/profile/usage  (abc)'), true);
  assert.equal(isChannelError('Max turns (10) exceeded'), true);
  assert.equal(isChannelError('{"id":"c1","verdict":"ACCEPT"}'), false, '正常票不能被当通道错');
  assert.equal(isChannelError(''), false);
});

test('runBlind 认 cwdFor：没有标准快照时用调用方给的字节源核引文', () => {
  const src = fs.readFileSync(path.join(ROOT, 'lib', 'blind.mjs'), 'utf8');
  assert.match(src, /cwdFor = null/, '签名里必须有这个开关');
  assert.match(src, /if \(!sc\.snap && typeof cwdFor === 'function'\)/, '必须在没有标准快照时才用它');
});