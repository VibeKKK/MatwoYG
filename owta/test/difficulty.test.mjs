import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judgeDifficulty } from '../lib/difficulty.mjs';

test('种子就过线：tooEasy，别再烧', () => {
  const r = judgeDifficulty(1, 1, 1);
  assert.equal(r.verdict, 'tooEasy');
  assert.equal(r.suggestedGens, 0);
});

test('一代到顶：oneShot —— 强通道的常态，不是进化', () => {
  const r = judgeDifficulty(0.75, 1, 1);
  assert.equal(r.verdict, 'oneShot');
  assert.match(r.advice, /一次重写/);
});

test('有进步没到线：fits，并且给出建议代数', () => {
  const r = judgeDifficulty(0.2, 0.5, 1);
  assert.equal(r.verdict, 'fits');
  // 每代 +0.3，差 0.8，需 3 代，留一倍余量 = 6
  assert.equal(r.suggestedGens, 6);
});

test('两代不动且变异装上了：stuckTried —— 到顶了，别加代', () => {
  const r = judgeDifficulty(0, 0, 1, { attempts: 2, applied: 2 });
  assert.equal(r.verdict, 'stuckTried');
  assert.equal(r.suggestedGens, 0);
  // 措辞在 2026-11-20 改过：原来写「到顶了」，实测同一配置能爬到 0.889，
  // 说成天花板会让人放弃一道还能爬的题。现在只能说「成功率低」。
  assert.match(r.advice, /成功率低/);
  assert.ok(!/到顶了/.test(r.advice), '不许把「这次没成」说成「不可能」');
});

test('两代不动但变异一次都没装上：stuckRejected —— 不是题难，是算子没接上', () => {
  // 2026-11-20 实测：metrics 题 8B 历史上确实多代爬升过，探针却报 stuck。
  // 真因是那两次变异都被拒（from 不唯一），不是题做不动。混报会让人放弃一道能跑的题。
  const r = judgeDifficulty(0.778, 0.778, 1, { attempts: 2, applied: 0 });
  assert.equal(r.verdict, 'stuckRejected');
  assert.notEqual(r.suggestedGens, 0, '这种要建议再试，不是劝退');
  assert.match(r.advice, /不是题难/);
});

test('四种判定互斥且覆盖：任给两个数都有且只有一个答案', () => {
  const seen = new Set();
  for (const g0 of [0, 0.3, 0.9, 1]) {
    for (const g1 of [0, 0.3, 0.9, 1]) {
      const v = judgeDifficulty(g0, g1, 1).verdict;
      assert.ok(['tooEasy', 'oneShot', 'fits', 'stuckTried', 'stuckRejected'].includes(v), '未知判定 ' + v);
      seen.add(v);
    }
  }
  assert.equal(seen.size, 4, '四种（不含 stuckRejected，它要 meta）都得能被走到，实得 ' + [...seen].join(','));
});
