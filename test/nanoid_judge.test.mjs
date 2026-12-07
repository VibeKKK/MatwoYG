// 第三把外部尺子的回归闸：判官是 nanoid 作者自己写的 test/index.test.js（34 条）
// 与 test/non-secure.test.js（9 条），共 43 条，我们一行没改。
// 钉三件：上游自己必须 54/54（否则判官坏了）、空壳必须拿不满、我们从零写的必须 54/54。
// 54 = 上游 43 条 + 深度驱动 11 条（驱动 2026-12-07 默认开，此前判官根本没调用它）。
const TOTAL = 54;
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { judge } from '../dispatch/mines/nanoid-core/judge.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rel = (p) => path.join(ROOT, p);

test('上游自己 54/54 —— 否则是判官坏了', () => {
  const r = judge(rel('_external/nanoid'));
  assert.equal(r.total, TOTAL);
  assert.equal(r.passed, TOTAL, '上游没过：' + JSON.stringify(r.fail));
  assert.equal(r.ok, true);
});

test('空壳拿不满 54 —— 这把尺子不能白拿', () => {
  const r = judge(rel('dispatch/mines/nanoid-core/stub'));
  assert.ok(r.passed < TOTAL / 2, '空壳居然拿了 ' + r.passed + '/' + TOTAL);
  assert.equal(r.ok, false);
});

test('我们从零写的 nanoid 54/54', () => {
  const r = judge(rel('exp/nanoid'));
  assert.equal(r.passed, TOTAL, '差：' + JSON.stringify(r.fail));
  assert.equal(r.ok, true);
});

test('缺文件时如实报缺，不猜、不补桩', () => {
  const r = judge(path.join(ROOT, 'test')); // test/ 里没有 index.js
  assert.equal(r.ok, false);
  assert.equal(r.passed, 0);
  assert.ok(Array.isArray(r.missing) && r.missing.length > 0, '应列出缺哪些文件');
});
