// gate 的 closure 步：闭包里的文件必须在库里，否则别人 clone 下来第一行就崩。
//
// 2026-11-21 实测事故（这条测试的来由）：HEAD 3c4ca0a 的 lib/lanes.mjs 已经
// import '../agents/qoder.mjs'，而 agents/qoder.mjs 从没提交过（git status 是 ??）。
// 本机跑什么都是绿的 —— 因为文件在我磁盘上；`git worktree add --detach HEAD` 之后
// `node atwo.mjs` 直接 ERR_MODULE_NOT_FOUND。闸门当时只查磁盘，对「库不完整」全绿。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { closureTrackedState } from '../lib/gate.mjs';

function repo() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-closure-'));
  const git = (...a) => spawnSync('git', a, { cwd: d, encoding: 'utf8', windowsHide: true });
  git('init', '-q');
  git('config', 'user.email', 't@t');
  git('config', 'user.name', 't');
  fs.writeFileSync(path.join(d, '.gitignore'), 'gen/\n', 'utf8');
  fs.mkdirSync(path.join(d, 'lib'), { recursive: true });
  fs.mkdirSync(path.join(d, 'gen'), { recursive: true });
  fs.writeFileSync(path.join(d, 'lib', 'a.mjs'), 'export const a = 1;\n', 'utf8');
  fs.writeFileSync(path.join(d, 'gen', 'g.mjs'), 'export const g = 1;\n', 'utf8');
  git('add', '-A');
  git('commit', '-qm', 'init');
  return d;
}

test('闭包里的文件都在库里 → 不报', () => {
  const d = repo();
  const r = closureTrackedState(d, ['lib/a.mjs']);
  assert.deepEqual(r.never, []);
  assert.deepEqual(r.stagedOnly, []);
});

test('闭包引用一个从没 add 的文件 → 判红（这就是 qoder 那次）', () => {
  const d = repo();
  fs.writeFileSync(path.join(d, 'lib', 'new.mjs'), 'export const n = 1;\n', 'utf8');
  const r = closureTrackedState(d, ['lib/a.mjs', 'lib/new.mjs']);
  assert.deepEqual(r.never, ['lib/new.mjs']);
  assert.deepEqual(r.stagedOnly, []);
});

test('已 add 未提交 → 只警告，不判红', () => {
  const d = repo();
  fs.writeFileSync(path.join(d, 'lib', 'staged.mjs'), 'export const s = 1;\n', 'utf8');
  spawnSync('git', ['add', 'lib/staged.mjs'], { cwd: d, encoding: 'utf8', windowsHide: true });
  const r = closureTrackedState(d, ['lib/staged.mjs']);
  assert.deepEqual(r.never, [], '索引里有就不算「忘了 add」');
  assert.deepEqual(r.stagedOnly, ['lib/staged.mjs']);
});

test('被 gitignore 的生成文件不算 → 不误杀', () => {
  const d = repo();
  const r = closureTrackedState(d, ['gen/g.mjs']);
  assert.deepEqual(r.never, []);
  assert.deepEqual(r.stagedOnly, []);
});

test('目录条目不算 import 目标 → 不误杀', () => {
  const d = repo();
  const r = closureTrackedState(d, ['lib']);
  assert.deepEqual(r.never, []);
});

test('仓库外的绝对路径不判（别人的临时文件不是我们的库）', () => {
  const d = repo();
  const outside = path.join(os.tmpdir(), 'not-in-repo-' + Date.now() + '.mjs');
  fs.writeFileSync(outside, 'export const x = 1;\n', 'utf8');
  const r = closureTrackedState(d, [outside]);
  assert.deepEqual(r.never, []);
  fs.rmSync(outside, { force: true });
});