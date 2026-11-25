import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const REPO = path.resolve(import.meta.dirname, '..');
const CLI = path.join(REPO, 'owta.mjs');
const NL = String.fromCharCode(10);

/** 造一个最小的世界：o/ledger/history.log + o/<文件>，够 harvest 认它是个世界。 */
function world(fileName, body, by = 'ag0') {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'owta-hroot-'));
  fs.mkdirSync(path.join(d, 'o', 'ledger'), { recursive: true });
  fs.mkdirSync(path.dirname(path.join(d, 'o', fileName)), { recursive: true });
  fs.writeFileSync(path.join(d, 'o', fileName), body, 'utf8');
  const row = { round: 1, by, action: 'write', path: fileName, bytes: Buffer.byteLength(body), mode: 'append' };
  fs.writeFileSync(path.join(d, 'o', 'ledger', 'history.log'), JSON.stringify(row) + NL, 'utf8');
  return d;
}

const run = (args, env = {}) => execFileSync(process.execPath, [CLI, 'harvest', ...args], { cwd: REPO, encoding: 'utf8', env: { ...process.env, ...env } });

test('位置参数指向一个真世界时，收的是那个世界（不是 cwd 的）', () => {
  const d = world('land/l1/only-here.md', 'A'.repeat(64));
  const out = run([d]);
  assert.equal(out.includes('only-here.md'), true);
  assert.equal(out.includes(path.join(d, 'out', 'MANIFEST.json')), true);
  const m = JSON.parse(fs.readFileSync(path.join(d, 'out', 'MANIFEST.json'), 'utf8'));
  assert.equal((m.entries || []).length, 1);
});

test('--root 与位置参数等价（同一个世界，同一份清单）', () => {
  const d = world('world/x.md', 'B'.repeat(48));
  const a = run([d]);
  const b = run(['--root', d]);
  assert.equal(a.includes('x.md'), true);
  assert.equal(b.includes('x.md'), true);
});

test('指向不存在的目录不崩：不当世界根，走默认世界', () => {
  const out = run([path.join(os.tmpdir(), 'nope-does-not-exist-xyz')]);
  assert.equal(/产物 · 第/.test(out) || /清单/.test(out), true);
});

test('源码守卫：收完之后必须说出收的是哪个世界（踩过：屏幕上打满产物，不知道是哪个世界的）', () => {
  const src = fs.readFileSync(path.join(REPO, 'owta.mjs'), 'utf8');
  assert.equal(src.includes('const W = rootArg || WORLD;'), true);
  assert.equal(/writeManifest\(W, manifest\)/.test(src), true);
});