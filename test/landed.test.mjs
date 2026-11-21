// 落地率判据：补丁到底进没进代码库。
//
// 这条判据的价值在于它**不问任何人的意见**：git apply -R 能成功 = 改动真的在工作树里。
// 2026-11-21 实测本仓库 45 份补丁只有 8 份落地（17.8%）—— 这是这个系统唯一一个不靠自评的质量分。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { landability, formatLanded } from '../lib/landed.mjs';

function sh(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function tmpRepo() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-landed-'));
  sh(d, 'init', '-q');
  sh(d, 'config', 'user.email', 't@t');
  sh(d, 'config', 'user.name', 't');
  sh(d, 'config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(d, 'a.txt'), 'one' + String.fromCharCode(10));
  sh(d, 'add', '-A');
  sh(d, 'commit', '-qm', 'init');
  fs.mkdirSync(path.join(d, 'p'));
  return d;
}

test('目录不存在 → ok:false 且说清路径', () => {
  const d = tmpRepo();
  const r = landability(d, 'no-such-dir');
  assert.equal(r.ok, false);
  assert.match(r.reason, /没有补丁目录/);
});

test('空目录 → 总数 0、rate null（不冒充 0%）', () => {
  const d = tmpRepo();
  const r = landability(d, 'p');
  assert.equal(r.ok, true);
  assert.equal(r.total, 0);
  assert.equal(r.rate, null);
});

test('已应用的改动 → landed', () => {
  const d = tmpRepo();
  fs.writeFileSync(path.join(d, 'a.txt'), 'one' + String.fromCharCode(10) + 'two' + String.fromCharCode(10));
  const diff = sh(d, 'diff');
  fs.writeFileSync(path.join(d, 'p', 'x.patch'), diff);
  const r = landability(d, 'p');
  assert.equal(r.rows[0].state, 'landed', 'diff 还在工作树里 → 反应用得上');
  assert.equal(r.landed, 1);
});

test('能应用但没应用 → pending', () => {
  const d = tmpRepo();
  fs.writeFileSync(path.join(d, 'a.txt'), 'one' + String.fromCharCode(10) + 'two' + String.fromCharCode(10));
  const diff = sh(d, 'diff');
  fs.writeFileSync(path.join(d, 'p', 'x.patch'), diff);
  sh(d, 'checkout', '--', 'a.txt');
  const r = landability(d, 'p');
  assert.equal(r.rows[0].state, 'pending');
  assert.equal(r.pending, 1);
});

test('对不上（上下文变了）→ stale，不算落地也不算躺着', () => {
  const d = tmpRepo();
  fs.writeFileSync(path.join(d, 'a.txt'), 'zzz' + String.fromCharCode(10));
  const diff = sh(d, 'diff');
  fs.writeFileSync(path.join(d, 'p', 'x.patch'), diff);
  sh(d, 'checkout', '--', 'a.txt');
  fs.writeFileSync(path.join(d, 'a.txt'), 'something else entirely' + String.fromCharCode(10));
  const r = landability(d, 'p');
  assert.equal(r.rows[0].state, 'stale');
  assert.equal(r.stale, 1);
});

test('混合三态各算各的', () => {
  const d = tmpRepo();
  fs.writeFileSync(path.join(d, 'a.txt'), 'one' + String.fromCharCode(10) + 'x' + String.fromCharCode(10));
  const applied = sh(d, 'diff');
  fs.writeFileSync(path.join(d, 'p', '1.patch'), applied);
  fs.writeFileSync(path.join(d, 'b.txt'), 'nb' + String.fromCharCode(10));
  sh(d, 'add', '-N', 'b.txt');
  const pend = sh(d, 'diff', 'b.txt');
  fs.writeFileSync(path.join(d, 'p', '2.patch'), pend);
  fs.unlinkSync(path.join(d, 'b.txt'));
  sh(d, 'reset', '-q');
  fs.writeFileSync(path.join(d, 'p', '3.patch'), 'garbage' + String.fromCharCode(10));
  const r = landability(d, 'p');
  assert.equal(r.total, 3);
  assert.equal(r.landed, 1);
  assert.equal(r.stale, 1);
});

test('合格品没被用上时直说「对世界零影响」', () => {
  const txt = formatLanded({ ok: true, total: 10, landed: 1, pending: 8, rejected: 1, stale: 0, rate: 0.1, qualityRate: 0.111, rows: [] });
  assert.match(txt, /对世界零影响/);
  assert.match(txt, /合格品落地率 11\.1%/);
});

test('探针被剔出分母（2026-11-21 第三次修正：探针名在内容里不在文件名里）', () => {
  // 实测：45 份里 27 份是 test/patch.test.mjs 造的坏补丁，5 份真被拒。
  // 不剔出去的话读数会变成「废品率 82%」，量的其实是测试跑得多不多。
  const r = { ok: true, total: 45, landed: 8, pending: 3, rejected: 5, probe: 27, stale: 2, rate: 8 / 45, qualityRate: 8 / 11, rows: [] };
  const txt = formatLanded(r);
  assert.match(txt, /真实产物 18 份/);
  assert.match(txt, /合格品落地率 72\.7%/);
  assert.match(txt, /测试探针 27/);
  assert.equal(/对世界零影响/.test(txt), false, '合格品落地率 72.7% 不该报「零影响」警告');
});

test('真被拒 ≥5 时才提漏斗，且分母用真实产物数', () => {
  const r = { ok: true, total: 20, landed: 5, pending: 5, rejected: 8, probe: 2, stale: 0, rate: 0.25, qualityRate: 0.5, rows: [] };
  const txt = formatLanded(r);
  assert.match(txt, /每 1 份能用的，前面要先跑 1\.8 次/);
});

test('全部都落地时不该有警告', () => {
  const txt = formatLanded({ ok: true, total: 4, landed: 4, pending: 0, rejected: 0, stale: 0, rate: 1, qualityRate: 1, rows: [] });
  assert.match(txt, /已进代码 4/);
  assert.equal(/零影响/.test(txt), false);
});