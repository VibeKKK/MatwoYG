// 第十把外部尺子的回归闸：参考 23/23、空壳 < 23、我们 23/23、候选必须 CJS。
// 10 条形状（上游 test） + 13 条共同驱动 = 23；我们的实现另加 1 条 ours-only（非字符串地址不许抛），共 24。
// 那条不能算共同契约：上游 stripIPv6Brackets(null) 自己也会抛，用它判死上游就是「拿我的尺子量别人」。
import test from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';

const ROOT = process.cwd();
const JUDGE = path.join(ROOT, 'dispatch/mines/socks5-utils/judge.cjs');
const OUR = path.join(ROOT, 'exp/socks5/socks5.js');

function run (args) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  if (env.NODE_OPTIONS) env.NODE_OPTIONS = env.NODE_OPTIONS.split(' ').filter((x) => !x.startsWith('--test')).join(' ');
  const r = spawnSync(process.execPath, [JUDGE, ...args], { cwd: ROOT, encoding: 'utf8', env });
  const line = (r.stdout || '').trim().split('\n').pop() || '{}';
  let j = {};
  try { j = JSON.parse(line); } catch { j = {}; }
  return { status: r.status, j, raw: (r.stdout || '') + (r.stderr || '') };
}

test('socks5 判官：参考实现 23/23（ours-only 断言不计入上游）', () => {
  const r = run(['--ref']);
  assert.equal(r.j.passed, 23, r.raw);
  assert.equal(r.status, 0);
});

test('socks5 判官：空壳拿不到 23/23', () => {
  const r = run([path.join(ROOT, 'exp/socks5/stub.js')]);
  assert.ok(r.j.passed < 10, '空壳不该满分：' + r.raw);
  assert.notEqual(r.status, 0);
});

test('socks5 判官：我们的实现 24/24（含 ours-only）', () => {
  const r = run([OUR]);
  assert.equal(r.j.passed, 24, r.raw);
  assert.equal(r.j.fail.length, 0, JSON.stringify(r.j.fail));
});

test('socks5 实现必须是 CJS（上游是 CJS）', () => {
  const src = fs.readFileSync(OUR, 'utf8');
  assert.match(src, /module\.exports/);
  assert.doesNotMatch(src, /^\s*export\s+(default|const|function|class)/m);
});
