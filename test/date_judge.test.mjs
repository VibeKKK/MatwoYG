// 第二把外部尺子的回归闸：判官是 undici 自带的 test/utils/date.js（作者不是我们）。
// 钉四件：参考实现满分、空壳拿不到分、我们从零写的实现满分、实现本体是 CJS（沙箱按 commonjs 装）。
// 少任何一条，「6/6」就可能只是判官坏了而不是实现对了。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const JUDGE = path.join(ROOT, 'dispatch', 'mines', 'parse-http-date', 'judge.mjs');

function score(artifact) {
  const r = spawnSync(process.execPath, [JUDGE, path.join(ROOT, artifact)], {
    cwd: ROOT, encoding: 'utf8', timeout: 180000,
  });
  // 判官可能打多行（驱动汇总等），只认「带 total 的 JSON 行」，取最后一条。
  const lines = String(r.stdout || '').trim().split('\n').filter((l) => l.trim().startsWith('{'));
  let j = {};
  for (const l of lines) {
    try { const p = JSON.parse(l); if (p && p.total !== undefined) j = p; } catch { /* 跳过非 JSON 行 */ }
  }
  return { passed: j.passed, total: j.total, fail: j.fail || [] };
}

test('参考实现（undici 原版）满分 —— 否则是判官坏了', () => {
  const s = score('dispatch/mines/parse-http-date/__ref.js');
  assert.equal(s.total, 16); // 6 条形状 + 10 条驱动（2026-12-07 起默认开）
  assert.equal(s.passed, 16, '参考实现没过：' + JSON.stringify(s.fail));
});

test('空壳拿不到分 —— 这把尺子不能白拿', () => {
  const s = score('exp/date/stub.mjs');
  assert.ok(s.passed < 6, '空壳居然拿了 ' + s.passed + '/6');
});

test('我们从零写的实现满分', () => {
  const s = score('exp/date/date.cjs');
  assert.equal(s.passed, 16, '差：' + JSON.stringify(s.fail));
});

test('实现本体是 CommonJS（判官按 undici 的打包方式拷进沙箱）', () => {
  // date.mjs 是 ESM 门面（import './date.cjs'）——沙箱里是单文件拷贝，相对 import 会断，
  // 所以断言必须指向本体 date.cjs，而且本体不许出现 ESM 导出。
  const src = fs.readFileSync(path.join(ROOT, 'exp', 'date', 'date.cjs'), 'utf8');
  assert.match(src, /module\.exports\s*=\s*\{\s*parseHttpDate\s*\}/);
  assert.doesNotMatch(src, /^\s*export\s/m, '本体不许用 ESM 导出，沙箱里是 commonjs');
});
