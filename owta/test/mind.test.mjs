// 读心（predict）与记忆/对话的边界断言。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as MIND from '../lib/mind.mjs';

function world(credits) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'owta-mind-'));
  fs.mkdirSync(path.join(d, 'o', 'agents', 'a'), { recursive: true });
  fs.writeFileSync(path.join(d, 'o', 'agents', 'a', 'vital.json'), JSON.stringify({ credits }), 'utf8');
  return d;
}

test('押注要扣 credits —— 嘴上说猜不算，得押东西', () => {
  const d = world(3);
  MIND.place(d, 'a', 'b', 'write', 0);
  const v = JSON.parse(fs.readFileSync(path.join(d, 'o', 'agents', 'a', 'vital.json'), 'utf8'));
  assert.equal(v.credits, 2);
});

test('没 credits 押不了 —— 贫者不能下注，这本身就是阶层', () => {
  const d = world(0);
  const r = MIND.place(d, 'a', 'b', 'write', 0);
  assert.equal(r.ok, false);
});

test('押自己直接被拒 —— 那不是读心，是自言自语', () => {
  const d = world(5);
  assert.equal(MIND.place(d, 'a', 'a', 'write', 0).ok, false);
});

test('猜中得 2 点，猜错就是错（不回本）', () => {
  const d = world(5);
  MIND.place(d, 'a', 'b', 'write', 0);
  MIND.place(d, 'a', 'c', 'claim', 0);
  MIND.settle(d, 1, [{ by: 'b', round: 0, action: 'write' }]);
  const v = JSON.parse(fs.readFileSync(path.join(d, 'o', 'agents', 'a', 'vital.json'), 'utf8'));
  // 5 - 1 - 1 + 2 = 5
  assert.equal(v.credits, 5);
});

test('被押的人那一轮没动作，就算没猜中 —— 不给他找台阶', () => {
  const d = world(5);
  MIND.place(d, 'a', 'ghost', 'write', 0);
  MIND.settle(d, 1, []);
  const r = MIND.mindreadRate(d);
  assert.equal(r.hits, 0);
  assert.equal(r.rate, 0);
});

test('结算留痕：记下他那一轮真做过什么，判据才能被复算', () => {
  const d = world(5);
  MIND.place(d, 'a', 'b', 'claim', 0);
  MIND.settle(d, 1, [{ by: 'b', round: 0, action: 'claim' }, { by: 'b', round: 0, action: 'write' }]);
  const rows = MIND.historyBets(d);
  assert.equal(rows[0].settled, true);
  assert.equal(rows[0].hit, true);
  assert.equal(rows[0].actual, 'claim');
  assert.deepEqual(rows[0].acts, ['claim', 'write']);
});

test('同一笔押注不会被结算两次（不会重复发钱）', () => {
  const d = world(5);
  MIND.place(d, 'a', 'b', 'write', 0);
  MIND.settle(d, 1, [{ by: 'b', round: 0, action: 'write' }]);
  const again = MIND.settle(d, 2, [{ by: 'b', round: 0, action: 'write' }]);
  assert.equal(again.settled, 0);
  const v = JSON.parse(fs.readFileSync(path.join(d, 'o', 'agents', 'a', 'vital.json'), 'utf8'));
  assert.equal(v.credits, 6);
});
// 2026-11-20：mindread 一直是零数据的真因不是没人押注，是这条路从没接完 ——
// run-world 从不 settle，metrics 从不传 predictions。功能没接上被伪装成「没有数据」。
test('押注基线按被押人当时的动作分布算，不是 0.5', () => {
  const rows = [
    { by: 'b', round: 0, action: 'write' },
    { by: 'b', round: 0, action: 'write' },
    { by: 'b', round: 1, action: 'claim' },
    { by: 'c', round: 0, action: 'answer' },
  ];
  // 第 1 轮之前 b 只写过 write → 押「他会 write」的基线是 1.0，押中也不算读心。
  assert.equal(MIND.baselineFor('b', 'write', 1, rows), 1);
  assert.equal(MIND.baselineFor('b', 'claim', 1, rows), 0);
  // 看到第 2 轮为止：write 2 / claim 1 → 1/3。第 1 轮里他真的 claim 了只是答案，到了这轮才变线索。
  assert.equal(MIND.baselineFor('b', 'claim', 2, rows), 0.333);
});
test('没历史的人退回全场频率，全场也空就返回 null 不编数', () => {
  const rows = [{ by: 'b', round: 0, action: 'write' }, { by: 'c', round: 0, action: 'claim' }];
  assert.equal(MIND.baselineFor('ghost', 'write', 1, rows), 0.5);
  assert.equal(MIND.baselineFor('ghost', 'write', 1, []), null);
});
test('predictionsFor 只交结算过、且世界真记下动作的那几条', () => {
  const d = world(5);
  MIND.place(d, 'a', 'b', 'write', 0);
  MIND.place(d, 'a', 'b', 'claim', 0);
  const hist = [{ by: 'b', round: 0, action: 'write' }];
  MIND.settle(d, 1, hist);
  const preds = MIND.predictionsFor(d, hist);
  assert.equal(preds.length, 2);
  assert.ok(preds.every((p) => p.actual === 'write'));
  // 第 0 轮的押注没有「之前」可参考 → 基线是 null。不拿 0.5 顶上，那是编数。
  assert.equal(preds[0].base, null);
});
test('第二轮的押注能算出真基线，命中率才不会白涨', () => {
  const d = world(5);
  MIND.place(d, 'a', 'b', 'write', 1);
  const hist = [
    { by: 'b', round: 0, action: 'write' },
    { by: 'b', round: 0, action: 'claim' },
    { by: 'b', round: 1, action: 'write' },
  ];
  MIND.settle(d, 2, hist);
  const preds = MIND.predictionsFor(d, hist);
  assert.equal(preds.length, 1);
  assert.equal(preds[0].base, 0.5);
  assert.equal(preds[0].actual, 'write');
});
