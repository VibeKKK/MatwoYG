import { test } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const JUDGE = path.join(ROOT, 'dispatch', 'mines', 'snapshot-recorder', 'judge.cjs');

function judge (dir) {
  const r = spawnSync(process.execPath, [JUDGE, dir], { cwd: ROOT, encoding: 'utf8', timeout: 180000 });
  return JSON.parse((r.stdout || '').trim().split('\n').pop());
}

test('空壳拿不到尺子', () => {
  const r = judge(path.join(ROOT, 'dispatch', 'mines', 'snapshot-recorder', 'stub'));
  assert.strictEqual(r.total, 15, `总用例应为 15，实得 ${r.total}`);
  assert.ok(r.passed < 15, `空壳不该全过，实得 ${r.passed}/15`);
});

test('我们从零写 15/15', () => {
  const r = judge(path.join(ROOT, 'exp', 'snapshot'));
  assert.deepStrictEqual(r.fail, [], `不该有失败项：${JSON.stringify(r.fail)}`);
  assert.strictEqual(r.passed, 15);
  assert.strictEqual(r.total, 15);
});

test('__proto__ 必须落成自有键且不污染原型', () => {
  const src = fs.readFileSync(path.join(ROOT, 'exp', 'snapshot', 'recorder.cjs'), 'utf8');
  assert.match(src, /Object\.defineProperty\(obj, key/, '必须用 defineProperty 落键');
  const mod = require(path.join(ROOT, 'exp', 'snapshot', 'recorder.cjs'));
  const f = mod.createHeaderFilters({});
  const out = mod.formatRequestKey({ origin: 'https://e.com', path: '/r', method: 'GET', headers: JSON.parse('{"__proto__":"a"}') }, f);
  assert.strictEqual(Object.getOwnPropertyDescriptor(out.headers, '__proto__').value, 'a');
  assert.strictEqual({}.a, undefined, '不许污染 Object.prototype');
});

test('同请求二次 record 是追加 responses 而不是覆盖', () => {
  const mod = require(path.join(ROOT, 'exp', 'snapshot', 'recorder.cjs'));
  const r = new mod.SnapshotRecorder();
  r.record({ origin: 'https://e.com', path: '/x', method: 'GET' }, { statusCode: 302, headers: {}, body: Buffer.from('a'), trailers: {} });
  r.record({ origin: 'https://e.com', path: '/x', method: 'GET' }, { statusCode: 200, headers: {}, body: Buffer.from('b'), trailers: {} });
  const snap = r.findSnapshot({ origin: 'https://e.com', path: '/x', method: 'GET' });
  assert.strictEqual(r.size(), 1);
  assert.deepStrictEqual(snap.responses.map((x) => x.statusCode), [302, 200]);
});
