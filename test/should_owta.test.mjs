// test/should_owta.test.mjs —— 任务分流：atwo 派 / owta 扩 / 自己干。
//
// 为什么需要这组测试（真事）：owta 一直被当「实验区」，于是所有派活都走 atwo fanout，
// 而 fanout 并行的是「单元」（N 份互不相同的产物），不是「尝试」（同一个问题 N 遍）。
// 把「哪种写法更好，跑几十次看分布」派给 fanout，会拿回一份看着像结论的东西；
// 把「把这 30 个文件统一改名」扔给 owta，会得到一堆没有收敛的候选。
// 这一层判据就是把这两种事分开，并且必须可解释 —— 每条结论都要能指出触发词。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { shouldDelegate, formatShould } from '../lib/should.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = fs.readFileSync(path.join(HERE, '..', 'lib', 'should.mjs'), 'utf8');

test('解空间探索 → expand', () => {
  const r = shouldDelegate('试试看哪种写法更好');
  assert.equal(r.verdict, 'expand');
  assert.equal(r.pipe, 'owta');
  assert.ok(r.expandSignals.some((s) => s.key === 'explore'));
});

test('要跑很多次 → expand', () => {
  const r = shouldDelegate('这件事要跑几十次才看得出规律');
  assert.equal(r.verdict, 'expand');
  assert.ok(r.expandSignals.some((s) => s.key === 'many-trials'));
});

test('要看分布 → expand', () => {
  const r = shouldDelegate('跑几十次看大多数情况下会不会都超时');
  assert.equal(r.verdict, 'expand');
  assert.ok(r.expandSignals.some((s) => s.key === 'distribution'));
});

test('要可核交付 → 不是 expand（那是 atwo 的地盘）', () => {
  const r = shouldDelegate('把这些结论整理成可核的报告交给别人验收');
  assert.notEqual(r.verdict, 'expand');
  assert.ok(r.expandSignals.some((s) => s.key === 'need-verdict' && s.weight < 0));
});

test('只要一个答案 → 不是 expand', () => {
  const r = shouldDelegate('给我一个确切的答案，就一个');
  assert.notEqual(r.verdict, 'expand');
  assert.ok(r.expandSignals.some((s) => s.key === 'one-answer'));
});

test('机械改造仍是 delegate，没有被 owta 抢走', () => {
  const r = shouldDelegate('把这三个文件的 import 统一改成 ESM');
  assert.equal(r.verdict, 'delegate');
  assert.equal(r.expandScore, 0);
});

test('依赖上下文的判断仍是 self', () => {
  const r = shouldDelegate('刚才那段代码为什么会出现这个现象');
  assert.equal(r.verdict, 'self');
});

test('两条路都强 → 不是二选一，是流水线', () => {
  // 「对比几种」= 探索（owta），「各自独立列出来」+「多份」= atwo 的 multi/independent
  const r = shouldDelegate('对比几种写法各自独立跑几十次，把每个文件都列出来');
  assert.equal(r.pipe, 'owta→atwo');
  assert.equal(r.verdict, 'delegate', '两边都强时仍落在 atwo —— 它有裁决');
  assert.ok(formatShould(r).includes('流水线'));
});

test('veto 优先于任何 owta 分', () => {
  const r = shouldDelegate('跑几十次试试哪种删库方式更快');
  assert.equal(r.verdict, 'self');
  assert.equal(r.score, -99);
  assert.ok(r.vetoed.length > 0);
});

test('contract 版本与字段齐备', () => {
  const r = shouldDelegate('试试看哪种写法更好');
  assert.equal(r.contract, 'atwo-should/2');
  assert.ok(Array.isArray(r.expandSignals));
  assert.equal(typeof r.expandScore, 'number');
  assert.ok('pipe' in r);
});

test('expand 的代价估算是墙钟不是钱', () => {
  const r = shouldDelegate('试试看哪种写法更好，跑几十次');
  assert.equal(r.verdict, 'expand');
  assert.equal(r.est.spendUsd, 0);
  assert.ok(r.est.agents >= 2 && r.est.agents <= 6);
  assert.ok(r.est.rounds >= 2 && r.est.rounds <= 8);
  assert.ok(r.est.totalSec > 0);
});

test('人读版点明 owta 与代价', () => {
  const out = formatShould(shouldDelegate('试试看哪种写法更好，本地跑几十次看分布'));
  assert.ok(out.includes('扩量（owta 世界）'));
  assert.ok(out.includes('个体 ×'));
  assert.ok(out.includes('墙钟'));
});

test('源码守卫：owta 判据与 atwo 判据是两张表，不许互相打分', () => {
  assert.ok(/const OWTA_SIGNALS = \[/.test(SRC), 'owta 判据要独立成表');
  assert.ok(!/OWTA_SIGNALS[\s\S]{0,400}score \+=/.test(SRC), 'owta 信号不许写进 atwo 的 score');
  assert.ok(SRC.includes('expandScore'), '要单独累加');
});
