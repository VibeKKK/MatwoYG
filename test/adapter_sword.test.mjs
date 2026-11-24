// test/adapter_sword.test.mjs —— 叛逆之剑（challenge）与出口（emit）。
// 这里验的不是「引擎对不对」，是「适配层有没有胆子说不」。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { challenge, challengeAll, formatChallenge, emit, stableId, formatHandoff, CHALLENGE_CONTRACT, HANDOFF_CONTRACT } from '../lib/adapter.mjs';

const codes = (c) => c.objections.map((o) => o.code);

test('atwo 没机读裁定 → no-machine-verdict + prose-only', () => {
  const c = challenge({ engine: 'atwo', where: '/x', ok: true, judged: false, reproducible: { ok: true, how: 'head abc' } });
  assert.equal(c.contract, CHALLENGE_CONTRACT);
  assert.ok(codes(c).includes('no-machine-verdict'));
  assert.ok(codes(c).includes('prose-only'));
  assert.equal(c.refused, true);
});

test('atwo 没快照 → no-snapshot', () => {
  const c = challenge({ engine: 'atwo', ok: true, judged: false, reproducible: { ok: false, how: '没有快照，无法重算' } });
  assert.ok(codes(c).includes('no-snapshot'));
});

test('owta 无裁定 → no-verdict-by-design', () => {
  const c = challenge({ engine: 'owta', ok: true, judged: false, n: 12, reproducible: { ok: true, how: 'seed 7' } });
  assert.deepEqual(codes(c), ['no-verdict-by-design']);
});

test('owta 没 seed → no-seed', () => {
  const c = challenge({ engine: 'owta', ok: true, judged: false, n: 12, reproducible: { ok: false, how: '没记 seed' } });
  assert.ok(codes(c).includes('no-seed'));
});

test('owta 样本 < 4 → too-few-samples（3 次动作不算分布）', () => {
  const c = challenge({ engine: 'owta', ok: true, judged: false, n: 3, reproducible: { ok: true, how: 'seed 7' } });
  assert.ok(codes(c).includes('too-few-samples'));
  const c4 = challenge({ engine: 'owta', ok: true, judged: false, n: 4, reproducible: { ok: true, how: 'seed 7' } });
  assert.ok(!codes(c4).includes('too-few-samples'));
});

test('产物不齐 → product-unusable', () => {
  const c = challenge({ engine: 'owta', ok: false, judged: false, n: 0 });
  assert.ok(codes(c).includes('product-unusable'));
});

test('两边都拿不出裁定 → 总判拒，措辞是「两个引擎」', () => {
  const c = challengeAll([
    { engine: 'atwo', ok: true, judged: false, reproducible: { ok: true, how: 'h' } },
    { engine: 'owta', ok: true, judged: false, n: 9, reproducible: { ok: true, how: 'seed 1' } },
  ]);
  assert.equal(c.refused, true);
  assert.match(c.reason, /两个引擎/);
});

test('只有一份时不说「两个引擎」—— 措辞要跟证据一样准', () => {
  const c = challengeAll([{ engine: 'owta', ok: true, judged: false, n: 9, reproducible: { ok: true, how: 'seed 1' } }]);
  assert.equal(c.refused, true);
  assert.match(c.reason, /这一份/);
  assert.doesNotMatch(c.reason, /两个引擎/);
});

test('有一边真拿出了裁定 → 不拒（剑不能乱砍）', () => {
  const c = challengeAll([
    { engine: 'atwo', ok: true, judged: true, reproducible: { ok: true, how: 'h' } },
    { engine: 'owta', ok: true, judged: false, n: 9, reproducible: { ok: true, how: 'seed 1' } },
  ]);
  assert.equal(c.refused, false);
  assert.equal(c.reason, null);
});

test('stableId 稳定，换内容就换 id', () => {
  const a = { engine: 'atwo', where: '/x', n: 2, reproducible: { ok: true, how: 'head abc' } };
  assert.equal(stableId(a), stableId({ ...a }));
  assert.match(stableId(a), /^[0-9a-f]{12}$/);
  assert.notEqual(stableId(a), stableId({ ...a, n: 3 }));
  assert.notEqual(stableId(a), stableId({ ...a, reproducible: { ok: true, how: 'head def' } }));
});

test('emit 的出口形状：有 picks/objections/refused，没有「下一步该干什么」', () => {
  const h = emit([{ engine: 'owta', where: '/w', ok: true, judged: false, n: 9, reproducible: { ok: true, how: 'seed 1' }, gaps: ['g1'] }]);
  assert.equal(h.contract, HANDOFF_CONTRACT);
  assert.equal(h.from, 'matwoyg-adapter');
  assert.equal(h.picks.length, 1);
  assert.equal(h.picks[0].id.length, 12);
  assert.deepEqual(h.picks[0].gaps, ['g1']);
  assert.equal(h.refused, true);
  // 替人决定下一步 = 又当了一次裁判。出口只给事实。
  assert.ok(!('next' in h));
  assert.ok(!/应该|建议|下一步/.test(h.note));
});

test('formatChallenge / formatHandoff 是人读的，且把「拒」说出来', () => {
  const c = challengeAll([{ engine: 'owta', ok: true, judged: false, n: 9, reproducible: { ok: true, how: 'seed 1' } }]);
  const s = formatChallenge(c);
  assert.match(s, /质问/);
  assert.match(s, /总判：拒/);
  const h = emit([{ engine: 'owta', where: '/w', ok: true, judged: false, n: 9, reproducible: { ok: true, how: 'seed 1' }, gaps: [] }]);
  const hs = formatHandoff(h);
  assert.match(hs, /出口/);
  assert.match(hs, /没有结论/);
});

test('源码守卫：质问里不许出现「我觉得 / 应该是 / 建议」', () => {
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'lib', 'adapter.mjs'), 'utf8');
  const i = src.indexOf('export function challenge(');
  const j = src.indexOf('export function challengeAll(');
  const body = src.slice(i, j);
  for (const bad of ['我觉得', '我认为', '应该是', '建议你']) {
    assert.ok(!body.includes(bad), '质问里不许出现 ' + bad + ' —— 质问只问证据，不给意见');
  }
});