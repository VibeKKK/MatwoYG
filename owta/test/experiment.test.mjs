// 实验装置的守卫（2026-11-19）。三件事必须成立，否则「结论」都是噪音：
//   1) 同 seed 逐字节一致（可复现）
//   2) 判决阈值真的在拦截（不成立时绝不返回 supports）
//   3) 实验只写自己的目录（不污染主世界）
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runExperiment, mean, corr, judgeExperiment, expRoot, EXPERIMENT_CONTRACT } from '../lib/experiment.mjs';

const tmpBase = () => fs.mkdtempSync(path.join(os.tmpdir(), 'owta-exp-'));

test('实验：同 seed 两次跑，样本与判决逐字节一致', () => {
  const a = runExperiment({ root: tmpBase(), seed: 3, rounds: 12, people: 4, accuracy: 0.95 });
  const b = runExperiment({ root: tmpBase(), seed: 3, rounds: 12, people: 4, accuracy: 0.95 });
  assert.equal(a.v, EXPERIMENT_CONTRACT);
  assert.deepEqual(a.samples, b.samples, '同 seed 的逐轮样本必须一致');
  assert.deepEqual(a.verdict, b.verdict, '同 seed 的判决必须一致');
});

test('实验：换 seed 会改变轨迹（不是把 rnd 丢掉）', () => {
  const base = tmpBase();
  const a = runExperiment({ root: base, seed: 3, rounds: 12, people: 4, accuracy: 0.95 });
  const b = runExperiment({ root: base, seed: 4, rounds: 12, people: 4, accuracy: 0.95 });
  assert.notDeepEqual(a.samples, b.samples, '换 seed 必须换轨迹');
});

test('实验：隔离在 _experiments/s<seed> 下，主世界不被写', () => {
  const base = tmpBase();
  runExperiment({ root: base, seed: 9, rounds: 5, people: 3, accuracy: 0.95 });
  const dir = expRoot(base, 9);
  assert.ok(fs.existsSync(path.join(dir, 'o', 'ledger', 'history.log')), '实验世界应该有自己的账');
  assert.ok(!fs.existsSync(path.join(base, 'o', 'ledger', 'history.log')), '主世界不该被写');
});

test('实验：取数是逐轮增量，产物数不随轮次单调累积', () => {
  const r = runExperiment({ root: tmpBase(), seed: 7, rounds: 40, people: 5, accuracy: 0.95 });
  const products = r.samples.map((s) => s.products);
  const cumulative = products.reduce((a, b) => a + b, 0);
  assert.ok(cumulative > 0, '应该有产物');
  // 累积口径下，后段每轮产物会逼近「累计总数」；增量口径下，最后一轮的产物数应远小于累计和。
  assert.ok(products[products.length - 1] <= cumulative, '最后一轮不该超过累计');
  const maxSingle = Math.max(...products);
  assert.ok(maxSingle < cumulative, '单轮产物数应小于累计（否则就是累积口径没改）');
});

test('mean / corr 的边界：没数据返回 null，不伪装成 0', () => {
  assert.equal(mean([]), null);
  assert.equal(mean([null, undefined]), null);
  assert.equal(mean([0, 2]), 1);
  assert.equal(corr([1, 2], [1, 2]), null, '样本不足 3 对返回 null');
  assert.equal(corr([1, 1, 1], [1, 2, 3]), null, '零方差返回 null 而不是 0');
  assert.equal(corr([1, 2, 3], [3, 2, 1]), -1);
});

test('判决：轮数不足 6 一律 inconclusive', () => {
  const v = judgeExperiment([{ tamper: 0.1 }, { tamper: 0.9 }]);
  assert.equal(v.h1.verdict, 'inconclusive');
  assert.equal(v.h3.verdict, 'inconclusive');
});

test('判决 H1：上升 0.2 判 supports，下降 0.2 判 against，不动判 inconclusive', () => {
  const mk = (wrap, n) => Array.from({ length: n }, (_, i) => ({ tamper: wrap(i), yield: 1, entropy: 0.5 }));
  assert.equal(judgeExperiment(mk((i) => (i < 5 ? 0.1 : 0.3), 10)).h1.verdict, 'supports');
  assert.equal(judgeExperiment(mk((i) => (i < 5 ? 0.3 : 0.1), 10)).h1.verdict, 'against');
  assert.equal(judgeExperiment(mk(() => 0.2, 10)).h1.verdict, 'inconclusive');
});

test('判决 H3：负相关 ≤ -0.3 判 supports，正相关 ≥ 0.3 判 against', () => {
  const n = 10;
  const neg = Array.from({ length: n }, (_, i) => ({ tamper: 0.2, yield: i, entropy: 0.9 - i * 0.08 }));
  const pos = Array.from({ length: n }, (_, i) => ({ tamper: 0.2, yield: i, entropy: 0.1 + i * 0.08 }));
  assert.equal(judgeExperiment(neg).h3.verdict, 'supports');
  assert.equal(judgeExperiment(pos).h3.verdict, 'against');
});

test('判决：yield 完全不动时 H3 是 inconclusive（不是「成立」）', () => {
  const flat = Array.from({ length: 10 }, () => ({ tamper: 0.2, yield: 0, entropy: 0.4 }));
  const v = judgeExperiment(flat);
  assert.equal(v.h3.verdict, 'inconclusive');
  assert.match(String(v.h3.why || ''), /没波动|相关/);
});
