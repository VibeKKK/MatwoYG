// owta/test/evolve_parallel.test.mjs —— 全族评分必须并发，且并发不许把分数安错人。
//
// 盯三件事：
//   ① scoreOfAsync 与 scoreOf 返回同一个形状（字段少了主循环不会报错，只会写成 undefined）；
//   ② 4 个个体并行真的短于串行（judge 成本 300ms，串行就是 4 份 300ms 相加）；
//   ③ 顺序不乱 —— 每个人的分数必须对得上自己的 id，否则并发就是在替别人签字。
//
// 判官故意做得慢（默写 300ms）：不慢的话串行也「很快」，这个测试证明不了任何事。
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scoreOf, scoreOfAsync, scoreAll, evolve, loadDemand } from '../lib/evolve.mjs';

const CASE_MS = 300;
const CASES = ['alpha', 'beta', 'gamma', 'delta'];
const NL = String.fromCharCode(10);

// 产物里出现 [[alpha]] 就算该例通过 —— 判官只读文件数标记，不需要理解代码。
function textFor(...names) {
  return 'export const ok = 1;' + NL + names.map((n) => '// [[' + n + ']]').join(NL);
}

function makeWorld(opts) {
  const o = opts || {};
  const costMs = o.costMs == null ? CASE_MS : o.costMs;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owta-par-'));
  const body = o.judgeBody || [
    "import fs from 'node:fs';",
    "const text = fs.readFileSync(process.argv[2], 'utf8');",
    'const CASES = ' + JSON.stringify(CASES) + ';',
    "const passed = CASES.filter((c) => text.indexOf('[[' + c + ']]') >= 0);",
    'await new Promise((r) => setTimeout(r, ' + costMs + '));',
    "console.log(JSON.stringify({ passed: passed.length, total: CASES.length, fail: CASES.filter((c) => passed.indexOf(c) < 0), detail: ['慢判官'] }));",
  ].join(NL);
  fs.writeFileSync(path.join(dir, 'judge.mjs'), body, 'utf8');
  const judge = { cmd: 'node judge.mjs {file}', file: 'a.mjs', cases: CASES.length };
  if (o.timeoutMs) judge.timeoutMs = o.timeoutMs;
  // factory:false —— 这个测试只管判分，不拉出厂检验（那会把测量变成测 atwo）
  fs.writeFileSync(path.join(dir, 'demand.json'), JSON.stringify({ task: '并发判分', judge, baseline: 1, factory: false }, null, 2), 'utf8');
  const demand = loadDemand(dir);
  // 缓存必须关：命中的话并发与串行都是 0ms，这个测试就什么也没测
  demand.__noCache = true;
  return { dir, demand };
}

test('① 异步判分与同步判分返回同一个形状（成功 / 读不通 / 超时）', async () => {
  // 成功：3/4
  const A = makeWorld();
  const B = makeWorld();
  const text = textFor('alpha', 'beta', 'gamma');
  const sync = scoreOf(A.dir, A.demand, text, 's-ok');
  const asy = await scoreOfAsync(B.dir, B.demand, text, 'a-ok');
  assert.deepEqual(Object.keys(asy).sort(), Object.keys(sync).sort(), '字段集合必须逐字一致');
  assert.equal(sync.score, 0.75);
  assert.equal(asy.score, sync.score);
  assert.equal(asy.passed, sync.passed);
  assert.equal(asy.total, sync.total);
  assert.deepEqual(asy.failNames, sync.failNames, '失败用例名也要一致（主循环靠它回灌给模型）');
  assert.deepEqual(asy.failNames, ['delta']);
  assert.deepEqual(asy.detail, sync.detail);
  assert.equal(typeof asy.file, 'string');
  assert.ok(asy.file.endsWith('a.mjs'), 'file 要指向这次的产物：' + asy.file);
  assert.equal(typeof asy.cmd, 'string');
  assert.equal(asy.error, undefined, '成功的判分不该带 error 字段');
  assert.equal(sync.error, undefined);

  // 读不通：判官只吐垃圾
  const C = makeWorld({ costMs: 0, judgeBody: "console.log('boom');" });
  const D = makeWorld({ costMs: 0, judgeBody: "console.log('boom');" });
  const sBad = scoreOf(C.dir, C.demand, text, 's-bad');
  const aBad = await scoreOfAsync(D.dir, D.demand, text, 'a-bad');
  assert.deepEqual(Object.keys(aBad).sort(), Object.keys(sBad).sort(), '失败形状的字段集合也要一致');
  assert.equal(aBad.score, 0);
  assert.equal(aBad.passed, 0);
  assert.equal(aBad.total, CASES.length);
  assert.ok(String(aBad.error).startsWith('judge 没有给出'), '失败要说清为什么：' + aBad.error);
  assert.ok(String(sBad.error).startsWith('judge 没有给出'));

  // 超时：判官要 1500ms，预算只有 300ms —— 异步版不许挂死（Windows 上 shell 超时只杀 cmd.exe）
  const E = makeWorld({ costMs: 1500, timeoutMs: 300 });
  const F = makeWorld({ costMs: 1500, timeoutMs: 300 });
  const sTo = scoreOf(E.dir, E.demand, text, 's-to');
  const aTo = await scoreOfAsync(F.dir, F.demand, text, 'a-to');
  assert.deepEqual(Object.keys(aTo).sort(), Object.keys(sTo).sort(), '超时形状的字段集合也要一致');
  assert.equal(aTo.score, 0);
  assert.equal(aTo.total, CASES.length, '超时按 demand.judge.cases 记总数');
  assert.ok(String(aTo.error).startsWith('judge 超时被杀'), '超时要写明是被杀的：' + aTo.error);
  assert.ok(String(sTo.error).startsWith('judge 超时被杀'));
});

test('② 4 个个体并行判分：墙钟明显短于串行', async () => {
  const texts = [textFor('alpha'), textFor('alpha', 'beta'), textFor(), textFor('alpha', 'beta', 'gamma')];
  const list = texts.map((t, i) => ({ id: 'p' + i, text: t }));

  // 基线：同一把尺子逐个判（分数不重要，只要每个人都真跑一次 judge）
  const S = makeWorld();
  const t0 = Date.now();
  for (let i = 0; i < texts.length; i += 1) scoreOf(S.dir, S.demand, texts[i], 'ser-' + i);
  const serialMs = Date.now() - t0;

  // 被测路径一：4 个个体的判分本身（这就是「全族评分」那一步）
  const P = makeWorld();
  const t1 = Date.now();
  const scored = await scoreAll(P.dir, P.demand, list, (it) => 'par-' + it.id, 4);
  const parallelMs = Date.now() - t1;
  assert.equal(scored.length, 4);

  // 被测路径二：整个主循环里同一件事的墙钟（附带开销，只作参考）
  const P2 = makeWorld();
  const t2 = Date.now();
  const res = await evolve({
    root: P2.dir, demand: P2.demand, gens: 1, pop: 4, useBank: false,
    variantsOf: (i) => texts[i],
    mutate: async (parent) => parent,
  });
  const genMs = Date.now() - t2;
  assert.equal(res.mode, 'evaluate');

  // 判据一（用户给的绝对口径）：4 个个体并发评分 < 800ms
  assert.ok(parallelMs < 800, '4 路并发评分应 < 800ms，实测 ' + parallelMs + 'ms');
  // 判据二（不依赖机器负载的口径）：串行 ≫ 并行。整机跑 52 个测试文件时绝对数字会涨，
  // 但「串行 = 4 份相加 / 并行 = 1 份」这个比例不变 —— 它才是并发真的生效的证据。
  assert.ok(serialMs > parallelMs * 1.8, '并行必须明显快于串行：串行 ' + serialMs + 'ms vs 并行 ' + parallelMs + 'ms');
  assert.ok(genMs < serialMs, '整代（判分+存档）也不该比串行判分慢：' + genMs + 'ms vs ' + serialMs + 'ms');
  console.log('# 4 个体判分：串行 ' + serialMs + 'ms ｜ 并发 ' + parallelMs + 'ms（提速 ' + (serialMs / parallelMs).toFixed(2) + '×）｜ 整代 ' + genMs + 'ms');
});

test('③ 并发不许把分数安错人：每个 id 的分数都对得上自己的产物', async () => {
  const mine = {
    g0p0: textFor('alpha'),                       // 1/4
    g0p1: textFor('alpha', 'beta'),               // 2/4
    g0p2: textFor(),                              // 0/4
    g0p3: textFor('alpha', 'beta', 'gamma'),      // 3/4
  };
  const expect = { g0p0: 0.25, g0p1: 0.5, g0p2: 0, g0p3: 0.75 };

  const W = makeWorld();
  const res = await evolve({
    root: W.dir, demand: W.demand, gens: 1, pop: 4, useBank: false,
    variantsOf: (i) => mine['g0p' + i],
    mutate: async (parent) => parent,
  });

  const rows = fs.readFileSync(res.lineageFile, 'utf8').trim().split(NL).filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(rows.length, 4, '一代四人四行谱系，实得 ' + rows.length);
  for (const row of rows) {
    assert.equal(row.score, expect[row.id], 'id ' + row.id + ' 拿到 ' + row.score + '，应得 ' + expect[row.id] + '（分数被安到别人头上了）');
    assert.equal(row.passed, Math.round(expect[row.id] * CASES.length), 'id ' + row.id + ' 的通过数不匹配');
  }
  // 顺序也要对：谱系按 colony 原顺序落盘，g0p0..g0p3
  assert.deepEqual(rows.map((r) => r.id), ['g0p0', 'g0p1', 'g0p2', 'g0p3']);
  // 池子本身也吐同样的顺序
  const W2 = makeWorld();
  const list = [0, 1, 2, 3].map((i) => ({ id: 'x' + i, text: mine['g0p' + i] }));
  const pooled = await scoreAll(W2.dir, W2.demand, list, (it) => 'pool-' + it.id, 4);
  assert.deepEqual(pooled.map((r) => r.score), [0, 1, 2, 3].map((i) => expect['g0p' + i]), 'scoreAll 的结果必须与输入一一对应');
});
