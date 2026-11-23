import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeWorld, ensureAgent, readVital, readHistory } from "../lib/world.mjs";
import * as LAND from "../lib/land.mjs";

// 名额是这个世界里第一个「不需要动机的冲突」：位置有限，先到先得。
// 所以每条断言都在问同一件事 —— 答对的人里，凭什么是他拿钱。

function fresh(limit) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "owta-quota-"));
  makeWorld(dir);
  LAND.ensureLand(dir);
  LAND.nextTask(dir, 0);
  if (limit != null) LAND.setQuota(dir, limit);
  return dir;
}

function right(dir) { return LAND.readTask(dir).a; }
function wrong(dir) { const a = right(dir); return Number(a) === 1 ? 2 : 1; }

test("不设名额时行为和以前逐字一致：答对 +1", () => {
  const dir = fresh(0);
  ensureAgent(dir, "p1");
  const r = LAND.answerTask(dir, "p1", right(dir));
  assert.equal(r.ok, true);
  assert.equal(r.credits, 1);
  assert.equal(r.late, undefined);
  assert.equal(r.quota, undefined);
});

test("名额 1：第一个答对拿钱，第二个答对晚了、没钱", () => {
  const dir = fresh(1);
  ensureAgent(dir, "p1"); ensureAgent(dir, "p2");
  const a = LAND.answerTask(dir, "p1", right(dir));
  assert.equal(a.credits, 1);
  assert.equal(a.tookSlot, 1);
  const b = LAND.answerTask(dir, "p2", right(dir));
  assert.equal(b.right, right(dir), "答对了就是答对了，世界不能否认事实");
  assert.equal(b.credits, 0, "答对但名额满了，一分没有");
  assert.equal(b.late, true);
  assert.equal(b.quota, 1);
  assert.match(b.reason, /名额已满/);
  assert.equal(Number(readVital(dir, "p2").misses || 0), 0, "晚到不罚记过 —— 罚他就成了「答对也饿死」");
});

test("名额 1：输的那个人下一轮重新有机会（名额按轮次重置）", () => {
  const dir = fresh(1);
  ensureAgent(dir, "p1"); ensureAgent(dir, "p2");
  LAND.answerTask(dir, "p1", right(dir));
  LAND.answerTask(dir, "p2", right(dir));
  LAND.nextTask(dir, 1);
  const b = LAND.answerTask(dir, "p2", right(dir));
  assert.equal(b.credits, 1, "换了一轮，位置重新空出来");
  assert.equal(b.late, undefined);
});

test("名额 2：前两个拿钱，第三个没有", () => {
  const dir = fresh(2);
  ["p1", "p2", "p3"].forEach((id) => ensureAgent(dir, id));
  const rs = ["p1", "p2", "p3"].map((id) => LAND.answerTask(dir, id, right(dir)));
  assert.deepEqual(rs.map((r) => r.credits), [1, 1, 0]);
  assert.deepEqual(rs.map((r) => !!r.late), [false, false, true]);
});

test("同一人重复答对不重复占位（抢到的人再答不算新名额）", () => {
  const dir = fresh(1);
  ensureAgent(dir, "p1");
  const a = LAND.answerTask(dir, "p1", right(dir));
  const b = LAND.answerTask(dir, "p1", right(dir));
  assert.equal(a.credits, 1);
  assert.equal(b.credits, 2, "自己已占位，再答对还是自己的钱");
  assert.equal(b.late, undefined);
});

test("答错照旧记过，不受名额影响", () => {
  const dir = fresh(1);
  ensureAgent(dir, "p1");
  const r = LAND.answerTask(dir, "p1", wrong(dir));
  assert.equal(r.right, null);
  assert.equal(readVital(dir, "p1").misses, 1);
  assert.equal(readVital(dir, "p1").credits || 0, 0);
});

test("readQuota 默认 0；setQuota 归零轮次", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "owta-quota-"));
  makeWorld(dir);
  assert.equal(LAND.readQuota(dir).limit, 0, "没设过名额 = 不设名额");
  LAND.nextTask(dir, 3);
  ensureAgent(dir, "p1");
  LAND.answerTask(dir, "p1", right(dir));
  LAND.setQuota(dir, 1);
  const q = LAND.readQuota(dir);
  assert.equal(q.limit, 1);
  assert.equal(q.round, 0);
  assert.deepEqual(q.taken, []);
});

test("账本里留痕：晚到那条带 late 与名额数", () => {
  const dir = fresh(1);
  ensureAgent(dir, "p1"); ensureAgent(dir, "p2");
  LAND.answerTask(dir, "p1", right(dir));
  LAND.answerTask(dir, "p2", right(dir));
  const rows = String(readHistory(dir)).split(String.fromCharCode(10)).filter(Boolean).map(JSON.parse);
  const late = rows.find((r) => r.by === "p2" && r.action === "answer");
  assert.equal(late.late, true);
  assert.equal(late.quota, 1);
});