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
import { readTable, gather, tablePath, collectTruth } from '../lib/dispatch-cli.mjs';
import { judge, CUT } from '../vm/judge.mjs';

const deps = { judge, cut: CUT };
// 每个用例一个干净根：这些断言要看「盘上有什么」，共用目录会互相污染。
const tmpRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-'));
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
test('批次号归一：目录名 20261123-120000 与 taskId 20261123120000 必须认成同一批', () => {
  const root = tmpRoot();
  const bd = path.join(root, '.atw', 'fanout', '20261123-120000');
  fs.mkdirSync(path.join(root, 'lib'), { recursive: true });
  // 用真正的 dispatch.mjs 当被引文件：check() 要拿盘上的文本去对「它说的」和「盘上的」是否一致。
  fs.copyFileSync(new URL('../lib/dispatch.mjs', import.meta.url), path.join(root, 'lib', 'dispatch.mjs'));
  fs.mkdirSync(bd, { recursive: true });
  fs.writeFileSync(path.join(bd, 'child-1.md'), [
    'ANSWER:',
    'lib/dispatch.mjs 里 pairOf 把同 family 同 task 的两条观测配成一对，另一条不配对就丢弃。',
    '',
    'EVIDENCE:',
    // 这一行故意指到不存在的位置：本用例要的是「批次认得出、断言核不动」，
    // 2026-12-01 之前这里写 :60（当时那行确实是 pairOf），dispatch.mjs 一改行号就对上了，
    // 于是「核不动」变成「核得动」，用例失效却看不出来 —— 固定成越界行号才不会再漂。
    '- lib/dispatch.mjs:9999 — 这里就是 pairOf',
    '',
    'FALSIFY:',
    '如果我数错行，位置会整体偏 1',
  ].join(String.fromCharCode(10)));
  fs.mkdirSync(path.join(root, 'memory'), { recursive: true });
  fs.writeFileSync(path.join(root, 'memory', 'cost.jsonl'), JSON.stringify({
    kind: 'fanout-child', taskId: '20261123120000', ms: 5000, tokensIn: 100, tokensOut: 50, source: 'measured',
  }) + String.fromCharCode(10));
  const t = collectTruth(root, {});
  // 归一后必须认成同一批：否则「这批花了多少」与「这批产出了什么」永远对不上账。
  assert.ok(t.seen.has('20261123120000'), '批次要被扫到');
  // 至于真值是不是 0，那是产物的问题，不是连线的问题 —— 这里不假装 verified>0。
  const g = gather(root, {});
  assert.equal(g.observations.filter((o) => o.tool === 'atwo').length, 1);
  assert.ok(g.gaps.some((s) => /一条断言都核不动/.test(s)), '认得这批、但没有真值 —— 要如实说');
  assert.ok(!g.gaps.some((s) => /批次号在 \.atw\/fanout 里找不到/.test(s)), '认出来了就不许说找不到');
});
test('批次在盘上但产物核不动 → 报「有代价没真值」，不报「对不上账」', () => {
  const root = tmpRoot();
  const bd = path.join(root, '.atw', 'fanout', '20261123-130000');
  fs.mkdirSync(bd, { recursive: true });
  fs.writeFileSync(path.join(bd, 'child-1.md'), 'ANSWER: 我觉得挺好的' + String.fromCharCode(10));
  fs.mkdirSync(path.join(root, 'memory'), { recursive: true });
  fs.writeFileSync(path.join(root, 'memory', 'cost.jsonl'), JSON.stringify({
    kind: 'fanout-child', taskId: '20261123-130000', ms: 5000, tokensIn: 100, tokensOut: 50, source: 'measured',
  }) + String.fromCharCode(10));
  const g = gather(root, {});
  assert.ok(g.gaps.some((s) => /一条断言都核不动/.test(s)), '要给出「有代价没真值」');
  assert.ok(!g.gaps.some((s) => /批次号在 \.atw\/fanout 里找不到/.test(s)), '批次找得到时不许说找不到');
});

test('owta 侧代价账：读 <root>/o/ledger/cost.jsonl，clueRight 当真值，token 如实记 0', () => {
  const root = tmpRoot();
  const w = tmpRoot();
  fs.mkdirSync(path.join(w, 'o', 'ledger'), { recursive: true });
  fs.writeFileSync(path.join(w, 'o', 'ledger', 'cost.jsonl'), [
    JSON.stringify({ round: 1, wallMs: 900, actions: 3, clueRight: 1 }),
    JSON.stringify({ round: 2, wallMs: 800, actions: 4, clueRight: 0 }),
  ].join(String.fromCharCode(10)));
  const g = gather(root, { owtaRoot: w });
  const owta = g.observations.filter((o) => o.tool === 'owta');
  assert.equal(owta.length, 2);
  assert.equal(owta[0].verified, 1, 'clueRight 就是真值代理');
  assert.equal(owta[0].tokens, 0, 'owta 不采 token，如实记 0 而不是猜一个');
  assert.ok(g.gaps.some((s) => /owta 侧 token 未采/.test(s)), '如实记 0 就必须在降级里点名');
});

test('两个世界跑的不是同一件事，任务键必须带世界名（不许跨世界直接配对）', () => {
  const root = tmpRoot();
  const a = tmpRoot();
  const b = tmpRoot();
  for (const w of [a, b]) {
    fs.mkdirSync(path.join(w, 'o', 'ledger'), { recursive: true });
    fs.writeFileSync(path.join(w, 'o', 'ledger', 'cost.jsonl'), JSON.stringify({ round: 1, wallMs: 500, actions: 2, clueRight: 1 }) + String.fromCharCode(10));
  }
  const ga = gather(root, { owtaRoot: a }).observations.filter((o) => o.tool === 'owta');
  const gb = gather(root, { owtaRoot: b }).observations.filter((o) => o.tool === 'owta');
  assert.notEqual(ga[0].task, gb[0].task, '世界不同，任务键必须不同');
  assert.equal(pairOf([...ga, ...gb]).length, 0, '跨世界不许配成对');
});
// ─── 选择与整合（2026-11-23 用户补的第三件事）─────────────────────────────────
// 这些断言守的不是「函数能跑」，是四条底线：缺数据不许读成通过 / mech 才有否决权 /
// tri 只定方向 / 绝不缝合源码、绝不票数平均。
import {
  sectorFacts, blockedBy, judgeVerified, rankCandidates, tryCompose, arbitrate,
  formatPick, CANDIDATE_CONTRACT,
} from '../lib/dispatch.mjs';

const cand = (who, o = {}) => ({
  who, file: o.file || 'lib/x.mjs',
  // unit 缺省回落到 file：同一份文件 = 同一个单元。要模拟「不同单元」必须显式传。
  ...(o.unit ? { unit: o.unit } : {}),
  mech: o.mech || { compile: true, test: true, ext: true },
  tri: o.tri || { value: 1, confidence: 0.99 },
  meter: o.meter || { verified: 5, wallMs: 1000, tokens: 1000, bytes: 500 },
  attest: o.attest || { hash: 'h-' + who, ok: true },
});
const SELFCHECK = { ref: 1, stub: 0 };

test('缺字段是 unknown，不许被读成通过', () => {
  const f = sectorFacts({ who: 'atwo', file: 'a', mech: {}, meter: {} });
  assert.equal(f.mech.compile, undefined);
  assert.equal(f.mech.test, undefined);
  assert.equal(f.attest.ok, undefined);
  assert.equal(blockedBy(f, {}), null, 'unknown 不淘汰，但也不等于通过');
  assert.equal(JSON.stringify(f).includes('"compile":true'), false, '缺就是缺，不许补 true');
});

test('判官自检不过时，外部判官没有否决权', () => {
  const f = sectorFacts(cand('atwo', { mech: { compile: true, test: true, ext: false } }));
  assert.equal(blockedBy(f, {}), null, '没自检 → ext 只排序不淘汰');
  assert.equal(blockedBy(f, { judgeSelfcheck: { ref: 1, stub: 1 } }), null, '空壳拿不到 0 分 = 判官坏了');
  assert.equal(blockedBy(f, { judgeSelfcheck: { ref: 1, stub: 1 } }), null, '判官分不出好坏（gap=0）→ 不许淘汰');
  assert.equal(blockedBy(f, { judgeSelfcheck: SELFCHECK }), 'mech:ext', '自检过了才有否决权');
  // 判据是「分得清」，不是「空壳必须 0 分」：种子带真实导出后能拿 2/14，那是合理的。
  assert.equal(judgeVerified(SELFCHECK), true);
  assert.equal(judgeVerified({ ref: 1, stub: 0.143 }), true, '14/14 vs 2/14 → gap 0.857，可用');
  assert.equal(judgeVerified({ ref: 1, stub: 0.95 }), false, 'gap 0.05 → 判官形同虚设');
  assert.equal(judgeVerified({ ref: 0.8, stub: 0 }), false, '参考实现都拿不到满分 → 判官坏了');
  assert.equal(judgeVerified({ ref: 1, stub: 0.143 }, { minGap: 0.9 }), false, '门槛可被契约收紧');
});

test('编译/测试不过直接淘汰，三值机救不回来', () => {
  const f = sectorFacts(cand('owta', { mech: { compile: false, test: true, ext: true } }));
  assert.equal(blockedBy(f, { judgeSelfcheck: SELFCHECK }), 'mech:compile');
  const r = rankCandidates([cand('owta', { mech: { compile: false } }), cand('atwo')], { judgeSelfcheck: SELFCHECK });
  assert.equal(r.pick, 'atwo');
  assert.equal(r.rejected[0].sector, 'mech');
});

test('择优按 verified 排序，且不把两边的分数加起来', () => {
  const r = rankCandidates([
    cand('atwo', { meter: { verified: 7, wallMs: 1000, tokens: 1000, bytes: 900 } }),
    cand('owta', { meter: { verified: 6, wallMs: 1000, tokens: 1000, bytes: 400 } }),
  ], { judgeSelfcheck: SELFCHECK });
  assert.equal(r.pick, 'atwo');
  assert.equal(r.ordered.length, 2);
  assert.equal(r.ordered[0].verified, 7);
  assert.equal(r.ordered[1].verified, 6);
  assert.equal(r.degraded.includes('tie'), false);
});

test('完全同分时报 tie 并说清是按字节数拆的', () => {
  const r = rankCandidates([
    cand('atwo', { meter: { verified: 5, wallMs: 1000, tokens: 1000, bytes: 400 } }),
    cand('owta', { meter: { verified: 5, wallMs: 1000, tokens: 1000, bytes: 400 } }),
  ], { judgeSelfcheck: SELFCHECK });
  assert.equal(r.degraded.includes('tie'), true);
});

test('没有「有结论」的三值时降级，不假装有方向', () => {
  const r = rankCandidates([cand('atwo', { tri: { value: -1, confidence: 0.4 } })], { judgeSelfcheck: SELFCHECK });
  assert.equal(r.degraded.includes('tri-undecided'), true);
  assert.equal(r.pick, 'atwo', '仍要给出去，但要说清楚这是判不了');
});

test('整合：同文件分数不同 → 选高者，不拼', () => {
  const c = tryCompose(
    cand('atwo', { meter: { verified: 7, wallMs: 1, tokens: 1, bytes: 100 } }),
    cand('owta', { meter: { verified: 6, wallMs: 1, tokens: 1, bytes: 900 } }),
    { judgeSelfcheck: SELFCHECK },
  );
  assert.equal(c.accepted, false);
  assert.match(c.reason, /不拼/);
});

test('整合：同文件同分 → 只保留一份，源码不缝合', () => {
  const c = tryCompose(
    cand('atwo', { meter: { verified: 5, wallMs: 1, tokens: 1, bytes: 900 } }),
    cand('owta', { meter: { verified: 5, wallMs: 1, tokens: 1, bytes: 400 } }),
    { judgeSelfcheck: SELFCHECK },
  );
  assert.equal(c.accepted, true);
  assert.equal(c.mode, 'one-side');
  assert.equal(c.keep, 'owta');
  assert.equal(c.suture, false);
});

test('整合：不同单元 → 允许拼，但必须重跑扇区', () => {
  const c = tryCompose(
    cand('atwo', { file: 'lib/a.mjs', unit: 'lib/a.mjs' }),
    cand('owta', { file: 'lib/b.mjs', unit: 'lib/b.mjs' }),
    { judgeSelfcheck: SELFCHECK },
  );
  assert.equal(c.accepted, true);
  assert.equal(c.mode, 'join');
  assert.equal(c.rescore, 'required');
});

test('整合：有一侧机械扇区没过就整单拒绝', () => {
  const c = tryCompose(
    cand('atwo', { file: 'lib/a.mjs', unit: 'lib/a.mjs', mech: { compile: false } }),
    cand('owta', { file: 'lib/b.mjs', unit: 'lib/b.mjs' }),
    { judgeSelfcheck: SELFCHECK },
  );
  assert.equal(c.accepted, false);
  assert.match(c.reason, /机械扇区没过/);
});

test('整合：同一个单元的两份实现，哪怕路径不同也不许拼', () => {
  const c = tryCompose(
    cand('atwo', { file: 'a-impl.mjs', unit: 'lib/util/timers.js' }),
    cand('owta', { file: 'b-impl.mjs', unit: 'lib/util/timers.js' }),
    { judgeSelfcheck: SELFCHECK },
  );
  assert.equal(c.accepted, true, '同分同单元 → 允许「留一份」');
  assert.equal(c.mode, 'one-side');
  assert.equal(c.suture, false);
});

test('缺 unit 时拒绝拼（不知道是不是同一件事，就不许合）', () => {
  const c = tryCompose(
    { who: 'atwo', mech: { compile: true, test: true }, meter: { verified: 5, bytes: 10 } },
    { who: 'owta', mech: { compile: true, test: true }, meter: { verified: 5, bytes: 20 } },
    { judgeSelfcheck: SELFCHECK },
  );
  assert.equal(c.accepted, false);
  assert.match(c.reason, /缺 unit/);
});

test('arbitrate 同时给择优与整合建议，且带契约名', () => {
  const r = arbitrate([cand('atwo', { file: 'lib/a.mjs' }), cand('owta', { file: 'lib/b.mjs' })], { judgeSelfcheck: SELFCHECK });
  assert.equal(r.contract, CANDIDATE_CONTRACT);
  assert.ok(r.pick);
  assert.equal(r.compose.length, 1);
  assert.ok(formatPick(r).startsWith('[择优]'));
});

test('一个候选都没有时给 no-candidates，而不是编一个赢家', () => {
  const r = rankCandidates([], { judgeSelfcheck: SELFCHECK });
  assert.equal(r.ok, false);
  assert.equal(r.pick, null);
  assert.deepEqual(r.degraded, ['no-candidates']);
});
