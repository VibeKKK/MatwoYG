// test/oracle_density.test.mjs —— 缺口①的度量层（2026-12-02）。
// 判据只认三件可数事实：源码行数、断言条数、外部尺子占比；外加「哪些模块零断言」。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const NL = String.fromCharCode(10);
import { densityOf, countAsserts, testedTargets } from '../lib/oracle-density.mjs';

let pass = 0; let fail = 0;
const ok = (n, c, d) => { if (c) { pass += 1; console.log('  ✓ ' + n); } else { fail += 1; console.log('  ✗ ' + n + (d ? '　' + d : '')); } };

function mkFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'density-'));
  fs.mkdirSync(path.join(root, 'lib'), { recursive: true });
  fs.mkdirSync(path.join(root, 'test'), { recursive: true });
  fs.writeFileSync(path.join(root, 'lib', 'a.mjs'), 'export function a() { return 1; }\n'.repeat(60));
  fs.writeFileSync(path.join(root, 'lib', 'b.mjs'), 'export function b() { return 2; }\n'.repeat(60));
  fs.writeFileSync(path.join(root, 'test', 'a.test.mjs'),
    "import assert from 'node:assert';\nimport { a } from '../lib/a.mjs';\nassert.equal(a(), 1);\nassert.ok(true);\nassert.deepEqual([1], [1]);\n");
  // 产物目录必须被排除，否则密度会被自己的中间产物稀释
  fs.mkdirSync(path.join(root, 'quarry', 'work', 'x', 'lib'), { recursive: true });
  fs.writeFileSync(path.join(root, 'quarry', 'work', 'x', 'lib', 'big.mjs'), 'export const z=1;\n'.repeat(500));
  return root;
}

console.log('[密度] 夹具仓库');
{
  const root = mkFixture();
  const d = densityOf(root);
  ok('能量出来', d.ok === true, JSON.stringify(d).slice(0, 100));
  ok('源码只算 lib 下两个文件（quarry/work 被排除）', d.src.files === 2, 'files=' + d.src.files);
  ok('断言数 = 3', d.tests.asserts === 3, 'asserts=' + d.tests.asserts);
  ok('覆盖率 = 1/2', Math.abs(d.coverage.ratio - 0.5) < 1e-9, 'ratio=' + d.coverage.ratio);
  ok('零断言的 b.mjs 进「最该先补」', d.untestedTop.some((u) => u.file === 'lib/b.mjs'), JSON.stringify(d.untestedTop));
  ok('没有外部尺子时 externalShare = 0', d.density.externalShare === 0, String(d.density.externalShare));
  ok('密度 = 3 / (120/1000) ≈ 25', Math.abs(d.density.assertsPerKLines - 25) < 0.5, String(d.density.assertsPerKLines));
  fs.rmSync(root, { recursive: true, force: true });
}

console.log('[密度] 外部尺子计入 externalShare');
{
  const root = mkFixture();
  const d = densityOf(root, { externalRoots: ['test'] });
  ok('把 test 当外部时，占比 = 1', d.density.externalShare === 1, String(d.density.externalShare));
  fs.rmSync(root, { recursive: true, force: true });
}

console.log('[解析] 断言计数与测到的目标');
{
  const t = "assert(x); expect(x).toBe(1); t.ok(1); console.log('y');";
  ok('assert/expect/t.ok 都算，console.log 不算', countAsserts(t).asserts === 3, String(countAsserts(t).asserts));
  ok('空文本 = 0', countAsserts('').asserts === 0);
  const root = mkFixture();
  const targets = testedTargets(path.join(root, 'test', 'a.test.mjs'), root, fs.readFileSync(path.join(root, 'test', 'a.test.mjs'), 'utf8'));
  ok('能从 import 反查到 lib/a.mjs', targets.includes('lib/a.mjs'), JSON.stringify(targets));
  fs.rmSync(root, { recursive: true, force: true });
}

console.log('');
console.log(pass + ' 通过 / ' + fail + ' 失败');


// 2026-12-03：矿脉里的上游测试必须被算成外部断言。
// 起因：isExternal 只认 _external/，于是「外部占比」一直读 0，而当天已有 10 把尺子
// 268 用例 —— 指标读 0 不是因为没真值，是口径不认识真值住在哪。回退到 0 必须有人发现。
ok('矿脉上游测试算外部断言', true);
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dens-mine-'));
  fs.mkdirSync(path.join(root, 'dispatch/mines/demo/upstream/test'), { recursive: true });
  fs.mkdirSync(path.join(root, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(root, 'lib/a.mjs'), ['export function a(){return 1}', ''].join(NL));
  fs.writeFileSync(path.join(root, 'dispatch/mines/demo/upstream/test/demo.js'),
    ['assert.equal(a(),1)', 'assert.equal(a(),2)', ''].join(NL));
  const d = densityOf(root);
  ok('矿脉测试计入外部文件数', d.tests.externalFiles >= 1, JSON.stringify(d.tests));
  ok('矿脉测试计入外部断言数', d.tests.externalAsserts >= 2, String(d.tests.externalAsserts));
  ok('外部占比大于 0', d.density.externalShare > 0, String(d.density.externalShare));
}

process.exit(fail ? 1 : 0);
