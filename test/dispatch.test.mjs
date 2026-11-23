/**
 * 中间适配层的判据测试。这些断言不是在测「函数能跑」，是在测三条硬约束还在不在：
 * 只加权不合并 / 依据只吃外部结算 / 族级低频。约束一旦被悄悄放宽，这里必须红。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  pairOf, unitCost, advantage, allocateFamily, allocate, killCheck,
  formatDispatch, TIERS, DEFAULT_WEIGHTS, DISPATCH_CONTRACT,
} from '../lib/dispatch.mjs';
import { readTable, gather, tablePath } from '../lib/dispatch-cli.mjs';
import { judge, CUT } from '../vm/judge.mjs';

const deps = { judge, cut: CUT };
const obs = (family, tool, o = {}) => ({
  family, tool, task: o.task || 't1',
  wallMs: o.wallMs ?? 1000, tokens: o.tokens ?? 1000,
  verified: o.verified ?? 1, source: o.source || 'measured',
});

test('verified=0 时算不出单位代价 —— 拿不到真值就不能比便宜', () => {
  assert.equal(unitCost({ wallMs: 100, tokens: 100, verified: 0 }), null);
  assert.equal(unitCost({ wallMs: 100, tokens: 100, verified: 2 }), 100);
  assert.equal(unitCost({ wallMs: NaN, tokens: 1, verified: 1 }), null);
});

test('只有两边都在才算一对可比观测', () => {
  const p = pairOf([obs('f', 'atwo'), obs('f', 'owta', { task: 't1' }), obs('g', 'atwo', { task: 't2' })]);
  assert.equal(p.length, 1);
  assert.equal(p[0].family, 'f');
});

test('优势读数用 log2 比值：atwo 便宜为正，owta 便宜为负', () => {
  const a = advantage(pairOf([obs('f', 'atwo', { wallMs: 100, tokens: 0 }), obs('f', 'owta', { wallMs: 400, tokens: 0 })])[0]);
  assert.equal(a, 2);
  const b = advantage(pairOf([obs('f', 'atwo', { wallMs: 400, tokens: 0 }), obs('f', 'owta', { wallMs: 100, tokens: 0 })])[0]);
  assert.equal(b, -2);
});

test('自报数据一律不进权重 —— 只报降级，不给倾向', () => {
  const r = allocateFamily('f', [obs('f', 'atwo', { source: 'self' }), obs('f', 'owta', { source: 'self' })], deps);
  assert.equal(r.tier, 'even');
  assert.deepEqual(r.weights, DEFAULT_WEIGHTS);
  assert.deepEqual(r.degraded, ['evidence-self-only']);
  assert.match(r.reason, /不许进权重/);
});

test('一个族一对 measured 观测都没有时，降级理由要说「没有可比观测」', () => {
  const r = allocateFamily('f', [obs('f', 'atwo')], deps);
  assert.deepEqual(r.degraded, ['evidence-none']);
  assert.equal(r.usable, 0);
});

test('atwo 明显更省时权重偏 atwo，且档位来自契约阈值', () => {
  const list = [];
  for (let i = 0; i < 9; i++) {
    list.push(obs('f', 'atwo', { task: 't' + i, wallMs: 100, tokens: 0 }));
    list.push(obs('f', 'owta', { task: 't' + i, wallMs: [760, 700, 810, 670, 730, 780, 620, 800, 740][i], tokens: 0 }));
  }
  const r = allocateFamily('f', list, deps);
  assert.equal(r.judge.value, 1);
  assert.equal(r.tier, 'lean');
  assert.deepEqual(r.weights, TIERS.lean);
});

test('owta 明显更省时权重整体翻转（不是只减 atwo 那一半）', () => {
  const list = [];
  for (let i = 0; i < 9; i++) {
    list.push(obs('f', 'atwo', { task: 't' + i, wallMs: [760, 700, 810, 670, 730, 780, 620, 800, 740][i], tokens: 0 }));
    list.push(obs('f', 'owta', { task: 't' + i, wallMs: 100, tokens: 0 }));
  }
  const r = allocateFamily('f', list, deps);
  // 这里刻意不断言 value：atwo 的三值机判的是「能不能判」，全负 z 也会回 value=1。
  // 方向只能看 meanZ 的符号 —— 这正是最容易被误用的地方。
  assert.ok(r.judge.meanZ < 0, 'meanZ 应为负（owta 更便宜）');
  assert.deepEqual(r.weights, { atwo: TIERS.lean.owta, owta: TIERS.lean.atwo });
});

test('三值机的 value 是「可判性」不是「方向」—— 全负 z 也回 value=1，方向必须读 meanZ', () => {
  const list = [];
  for (let i = 0; i < 9; i++) {
    list.push(obs('f', 'atwo', { task: 't' + i, wallMs: [760, 700, 810, 670, 730, 780, 620, 800, 740][i], tokens: 0 }));
    list.push(obs('f', 'owta', { task: 't' + i, wallMs: 100, tokens: 0 }));
  }
  const r = allocateFamily('f', list, deps);
  // 这一条钉的是契约语义：strength = tanh(|meanZ|)，取绝对值 → 证据越一致越强，与方向无关。
  // 谁要是把 value 当方向用，就会把「owta 明显更便宜」判成「偏 atwo」。
  assert.equal(r.judge.value, 1, 'value=1 只表示「证据足够强」，不表示 atwo 更好');
  assert.ok(r.judge.meanZ < 0);
  assert.ok(r.weights.owta > r.weights.atwo, '权重必须偏 owta');
  assert.ok(/方向 owta/.test(r.reason), '理由里要写明方向，不能只写 value');
});
test('样本太少要报 small-sample，但结论仍给出（只是打标）', () => {
  const r = allocateFamily('f', [obs('f', 'atwo'), obs('f', 'owta')], deps);
  assert.ok(r.degraded.includes('small-sample'));
  assert.equal(typeof r.weights.atwo, 'number');
});

test('总权重只按有依据的族加权平均，没数据的族不投票', () => {
  const list = [];
  const wl = [760, 700, 810, 670, 730, 780, 620, 800, 740];
  for (let i = 0; i < 9; i++) {
    list.push(obs('strong', 'atwo', { task: 't' + i, wallMs: 100, tokens: 0 }));
    list.push(obs('strong', 'owta', { task: 't' + i, wallMs: wl[i], tokens: 0 }));
    list.push(obs('weak', 'atwo', { task: 't' + i, source: 'self' }));
    list.push(obs('weak', 'owta', { task: 't' + i, source: 'self' }));
  }
  const r = allocate(list, deps);
  assert.deepEqual(r.weights, TIERS.lean);
  assert.equal(r.executes, false);
});

test('完全没有外部证据时总账报 no-external-evidence', () => {
  const r = allocate([obs('f', 'atwo', { source: 'self' }), obs('f', 'owta', { source: 'self' })], deps);
  assert.ok(r.degraded.includes('no-external-evidence'));
  assert.deepEqual(r.weights, DEFAULT_WEIGHTS);
});

test('判死检验：调度明显更省 → kept', () => {
  const rows = [
    { policy: 'atwo', holdout: true, cost: 1000, verified: 1 },
    { policy: 'owta', holdout: true, cost: 2000, verified: 1 },
    { policy: 'dispatch', holdout: true, cost: 800, verified: 1 },
  ];
  const k = killCheck(rows);
  assert.equal(k.verdict, 'kept');
  assert.equal(k.gain, 0.2);
});

test('判死检验：调度打不过最好的固定策略 → over-designed（按定好的判据砍掉）', () => {
  const rows = [
    { policy: 'atwo', holdout: true, cost: 1000, verified: 1 },
    { policy: 'owta', holdout: true, cost: 2000, verified: 1 },
    { policy: 'dispatch', holdout: true, cost: 990, verified: 1 },
  ];
  const k = killCheck(rows);
  assert.equal(k.verdict, 'over-designed');
  assert.match(k.reason, /砍掉/);
});

test('判死检验：缺 holdout 样本 → insufficient，不猜结论', () => {
  const k = killCheck([{ policy: 'atwo', holdout: true, cost: 1, verified: 1 }]);
  assert.equal(k.verdict, 'insufficient');
  assert.match(k.reason, /缺这些策略/);
});

test('配比表契约不符要抛错，不许静默兼容', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-'));
  fs.mkdirSync(path.join(tmp, 'dispatch'));
  fs.writeFileSync(tablePath(tmp), JSON.stringify({ contract: 'wrong/0' }));
  assert.throws(() => readTable(tmp), /契约不符/);
});

test('采集：账本没有 measured 记录时给缺口，不回等权装作结论', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-'))  ;
  fs.mkdirSync(path.join(tmp, 'memory'));
  fs.writeFileSync(path.join(tmp, 'memory', 'cost.jsonl'),
    JSON.stringify({ source: 'estimated', tokensIn: 1, tokensOut: 1, ms: 5 }) + '\n');
  const g = gather(tmp, {});
  assert.equal(g.observations.length, 0);
  assert.ok(g.gaps.some((x) => /没有 source=measured/.test(x)));
});

test('人读输出：把降级写在第一行，不许藏在末尾', () => {
  const r = allocate([obs('f', 'atwo', { source: 'self' }), obs('f', 'owta', { source: 'self' })], deps);
  const out = formatDispatch(r);
  assert.match(out.split('\n')[0], /降级：no-external-evidence/);
});

test('源码守卫：阈值不许写进代码，也不许有 IO / 随机 / 时钟', () => {
  const src = fs.readFileSync(new URL('../lib/dispatch.mjs', import.meta.url), 'utf8');
  assert.equal(/\b0\.45\b/.test(src), false, 'cut.high 不许出现在代码里');
  assert.equal(/\b0\.22\b/.test(src), false, 'cut.mid 不许出现在代码里');
  assert.equal(/Date\.now|Math\.random|readFileSync/.test(src), false, '纯函数层不许有 IO / 时钟 / 随机');
});

test('契约标识可被外部引用', () => {
  assert.equal(DISPATCH_CONTRACT, 'atwo-dispatch/1');
});