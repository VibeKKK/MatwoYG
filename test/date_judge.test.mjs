// 第二把外部尺子的回归闸：判官是 undici 自带的 test/utils/date.js（作者不是我们）。
// 钉三件：参考实现必须满分、空壳必须拿不到分、我们自己从零写的实现必须满分。
// 少任何一条，「6/6」就可能是判官坏了而不是实现对了。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const JUDGE = path.join(ROOT, 'dispatch', 'mines', 'parse-http-date', 'judge.mjs');

function score(artifact) {
  const r = spawnSync(process.execPath, [JUDGE, path.join(ROOT, artifact)], { cwd: ROOT, encoding: 'utf8', timeout: 180000 });
  const line = String(r.stdout || '').trim().split('\n').filter(Boolean).pop() || '{}';
  const j = JSON.parse(line);
  return { passed: j.passed, total: j.total, fail: j.fail || [] };
}

test('参考实现（undici 原版）满分 —— 否则是判官坏了', () => {
  const s = score('dispatch/mines/parse-http-date/__ref.js');
  assert.equal(s.total, 6);
  assert.equal(s.passed, 6, '参考实现没过：' + JSON.stringify(s.fail));
});

test('空壳拿不到分 —— 这把尺子不能白拿', () => {
  const s = score('exp/date/stub.mjs');
  assert.ok(s.passed < 6, '空壳居然拿了 ' + s.passed + '/6');
});

test('我们从零写的实现满分', () => {
  const s = score('exp/date/date.mjs');
  assert.equal(s.passed, 6, '差：' + JSON.stringify(s.fail));
});

test('模块文件是 CommonJS（判官按 undici 的打包方式拷进沙箱）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'exp', 'date', 'date.mjs'), 'utf8');
  assert.match(src, /module\.exports\s*=\s*\{\s*parseHttpDate\s*\}/);
  assert.doesNotMatch(src, /^\s*export\s/m, '不许用 ESM 导出，沙箱里是 commonjs');
});
