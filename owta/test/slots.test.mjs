import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { acquire, release, slotStatus, nextRound, TOTAL_SLOTS, DEFAULT_CAPACITY } from '../lib/slots.mjs';
import { LANE_DEFS } from '../../lib/lanes.mjs';

function tmpRoot() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'owta-s-'));
  fs.mkdirSync(path.join(d, '.swarm'), { recursive: true });
  return d;
}

// 2026-11-20：这里原来写死 23。有人往 LANE_DEFS 加了 qoder（23 → 26）之后三条测试一起假红。
// 尺度只能定义一次 —— 测试要算出来，不是抄一个数。
test('总槽位是 LANE_DEFS 各通道 parallel 之和（算出来，不写死）', () => {
  const expect = Object.values(LANE_DEFS).reduce((s, d) => s + (Number(d.parallel) || 0), 0);
  assert.equal(TOTAL_SLOTS, expect, '槽位只能从通道表算 —— 写死数字会在有人加通道时假红');
  assert.deepEqual(Object.keys(DEFAULT_CAPACITY).sort(), Object.keys(LANE_DEFS).sort());
});

test('填满一条通道后，下一个人这一轮就没得动', () => {
  const d = tmpRoot();
  for (let i = 0; i < 4; i += 1) {
    const got = acquire(d, 'o' + i, 'ollama');
    assert.equal(got.queued, false);
  }
  const fifth = acquire(d, 'o4', 'ollama');
  assert.equal(fifth.queued, true);
  assert.equal(fifth.exit, 4);
  assert.equal(slotStatus(d).lanes.ollama.used, 4);
});

test('同一个体同一轮复用同一张票，不会越动越占坑', () => {
  const d = tmpRoot();
  const a = acquire(d, 'x', 'trae');
  const b = acquire(d, 'x', 'trae');
  assert.equal(a.ticket.id, b.ticket.id);
  assert.equal(slotStatus(d).lanes.trae.used, 1);
});

test('推进一轮就把所有票清空 —— 世界不记住上一轮谁赢', () => {
  const d = tmpRoot();
  for (let i = 0; i < 4; i += 1) acquire(d, 'o' + i, 'ollama');
  assert.equal(acquire(d, 'o4', 'ollama').queued, true);
  const r = nextRound(d);
  assert.equal(r.round, 1);
  assert.equal(acquire(d, 'o4', 'ollama').queued, false);
});

test('饿死会被记账，且能算出饥饿率', () => {
  const d = tmpRoot();
  acquire(d, 'a', 'trae');
  acquire(d, 'b', 'trae');
  acquire(d, 'c', 'trae');
  const s = slotStatus(d);
  assert.equal(s.acquired, 1);
  assert.equal(s.starved, 2);
  assert.equal(s.starvationRate, 0.667);
});

test('不存在的通道不会凭空给票', () => {
  const d = tmpRoot();
  const got = acquire(d, 'a', 'gpt9');
  assert.equal(got.ticket, null);
  assert.equal(got.exit, 2);
});
