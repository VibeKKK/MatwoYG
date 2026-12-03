// 第四把外部尺子的回归闸：判官是 undici 作者自己写的 test/decorator-handler.js（30 条）。
// 钉三件：上游原文件必须 30/30、空壳必须 0、我们从零写的必须 30/30。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require_ = createRequire(import.meta.url);
const { judge } = require_(path.join(ROOT, 'dispatch/mines/decorator-handler/judge.cjs'));
const rel = (p) => path.join(ROOT, p);

test('上游原文件 30/30 —— 否则是判官坏了', () => {
  const r = judge(rel('_external/undici/lib/handler/decorator-handler.js'));
  assert.equal(r.total, 30);
  assert.equal(r.passed, 30, '上游没过：' + JSON.stringify(r.fail));
  assert.equal(r.ok, true);
});

test('空壳 0/30 —— 这把尺子不能白拿', () => {
  const r = judge(rel('dispatch/mines/decorator-handler/stub/index.js'));
  assert.equal(r.passed, 0);
  assert.equal(r.ok, false);
});

test('我们从零写的 DecoratorHandler 30/30', () => {
  const r = judge(rel('exp/decorator/handler.js'));
  assert.equal(r.passed, 30, '差：' + JSON.stringify(r.fail));
  assert.equal(r.ok, true);
});
