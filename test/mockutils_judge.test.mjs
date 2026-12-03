import { test } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');
const JUDGE = path.join(ROOT, 'dispatch', 'mines', 'mock-utils', 'judge.cjs');

function judge (dir) {
  const r = spawnSync(process.execPath, [JUDGE, dir], { cwd: ROOT, encoding: 'utf8', timeout: 180000 });
  return JSON.parse((r.stdout || '').trim().split('\n').pop());
}

test('空壳拿不到尺子', () => {
  const r = judge(path.join(ROOT, 'dispatch', 'mines', 'mock-utils', 'stub'));
  assert.strictEqual(r.total, 37, `总用例应为 37，实得 ${r.total}`);
  assert.ok(r.passed < 37, `空壳不该全过，实得 ${r.passed}/37`);
});

test('我们从零写 37/37', () => {
  const r = judge(path.join(ROOT, 'exp', 'mockutils'));
  assert.deepStrictEqual(r.fail, [], `不该有失败项：${JSON.stringify(r.fail)}`);
  assert.strictEqual(r.passed, 37);
});

test('DataView 只取自己覆盖的那段字节', () => {
  const mod = require(path.join(ROOT, 'exp', 'mockutils', 'mock-utils.cjs'));
  const buf = new TextEncoder().encode('xx{"a":1}yy').buffer;
  const out = mod.getResponseData(new DataView(buf, 2, 7));
  assert.strictEqual(Buffer.from(out).toString('utf8'), '{"a":1}');
});

test('引号里的 [] 和逗号不许被展开', () => {
  const mod = require(path.join(ROOT, 'exp', 'mockutils', 'mock-utils.cjs'));
  assert.strictEqual(mod.normalizeSearchParams('a=1,2,3').toString(), 'a=1&a=2&a=3');
  assert.strictEqual(mod.normalizeSearchParams('a[]=1&a[]=2').toString(), 'a=1&a=2');
  assert.strictEqual(mod.normalizeSearchParams('a="1,2,3"').toString(), `a=${encodeURIComponent('"1,2,3"')}`);
});

test('报错按 path → method → body → headers 逐级细分', () => {
  const mod = require(path.join(ROOT, 'exp', 'mockutils', 'mock-utils.cjs'));
  const pool = [{ path: 'p', method: 'GET', body: 'b', headers: { k: 'v' }, consumed: false }];
  assert.throws(() => mod.getMockDispatch(pool, { path: 'q', method: 'GET' }), /not matched for path 'q'/);
  assert.throws(() => mod.getMockDispatch(pool, { path: 'p', method: 'POST' }), /not matched for method 'POST' on path 'p'/);
  assert.throws(() => mod.getMockDispatch(pool, { path: 'p', method: 'GET', body: 'x' }), /not matched for body 'x' on path 'p'/);
  assert.throws(() => mod.getMockDispatch(pool, { path: 'p', method: 'GET', body: 'b', headers: { k: 'x' } }), /not matched for headers '\{"k":"x"\}' on path 'p'/);
});
