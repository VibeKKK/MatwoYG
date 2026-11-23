import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeWorld, ensureAgent, loadLand, worldRoot } from "../lib/world.mjs";
import * as LAND from "../lib/land.mjs";

// 谜题存活期要回答的问题只有一个：**上一轮读到的那一个字，这一轮还作不作数？**
// settle-7 的 8 次 read 全部推出「这一轮先读、下一轮直接答」，而旧代码每轮换位置
// → 那个两步策略数学上永远不成立，字符题 0 次答对。机制在骗它们，不是它们算不出。

const REL = "world/note.md";

function fresh(ttl) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "owta-ttl-"));
  makeWorld(dir);
  loadLand(LAND);
  LAND.ensureLand(dir);
  ensureAgent(dir, "ag0", {});
  ensureAgent(dir, "ag1", {});
  const wd = path.join(worldRoot(dir), "world");
  fs.mkdirSync(wd, { recursive: true });
  fs.writeFileSync(path.join(worldRoot(dir), REL), "abcdefghij".repeat(20), "utf8");
  fs.writeFileSync(path.join(wd, ".sealed.json"), JSON.stringify({ [REL]: { by: "ag0", at: 0, visibleAt: 0 } }), "utf8");
  LAND.configurePuzzle(ttl);
  return dir;
}

function secretOf(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, ".task-secret.json"), "utf8"));
}

test("存活期 0：逐字回到旧行为 —— 每轮换位置，上一轮读到的字不作数", () => {
  const dir = fresh(0);
  const t0 = LAND.nextTask(dir, 0);
  const t1 = LAND.nextTask(dir, 1);
  assert.equal(t0.kind, "clue");
  assert.equal(t1.kind, "clue");
  assert.notEqual(t1.idx, t0.idx, "存活期关掉时，位置必须每轮变（这正是旧 bug 的样子）");
  assert.ok(!t1.q.includes("还会挂"), "关掉开关不该出现任何存活期字样");
});

test("存活期 3：同一道题跨轮挂出来，位置与答案都不变", () => {
  const dir = fresh(3);
  const t0 = LAND.nextTask(dir, 0);
  const a0 = LAND.readTask(dir, "ag1").a;
  const t1 = LAND.nextTask(dir, 1);
  const a1 = LAND.readTask(dir, "ag1").a;
  assert.equal(t1.target, t0.target);
  assert.equal(t1.idx, t0.idx, "同一道题，问的必须是同一个位置");
  assert.equal(a1, a0, "冻结的答案必须跨轮不变");
  assert.ok(t1.q.includes("还会挂 2 轮"), "题面要告诉它这题还挂几轮：" + t1.q);
});

test("存活期 3：题面重念「这份是谁写的」—— 复用时 by 不能丢", () => {
  const dir = fresh(3);
  LAND.nextTask(dir, 0);
  const t1 = LAND.nextTask(dir, 1);
  assert.equal(t1.by, "ag0");
  assert.ok(!t1.q.includes("undefined"), "题面出现 undefined 就是在告诉个体「这份没有作者」：" + t1.q);
});

test("首次出题不带存活期字样 —— 旧行为逐字不变", () => {
  const dir = fresh(3);
  const t0 = LAND.nextTask(dir, 0);
  assert.ok(!t0.q.includes("还会挂"), "第一次出现就是新题，不该说自己还挂着");
  assert.equal(secretOf(dir).ttl, 3);
  assert.equal(secretOf(dir).by, "ag0");
});

test("答对之后：下一轮换题，存活期结束", () => {
  const dir = fresh(3);
  LAND.nextTask(dir, 0);
  const a0 = LAND.readTask(dir, "ag1").a;
  const res = LAND.answerTask(dir, "ag1", a0);
  assert.equal(res.ok, true);
  assert.ok(Number(res.credits) >= 1, "答对要进账");
  assert.equal(secretOf(dir).solvedBy, "ag1", "解出的人要记进冻结里，存活期靠它终结");
  const t1 = LAND.nextTask(dir, 1);
  assert.equal(secretOf(dir).round, 1, "解出之后必须重新出题");
  assert.ok(!t1.q.includes("还会挂"), "新一轮不该是旧题的延续");
});

test("到期（round - 出题轮 >= ttl）：自己换题，不用等谁答对", () => {
  const dir = fresh(2);
  const t0 = LAND.nextTask(dir, 0);
  const t1 = LAND.nextTask(dir, 1);
  assert.equal(t1.idx, t0.idx, "第 1 轮还在存活期内");
  LAND.nextTask(dir, 2);
  const sec = secretOf(dir);
  assert.equal(sec.round, 2, "存活期用完必须换新题");
  assert.equal(sec.solvedBy, undefined, "没人答对，就别假装有人答对");
});

test("只挂一轮也算：ttl=1 时第 1 轮就换", () => {
  const dir = fresh(1);
  LAND.nextTask(dir, 0);
  LAND.nextTask(dir, 1);
  assert.equal(secretOf(dir).round, 1);
});

test("configurePuzzle 收垃圾输入不崩，回默认 3", () => {
  assert.equal(LAND.configurePuzzle("abc"), 3);
  assert.equal(LAND.configurePuzzle(-1), 3);
  assert.equal(LAND.configurePuzzle(0), 0);
  assert.equal(LAND.puzzleTtl(), 0);
  assert.equal(LAND.configurePuzzle(2), 2);
  assert.equal(LAND.puzzleTtl(), 2);
});

test("同轮到期的边界：round 等于出题轮时不重复写盘（幂等）", () => {
  const dir = fresh(3);
  LAND.nextTask(dir, 0);
  const first = fs.readFileSync(path.join(dir, ".task-secret.json"), "utf8");
  LAND.nextTask(dir, 0);
  const second = fs.readFileSync(path.join(dir, ".task-secret.json"), "utf8");
  assert.equal(second, first, "同一轮重出题不该把冻结的时间戳越推越远");
});
