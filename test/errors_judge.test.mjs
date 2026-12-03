// 第五把外部尺子的回归闸：判官是 undici 作者自己写的 test/errors.js（49 条）。
// 钉三件：上游原文件必须 49/49、空壳必须拿不满、我们从零写的必须 49/49。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require_ = createRequire(import.meta.url);
const { judge } = require_(path.join(ROOT, 'dispatch/mines/errors/judge.cjs'));
const rel = (p) => path.join(ROOT, p);

test('上游原文件 49/49 —— 否则是判官坏了', () => {
  const r = judge(rel('dispatch/mines/errors/upstream/errors.cjs'));
  assert.equal(r.total, 49);
  assert.equal(r.passed, 49, '上游没过：' + JSON.stringify(r.fail));
  assert.equal(r.ok, true);
});

test('空壳拿不满 49 —— 这把尺子不能白拿', () => {
  const r = judge(rel('dispatch/mines/errors/stub/errors.cjs'));
  assert.ok(r.passed < 49, '空壳居然拿了 ' + r.passed + '/49');
  assert.equal(r.ok, false);
});

test('我们从零写的错误层次 49/49', () => {
  const r = judge(rel('exp/errors/errors.cjs'));
  assert.equal(r.passed, 49, '差：' + JSON.stringify(r.fail));
  assert.equal(r.ok, true);
});

test('RequestAbortedError 是 AbortError 的子类（name 仍是 AbortError）', () => {
  const m = require_(rel('exp/errors/errors.cjs'));
  const e = new m.RequestAbortedError();
  assert.equal(e.name, 'AbortError');
  assert.equal(e.code, 'UND_ERR_ABORTED');
  assert.ok(e instanceof m.AbortError);
  assert.ok(e instanceof m.UndiciError);
});
