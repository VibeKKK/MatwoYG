// owta/test/evolve.test.mjs —— 进化机制本身要能被验，不能只靠一次真跑。
// 这里验的是判据：分数只来自真跑、变异失败不许当下一代、没变强不许报成进化。
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { evolve, loadDemand, scoreOf, extractCode, populationDiverge } from '../lib/evolve.mjs';

/** 造一个小世界：求和题，尺子只认跑出来的数 */
function makeWorld() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owta-evo-'));
  fs.writeFileSync(path.join(dir, 'judge.mjs'), [
    "import { pathToFileURL } from 'node:url';",
    'const CASES = [[0,0],[1,1],[3,6],[10,55]];',
    'let m; try { m = await import(pathToFileURL(process.argv[2]).href); } catch (e) { console.log(JSON.stringify({passed:0,total:4,detail:["import 失败"]})); process.exit(0); }',
    'const f = m.f || m.default;',
    'if (typeof f !== "function") { console.log(JSON.stringify({passed:0,total:4,detail:["没有导出 f"]})); process.exit(0); }',
    'let p = 0; const d = [];',
    'for (const [n,w] of CASES) { let g; try { g = f(n); } catch { d.push("抛错"); continue; } if (g === w) p += 1; else d.push("f(" + n + ")=" + g); }',
    'console.log(JSON.stringify({ passed: p, total: 4, detail: d }));',
  ].join(String.fromCharCode(10)));
  fs.writeFileSync(path.join(dir, 'demand.json'), JSON.stringify({
    task: '求和', judge: { cmd: 'node judge.mjs {file}', file: 'a.mjs', cases: 4 },
    baseline: 1, seed: 'export function f(n){ return n; }',
  }, null, 2));
  return { dir, demand: loadDemand(dir) };
}

test('判分只认跑出来的数：错实现拿不到分', () => {
  const W = makeWorld();
  const r = scoreOf(W.dir, W.demand, 'export function f(n){ return n; }', 'p1');
  assert.equal(r.passed, 2, 'f(n)=n 只对 f(0) 和 f(1)');
  assert.equal(r.score, 0.5);
});

test('判分：对实现拿满分', () => {
  const W = makeWorld();
  const r = scoreOf(W.dir, W.demand, 'export function f(n){ let s=0; for(let i=1;i<=n;i++) s+=i; return s; }', 'p2');
  assert.equal(r.passed, 4);
  assert.equal(r.score, 1);
});

test('判分：跑不起来是 0 分，不是猜一个分', () => {
  const W = makeWorld();
  const r = scoreOf(W.dir, W.demand, 'this is not javascript {{{', 'p3');
  assert.equal(r.score, 0);
  assert.ok(r.error || r.detail, '要留下为什么是 0');
});

test('extractCode 剥 markdown 围栏（不剥的话整段散文会被当源码写盘）', () => {
  const NL = String.fromCharCode(10);
  assert.equal(extractCode('```js' + NL + 'export const a=1;' + NL + '```'), 'export const a=1;');
  assert.equal(extractCode('  export const b=2;  '), 'export const b=2;');
});

test('extractCode 剥掉适配层横幅（那行会让 import 直接失败，代码明明是对的却拿 0 分）', () => {
  const NL = String.fromCharCode(10);
  const dirty = 'ATW SessionStart ✓' + NL + NL + 'export function f(n){ return n; }';
  assert.equal(extractCode(dirty), 'export function f(n){ return n; }');
});

test('extractCode 对对象输入不吐 [object Object]', () => {
  assert.equal(extractCode(null), '');
  assert.equal(extractCode(undefined), '');
});

test('populationDiverge：一样的东西分化是 0，不一样的是正数', () => {
  assert.equal(populationDiverge(['abc def', 'abc def']), 0);
  assert.ok(populationDiverge(['alpha beta', 'gamma delta']) > 0.9);
  assert.equal(populationDiverge(['only one']), null);
});

test('evolve：变异有效时 fitness 上升且超过基线', async () => {
  const W = makeWorld();
  const res = await evolve({
    root: W.dir, demand: W.demand, gens: 3, pop: 2,
    genesOf: (i) => ({ aggression: i ? 0.2 : 0.8, caution: 0.5, curiosity: 0.5, loyalty: 0.5, greed: 0.5, patience: 0.5 }),
    mutate: async () => 'export function f(n){ return n*(n+1)/2; }',
  });
  assert.equal(res.rounds[0].best, 0.5, '首代只有种子');
  assert.equal(res.last.best, 1, '末代满分');
  assert.ok(res.ascend > 0, 'ascend 必须 > 0');
  assert.ok(res.beatDemand, '末代必须达到基线');
  assert.ok(fs.existsSync(res.lineageFile), '谱系文件必须落盘（进化过程要看得见）');
  const lines = fs.readFileSync(res.lineageFile, 'utf8').trim().split(String.fromCharCode(10));
  assert.ok(lines.length >= 6, '3 代 × 2 人 = 6 行谱系，实得 ' + lines.length);
});

test('evolve：变异无效时 ascend=0，不许报成进化', async () => {
  const W = makeWorld();
  const res = await evolve({ root: W.dir, demand: W.demand, gens: 2, pop: 2, mutate: async (parent) => parent });
  assert.equal(res.ascend, 0);
  assert.ok(!res.beatDemand, '没变强就不算达到需求');
});

test('evolve：变异抛错时子代继承父代，不许把空文件当下一代', async () => {
  const W = makeWorld();
  const res = await evolve({
    root: W.dir, demand: W.demand, gens: 2, pop: 2,
    mutate: async () => { throw new Error('通道失败：Max turns exceeded'); },
  });
  assert.equal(res.ascend, 0, '原地不动就是 0 进步');
  assert.equal(res.last.best, 0.5, '应该保持种子的分，而不是掉到 0');
});

test('分化度低时：爬到线上叫收敛（converged），不是塌缩', async () => {
  const W = makeWorld();
  const res = await evolve({
    root: W.dir, demand: W.demand, gens: 3, pop: 2,
    mutate: async () => 'export function f(n){ return n*(n+1)/2; }',
  });
  const lastRound = res.rounds[res.rounds.length - 1];
  assert.equal(lastRound.best, 1);
  assert.equal(lastRound.diverge, 0, '全族写出同一份正解，分化当然是 0');
  assert.equal(lastRound.regime, 'converged', '都做对了才趋同，这是好事');
  assert.equal(res.collapsed, false, '收敛不许报成塌缩');
});

test('分化度低时：还没爬到线上就趋同叫塌缩（collapsed）', async () => {
  const W = makeWorld();
  const res = await evolve({
    root: W.dir, demand: W.demand, gens: 2, pop: 2,
    mutate: async () => 'export function f(n){ return n; }',
  });
  const lastRound = res.rounds[res.rounds.length - 1];
  assert.ok(lastRound.best < 1, '都卡在同一份错解上');
  assert.equal(lastRound.diverge, 0);
  assert.equal(lastRound.regime, 'collapsed', '全族在同一个坑里出不来');
  assert.equal(res.collapsed, true);
});

test('evolve：通道回 [object Object] 时不许当成源码', async () => {
  const W = makeWorld();
  const res = await evolve({
    root: W.dir, demand: W.demand, gens: 2, pop: 2,
    mutate: async () => '[object Object]',
  });
  assert.equal(res.last.best, 0.5, '取错字段不该变成 0 分');
});
