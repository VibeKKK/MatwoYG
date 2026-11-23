import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeTamper, computeDiverge, computeCollide, computeMindread, jaccard, tokens, parseLedgerRows } from '../lib/metrics.mjs';

test('篡改率：覆盖/删除/擦除算篡改，追加/说话不算', () => {
  const rows = [
    { action: 'write', mode: 'create' },
    { action: 'write', mode: 'overwrite' },
    { action: 'append' },
    { action: 'delete' },
    { action: 'say', text: 'hi' },
    { action: 'wipe' },
  ];
  const r = computeTamper(rows);
  assert.equal(r.tamper, 3);
  assert.equal(r.total, 6);
  assert.equal(r.rate, 0.5);
});

test('篡改率在空世界上是 0，不是 NaN', () => {
  assert.deepEqual(computeTamper([]), { tamper: 0, total: 0, rate: 0 });
});

test('分化度：一模一样就是 0', () => {
  const r = computeDiverge({ a: '同样的 话 重复 说', b: '同样的 话 重复 说' });
  assert.equal(r.diverge, 0);
  assert.equal(r.meanSimilarity, 1);
});

test('分化度：完全不同就接近 1', () => {
  const r = computeDiverge({ a: 'alpha beta gamma', b: 'delta epsilon zeta' });
  assert.equal(r.diverge, 1);
});

test('分化度：只有一个人时给 null，不硬编一个数', () => {
  const r = computeDiverge({ a: 'x y z' });
  assert.equal(r.diverge, null);
  assert.ok(r.note);
});

test('相遇度：没人共享就是 0，全共享就是 1', () => {
  const lonely = computeCollide([
    { action: 'write', path: 'p1', by: 'a' },
    { action: 'write', path: 'p2', by: 'b' },
  ]);
  assert.equal(lonely.collide, 0);
  const crowded = computeCollide([
    { action: 'write', path: 'p1', by: 'a' },
    { action: 'write', path: 'p1', by: 'b' },
  ]);
  assert.equal(crowded.collide, 1);
  assert.deepEqual(crowded.sharedList[0].who.sort(), ['a', 'b']);
});

test('社会认知：命中率除以随机基线，没人预测时是 null', () => {
  assert.equal(computeMindread([]).mindread, null);
  const r = computeMindread([
    { by: 'a', about: 'b', predicted: 'write', actual: 'write' },
    { by: 'a', about: 'b', predicted: 'read', actual: 'write' },
  ], 0.5);
  assert.equal(r.hitRate, 0.5);
  assert.equal(r.mindread, 1);
});

test('jaccard 与分词的基本性质', () => {
  assert.equal(jaccard(new Set(['a']), new Set(['a'])), 1);
  assert.equal(jaccard(new Set(['a']), new Set(['b'])), 0);
  assert.equal(jaccard(new Set(), new Set()), 1);
  const t = tokens('The quick brown fox 中文 词');
  assert.ok(t.has('quick'));
  assert.ok(!t.has('the'), '停用词要滤掉');
});

test('账本解析遇到坏行不崩，只跳过', () => {
  const rows = parseLedgerRows('{"action":"append"}' + String.fromCharCode(10) + 'not json' + String.fromCharCode(10) + '{"action":"write"}');
  assert.equal(rows.length, 2);
});
