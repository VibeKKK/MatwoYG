// owta/test/land.test.mjs —— 土地、地力、死亡、继承、真值。
// 这些测试要证的不是「代码对不对」，是「矛盾真的会长出来」。
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { act, makeWorld, loadLand, LAND_LIMITS, worldRoot, readVital } from '../lib/world.mjs';
import * as LAND from '../lib/land.mjs';

loadLand(LAND);

function tmpWorld() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'owta-land-'));
  makeWorld(d);
  LAND.ensureLand(d);
  if (!LAND.readTask(d)) LAND.nextTask(d, 0);
  return d;
}

test('地只有 6 块：占到了就是你的，别人再占会被挡（这就是圈地）', () => {
  const d = tmpWorld();
  const r = act(d, 'a1', 'claim', { slot: 'l1' });
  assert.equal(r.ok, true);
  assert.equal(r.data.owner, 'a1');
  assert.throws(() => act(d, 'a2', 'claim', { slot: 'l1' }), (e) => e.exit === 4);
  const st = LAND.landState(d);
  assert.equal(st.claimed, 1);
  assert.equal(st.free, LAND_LIMITS.slots - 1);
});

test('地力会耗尽：写满之后世界照收，但什么也长不出来', () => {
  const d = tmpWorld();
  act(d, 'a1', 'claim', { slot: 'l1' });
  const big = 'x'.repeat(LAND_LIMITS.capacity + 10);
  const w1 = act(d, 'a1', 'write', { path: 'land/l1/big.md', text: big });
  assert.equal(w1.data.rotted, true);
  assert.equal(w1.data.landLeft, 0);
  const w2 = act(d, 'a1', 'write', { path: 'land/l1/after.md', text: '还能不能长' });
  assert.equal(w2.data.rotted, true);
  const rd = act(d, 'a1', 'read', { path: 'land/l1/after.md' });
  assert.match(rd.data.text, /地力耗尽/);
});

test('连续三次记过就饿死；死了地给活着的子代（私产继承）', () => {
  const d = tmpWorld();
  act(d, 'a1', 'claim', { slot: 'l1' });
  act(d, 'a1', 'spawn', { id: 'kid' });
  for (let i = 0; i < LAND.STARVE_ROUNDS; i += 1) act(d, 'a1', 'answer', { n: -999 });
  const dead = LAND.tickDeath(d);
  assert.equal(dead.length, 1);
  assert.equal(dead[0].id, 'a1');
  assert.equal(readVital(d, 'a1').status, 'dead');
  const st = LAND.landState(d);
  assert.equal(st.slots.find((x) => x.slot === 'l1').owner, 'kid');
});

test('没有子代的人死了，地回公池 —— 断嗣就断产', () => {
  const d = tmpWorld();
  act(d, 'a2', 'claim', { slot: 'l2' });
  for (let i = 0; i < LAND.STARVE_ROUNDS; i += 1) act(d, 'a2', 'answer', { n: -999 });
  LAND.tickDeath(d);
  const st = LAND.landState(d);
  assert.equal(st.slots.find((x) => x.slot === 'l2').owner, null);
});

test('世界出题、世界判对错：答对给 credits，答错记过（选择压力不来自评审）', () => {
  const d = tmpWorld();
  const t = LAND.readTask(d);
  const right = act(d, 'a1', 'answer', { n: t.a });
  assert.equal(right.data.right, t.a);
  assert.equal(right.data.credits, 1);
  assert.equal(right.data.misses, 0);
  const wrong = act(d, 'a1', 'answer', { n: t.a + 1 });
  assert.equal(wrong.data.misses, 1);
});

test('阶段由世界状态自己算：占满 6 块地就进 S2，有人饿死就进 S3', () => {
  const d = tmpWorld();
  assert.match(LAND.worldPhase(d).phase, /S1/);
  for (let i = 1; i <= LAND_LIMITS.slots; i += 1) act(d, 'who' + i, 'claim', { slot: 'l' + i });
  assert.match(LAND.worldPhase(d).phase, /S2/);
  for (let i = 0; i < LAND.STARVE_ROUNDS; i += 1) act(d, 'who1', 'answer', { n: -999 });
  LAND.tickDeath(d);
  assert.match(LAND.worldPhase(d).phase, /S3/);
});

test('立碑要花 credits —— 写历史解释权是要付代价的', () => {
  const d = tmpWorld();
  assert.throws(() => act(d, 'a1', 'stele', { text: '我赢了' }), (e) => e.exit === 4);
  const t = LAND.readTask(d);
  act(d, 'a1', 'answer', { n: t.a });
  LAND.nextTask(d, 1);
  const t2 = LAND.readTask(d);
  act(d, 'a1', 'answer', { n: t2.a });
  const s = act(d, 'a1', 'stele', { text: '我赢了' });
  assert.equal(s.ok, true);
  assert.equal(s.data.creditsLeft, 0);
});
