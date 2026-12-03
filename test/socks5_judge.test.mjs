// 第十把外部尺子的回归闸：参考 10/10、空壳 < 10、我们 10/10、候选必须 CJS。
import test from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';

const ROOT = process.cwd();
const JUDGE = path.join(ROOT, 'dispatch/mines/socks5-utils/judge.cjs');
const OUR = path.join(ROOT, 'exp/socks5/socks5.js');

function run (args) {
  const r = spawnSync(process.execPath, [JUDGE, ...args], { cwd: ROOT, encoding: 'utf8' });
  const line = (r.stdout || '').trim().split('\n').pop() || '{}';
  let j = {};
  try { j = JSON.parse(line); } catch { j = {}; }
  return { status: r.status, j, raw: (r.stdout || '') + (r.stderr || '') };
}

test('socks5 判官：参考实现 10/10', () => {
  const r = run(['--ref']);
  assert.equal(r.j.passed, 10, r.raw);
  assert.equal(r.status, 0);
});

test('socks5 判官：空壳拿不到 10/10', () => {
  const r = run([path.join(ROOT, 'exp/socks5/stub.js')]);
  assert.ok(r.j.passed < 10, '空壳不该满分：' + r.raw);
  assert.notEqual(r.status, 0);
});

test('socks5 判官：我们的实现 10/10', () => {
  const r = run([OUR]);
  assert.equal(r.j.passed, 10, r.raw);
  assert.equal(r.j.fail.length, 0, JSON.stringify(r.j.fail));
});

test('socks5 实现必须是 CJS（上游是 CJS）', () => {
  const src = fs.readFileSync(OUR, 'utf8');
  assert.match(src, /module\.exports/);
  assert.doesNotMatch(src, /^\s*export\s+(default|const|function|class)/m);
});
