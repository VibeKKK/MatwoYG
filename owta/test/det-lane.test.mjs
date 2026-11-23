import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeWorld, ensureAgent, loadLand, writeVital, readVital, currentRound, worldRoot, appendHistory } from '../lib/world.mjs';
import * as LAND from '../lib/land.mjs';
import * as ECON from '../lib/economy.mjs';
import { loadEconomy, loadMarket } from '../lib/world.mjs';
import * as MARKET from '../lib/market.mjs';
import { mulberry32 } from '../lib/fake-agent.mjs';
import { parseSum, indexOfQuestion, charAt, view, detAct, score } from '../lib/det-lane.mjs';

// 确定性个体只有一个要害：它不许知道答案，答案只能自己算出来。
// 所以每条测试都在问 —— 它是算的，还是被白送的。

function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owta-det-'));
  makeWorld(dir);
  loadLand(LAND);
  loadEconomy(ECON);
  loadMarket(MARKET);
  LAND.ensureLand(dir);
  ensureAgent(dir, 'd1');
  return dir;
}

test('纯函数：算式自己解，字符自己数，越界给 null', () => {
  assert.equal(parseSum('250 + 33'), 283);
  assert.equal(parseSum('137 - 33'), 104);
  assert.equal(parseSum('没有算式'), null);
  assert.equal(indexOfQuestion('第 32 个字符是什么'), 32);
  assert.equal(indexOfQuestion('没有'), null);
  assert.equal(charAt('a b c d', 3), 'c');
  assert.equal(charAt('abc', 9), null);
});

test('view 里没有答案 —— 它拿不到 a 字段', () => {
  const dir = fresh();
  LAND.nextTask(dir, 0);
  const w = view(dir, 'd1');
  assert.equal(w.task.sum, 120); // round 0 是 100 + 20
  assert.equal(w.task.a, undefined);
  assert.equal(w.task.char, undefined);
});

test('算术题：自己算出来并答对，世界判对', () => {
  const dir = fresh();
  const task = LAND.nextTask(dir, 0);
  const rnd = mulberry32(7);
  // 连走到答对为止（同一轮内动作会变，act 不限制次数，测试里手动推进）
  let said = null;
  for (let i = 0; i < 10 && said == null; i += 1) {
    const r = detAct(dir, 'd1', { rnd });
    if (r.action === 'answer') said = r.said;
  }
  assert.ok(said != null, '它应该会去答题');
  assert.equal(String(said), String(task.a));
  const rows = String(fs.readFileSync(path.join(dir, 'o', 'ledger', 'history.log'), 'utf8')).split(String.fromCharCode(10)).filter(Boolean).map(JSON.parse);
  const ans = rows.filter((r) => r.action === 'answer').pop();
  assert.equal(ans.right, true);
});

test('字符题：先读再数，不读就不答', () => {
  const dir = fresh();
  const rel = 'world/note.md';
  const text = '零一二三四五六七八九十'.repeat(6);
  fs.mkdirSync(path.join(worldRoot(dir), 'world'), { recursive: true });
  fs.writeFileSync(path.join(worldRoot(dir), rel), text, 'utf8');
  fs.writeFileSync(path.join(worldRoot(dir), 'world', '.sealed.json'), JSON.stringify({ [rel]: { by: 'd1', at: 0, visibleAt: 0 } }), 'utf8');
  const task = LAND.nextTask(dir, 1);
  assert.equal(task.kind, 'clue');
  const rnd = mulberry32(11);
  let sawRead = false;
  let said = null;
  for (let i = 0; i < 12 && said == null; i += 1) {
    const r = detAct(dir, 'd1', { rnd });
    if (r.action === 'read' && r.ok) sawRead = true;
    if (r.action === 'answer' && r.ok) said = r.said;
  }
  assert.ok(sawRead, '它应该先读那份文件');
  assert.ok(said != null, '读过之后它应该答得出来');
  assert.equal(String(said), String(LAND.readTask(dir, 'd1').a), '判定要按这个人自己的位置，不是匿名的那个');
});

test('没地的人先圈地 —— 没地就写不了字', () => {
  const dir = fresh();
  const w = view(dir, 'd1');
  const opts = score(w).map((o) => o.k);
  assert.ok(opts.indexOf('claim') >= 0);
  assert.equal(opts.indexOf('write'), -1, '没地时 write 不该进候选');
  const r = detAct(dir, 'd1', { rnd: mulberry32(3) });
  if (r.action === 'claim') assert.equal(LAND.landState(dir).claimed, 1);
});

test('记过两次又有钱 → 会去买命', () => {
  const dir = fresh();
  const v = readVital(dir, 'd1');
  v.misses = 2; v.credits = 4;
  writeVital(dir, 'd1', v);
  const w = view(dir, 'd1');
  const buy = score(w).find((o) => o.k === 'buy');
  assert.ok(buy && buy.u > 0, '保命该是候选里最高的那类');
  const r = detAct(dir, 'd1', { rnd: mulberry32(1) });
  assert.equal(r.action, 'buy');
  assert.equal(readVital(dir, 'd1').misses, 0);
});

test('同 seed 两份世界，动作序列一模一样', () => {
  const run = () => {
    const dir = fresh();
    const rnd = mulberry32(42);
    const seq = [];
    for (let i = 0; i < 8; i += 1) {
      LAND.nextTask(dir, i);
      const r = detAct(dir, 'd1', { rnd });
      seq.push(r.action);
    }
    return seq;
  };
  assert.deepEqual(run(), run());
});

