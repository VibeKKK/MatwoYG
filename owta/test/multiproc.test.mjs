import { test } from 'node:test';
import assert from 'node:assert/strict';
import { poolMap, sliceFor, startPool, MULTIPROC_CONTRACT } from '../lib/multiproc.mjs';

test('poolMap 按顺序返回，且真并发（不是分波）', async () => {
  let live = 0; let peak = 0;
  const items = [5, 1, 3, 1, 4];
  const out = await poolMap(items, 3, async (ms) => {
    live += 1; peak = Math.max(peak, live);
    await new Promise((r) => setTimeout(r, ms));
    live -= 1;
    return ms;
  });
  assert.deepEqual(out, items, '返回顺序必须与输入一致 —— 落地顺序不能依赖谁先答完');
  assert.ok(peak <= 3, '并发不得超过上限，实际 ' + peak);
  assert.ok(peak >= 2, '一个 5ms 的慢任务不该挡住 1ms 的先回来，实际峰值 ' + peak);
});

test('poolMap 里抛错不连坐：只有那一个位置是错误对象', async () => {
  const out = await poolMap([1, 2, 3], 2, async (n) => {
    if (n === 2) throw new Error('boom');
    return n;
  });
  assert.equal(out[0], 1);
  assert.equal(out[2], 3);
  assert.match(String(out[1].__poolError), /boom/);
});

test('sliceFor 均分：10 份分给 3 片是 4/3/3，且 offset 连续', () => {
  const src = Array.from({ length: 10 }, (_, i) => i);
  const s = sliceFor(src, 3);
  assert.deepEqual(s.map((x) => x.items.length), [4, 3, 3]);
  assert.deepEqual(s.map((x) => x.offset), [0, 4, 7]);
  const flat = s.flatMap((x) => x.items);
  assert.deepEqual(flat, src, '切片拼回来必须与原件一致');
});

test('sliceFor 边界：片比活多时不出空片以外的错，活比片少时返回的片数不超过活数', () => {
  const few = sliceFor([1, 2], 5);
  assert.equal(few.filter((x) => x.items.length).length, 2);
  const none = sliceFor([], 3);
  assert.ok(none.every((x) => x.items.length === 0));
});

test('procs=0 的池子不假装能用：给出明确错误而不是空结果', async () => {
  const p = startPool({ procs: 0 });
  try {
    const rs = await p.runBatch({ root: '/tmp', items: [{ id: 'a', lane: 'deepseek', opts: {} }], conc: 1 });
    assert.equal(rs.length, 1);
    assert.equal(rs[0].ok, false);
    assert.match(String(rs[0].err), /池子不可用/);
    assert.equal(p.contract, MULTIPROC_CONTRACT);
  } finally { await p.close(); }
});

test('真起两个 worker：四个活全部回来，顺序与输入一致，进程编号不重复', async () => {
  // 通道关掉，只验「分发→回包→拼回顺序」这条链路，不烧真调用。
  process.env.DEEPSEEK_DISABLE = '1';
  const p = startPool({ procs: 2 });
  try {
    const items = ['a', 'b', 'c', 'd'].map((id) => ({ id, lane: 'deepseek', opts: { maxTurns: 1 } }));
    const rs = await p.runBatch({ root: process.cwd(), items, conc: 1 });
    assert.equal(rs.length, 4);
    assert.deepEqual(rs.map((r) => r.id), ['a', 'b', 'c', 'd'], '回包顺序必须与 items 一致');
    assert.equal(p.pids().length, 2, '两个 worker 都该还活着');
    for (const r of rs) assert.equal(typeof r.ok, 'boolean');
  } finally { await p.close(); }
});