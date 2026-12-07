import { test } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const JUDGE = path.join(ROOT, 'dispatch', 'mines', 'readable', 'judge.cjs');

function judge (dir) {
  const r = spawnSync(process.execPath, [JUDGE, dir], { cwd: ROOT, encoding: 'utf8', timeout: 120000 });
  const line = (r.stdout || '').trim().split('\n').pop();
  return JSON.parse(line);
}

test('空壳拿不到尺子', () => {
  const r = judge(path.join(ROOT, 'dispatch', 'mines', 'readable', 'stub'));
  assert.ok(r.total === 23, `总用例应为 23（18 上游 + 5 驱动），实得 ${r.total}`);
  assert.ok(r.passed < 12, `空壳不该全过，实得 ${r.passed}/23`);
});

test('我们从零写的实现 23/23（18 上游 + 5 驱动）', () => {
  const r = judge(path.join(ROOT, 'exp', 'readable'));
  assert.deepStrictEqual(r.fail, [], `不该有失败项：${JSON.stringify(r.fail)}`);
  assert.strictEqual(r.passed, 23);
  assert.strictEqual(r.total, 23);
});

test('实现是真子类：extends node:stream 的 Readable', () => {
  const src = fs.readFileSync(path.join(ROOT, 'exp', 'readable', 'readable.cjs'), 'utf8');
  assert.match(src, /require\('node:stream'\)/);
  assert.match(src, /class Readable extends NodeReadable/);
  assert.doesNotMatch(src, /setTimeout\(/, '不许用计时器伪造顺序');
});

test('原始字节单独留存：setEncoding 不影响 .bytes()', () => {
  const src = fs.readFileSync(path.join(ROOT, 'exp', 'readable', 'readable.cjs'), 'utf8');
  assert.match(src, /this\._raw\.push/, '必须在 push() 里落原始字节');
  assert.match(src, /Buffer\.concat\(this\._raw\)/, '必须能拿回原始字节');
});
