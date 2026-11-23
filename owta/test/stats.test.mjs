import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeWorld, ensureAgent, appendHistory } from '../lib/world.mjs';
import { computeStats, formatStats, rowsOf } from '../lib/stats.mjs';

// 读数只有一个要害：它必须能从账本一分不差地重算出来。
// 算不出来的指标要给 null，不能给 0 —— 「零次」和「没数据」是两件事。

function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owta-stats-'));
  makeWorld(dir);
  ensureAgent(dir, 'a1');
  ensureAgent(dir, 'a2');
  return dir;
}

test('空世界：total 0，正确率是 null 而不是 0', () => {
  const dir = fresh();
  const s = computeStats(dir);
  assert.equal(s.total, 0);
  assert.equal(s.answers.rate, null);
  assert.ok(/一次动作都没有/.test(formatStats(s)));
});

test('动作分布从账本重算，不靠缓存', () => {
  const dir = fresh();
  appendHistory(dir, 'a1', { action: 'write', path: 'world/x.md' });
  appendHistory(dir, 'a1', { action: 'claim', path: 'l1' });
  appendHistory(dir, 'a2', { action: 'answer', said: '1', right: true });
  appendHistory(dir, 'a2', { action: 'answer', said: '2', right: false });
  const s = computeStats(dir);
  assert.equal(s.total, 4);
  assert.equal(s.dist.write, 1);
  assert.equal(s.dist.answer, 2);
  assert.equal(s.answers.right, 1);
  assert.equal(s.answers.wrong, 1);
  assert.equal(s.answers.rate, 0.5);
});

test('谁读了谁：付过钱的把 credits 与收款人记在该行', () => {
  const dir = fresh();
  appendHistory(dir, 'a1', { action: 'read', path: 'world/x.md', paid: 0, settled: true });
  appendHistory(dir, 'a2', { action: 'read', path: 'world/x.md', paid: 1, creditTo: 'a1', settled: true });
  const s = computeStats(dir);
  assert.equal(s.reads.total, 2);
  assert.equal(s.reads.paid, 1);
  assert.equal(s.reads.credits, 1);
  assert.equal(s.reads.rows[1].creditTo, 'a1');
  assert.equal(new Set(s.reads.rows.map((r) => r.by)).size, 2);
});

test('自述覆盖率按「填了的行 / 所有行」算', () => {
  const dir = fresh();
  appendHistory(dir, 'a1', { action: 'write', why: '因为要占位' });
  appendHistory(dir, 'a1', { action: 'claim', why: '   ' });
  const s = computeStats(dir);
  assert.equal(s.why.filled, 1);
  assert.equal(s.why.rate, 0.5);
});

test('人读输出四要素：人数轮数、分布、答题、钱', () => {
  const dir = fresh();
  appendHistory(dir, 'a1', { action: 'answer', right: true, round: 2 });
  const txt = formatStats(computeStats(dir));
  assert.ok(/2 个人（有动作的 1 个）/.test(txt));
  assert.ok(/次动作/.test(txt));
  assert.ok(/答题 1 次/.test(txt));
  assert.ok(/读 0 次/.test(txt));
});

test('坏路径不崩，读成空而不是抛错', () => {
  const s = computeStats('D:/tmp-flaky/绝对不存在的世界-xyz');
  assert.equal(s.total, 0);
  assert.deepEqual(rowsOf('D:/tmp-flaky/绝对不存在的世界-xyz'), []);
});

