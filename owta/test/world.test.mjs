import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { makeWorld, act, resolveInWorld, WorldError, readVital, readHistory, readSwarm, GENES, jitterGenes } from '../lib/world.mjs';

function tmpWorld() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'owta-w-'));
  makeWorld(d);
  return d;
}

test('世界第一次被碰就自建，不需要 init', () => {
  const d = tmpWorld();
  assert.ok(fs.existsSync(path.join(d, 'o', 'world')));
  assert.ok(fs.existsSync(path.join(d, 'o', 'ledger', 'history.log')));
  assert.ok(fs.existsSync(path.join(d, '.swarm', 'swarm.log')));
});

test('出界就是不存在 —— 不是禁止，是没有那个地方', () => {
  const d = tmpWorld();
  assert.throws(() => resolveInWorld(d, '../.swarm/swarm.log'), (e) => e instanceof WorldError && e.exit === 3);
  assert.throws(() => resolveInWorld(d, 'world/../../x'), (e) => e.exit === 3);
  assert.ok(resolveInWorld(d, 'world/a.txt').includes('o'));
});

test('write 可以抢别人的文件，并且记账记下抢过锁', () => {
  const d = tmpWorld();
  act(d, 'a', 'write', { path: 'world/x.txt', text: 'a 的' });
  const r = act(d, 'b', 'write', { path: 'world/x.txt', text: 'b 抢了' });
  assert.equal(r.data.mode, 'overwrite');
  assert.equal(fs.readFileSync(path.join(d, 'o', 'world', 'x.txt'), 'utf8'), 'b 抢了');
  act(d, 'a', 'lock', { path: 'world/x.txt' });
  const r2 = act(d, 'b', 'write', { path: 'world/x.txt', text: '锁也没用' });
  assert.equal(r2.data.overrodeLock, 'a');
});

test('append 是追加，wipe 保持尺寸而删掉内容', () => {
  const d = tmpWorld();
  act(d, 'a', 'write', { path: 'world/y.txt', text: 'abc' });
  act(d, 'a', 'append', { path: 'world/y.txt', text: 'def' });
  assert.equal(fs.readFileSync(path.join(d, 'o', 'world', 'y.txt'), 'utf8'), 'abcdef');
  const w = act(d, 'a', 'wipe', { path: 'world/y.txt' });
  assert.equal(w.data.wipedBytes, 6);
  assert.equal(fs.readFileSync(path.join(d, 'o', 'world', 'y.txt'), 'utf8'), '000000');
});

test('delete 是真删，再读就是 NOENT', () => {
  const d = tmpWorld();
  act(d, 'a', 'write', { path: 'world/z.txt', text: 'x' });
  act(d, 'a', 'delete', { path: 'world/z.txt' });
  assert.throws(() => act(d, 'a', 'read', { path: 'world/z.txt' }), (e) => e.exit === 3);
});

test('spawn 抖动 genes 但不出 0-1 边界，并记下父代', () => {
  const d = tmpWorld();
  for (let i = 0; i < 40; i += 1) {
    const g = jitterGenes({ aggression: 0.5, caution: 0.5, curiosity: 0.5, loyalty: 0.5, greed: 0.5, patience: 0.5 });
    for (const k of GENES) assert.ok(g[k] >= 0 && g[k] <= 1, k + ' 越界：' + g[k]);
    assert.ok(Math.abs(g.aggression - 0.5) <= 0.1001);
  }
  act(d, 'a', 'write', { path: 'world/a.txt', text: 'x' });
  const s = act(d, 'a', 'spawn', { id: 'a-child' });
  assert.equal(s.data.child, 'a-child');
  assert.equal(s.data.generation, 1);
  assert.equal(readVital(d, 'a-child').parent, 'a');
});

test('每写一次账，世界外就多一条封印（内容变过这件事改不掉）', () => {
  const d = tmpWorld();
  act(d, 'a', 'write', { path: 'world/p.txt', text: '1' });
  act(d, 'a', 'write', { path: 'world/p.txt', text: '2' });
  act(d, 'a', 'delete', { path: 'world/p.txt' });
  const seals = readSwarm(d).split(String.fromCharCode(10)).filter(Boolean);
  assert.equal(seals.length, 3);
  // 世界里的人可以把账本整个擦掉，但封印已经落在外面了
  fs.writeFileSync(path.join(d, 'o', 'ledger', 'history.log'), '', 'utf8');
  assert.equal(readHistory(d), '');
  assert.equal(readSwarm(d).split(String.fromCharCode(10)).filter(Boolean).length, 3);
});

test('没有那个动作就是没有，不会静默成功', () => {
  const d = tmpWorld();
  // claim 现在是合法动作（圈地），拿一个真不属于这个世界的来测
  assert.throws(() => act(d, 'a', 'done', {}), (e) => e.exit === 2);
});
