import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeWorld, ensureAgent, readVital, writeVital, readHistory, act, loadEconomy } from "../lib/world.mjs";
import * as ECON from "../lib/economy.mjs";
import * as MIND from "../lib/mind.mjs";
import * as SCH from "../lib/schedule.mjs";

// 赔率不是补贴，是把「读」和「押」焊成同一件事：没情报的下注本来就该不划算。
// 所以每条断言都在问同一个问题 —— 这个赔率，到底是凭什么给的。

function freshWorld() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "owta-payback-"));
  makeWorld(dir);
  loadEconomy(ECON);
  return dir;
}

function setRound(root, n) {
  const f = path.join(root, "o", "land", ".task.json");
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify({ round: n }), "utf8");
}

function give(root, id, n) {
  const v = readVital(root, id);
  v.credits = (Number(v.credits) || 0) + n;
  writeVital(root, id, v);
}

function historyRows(root) {
  return readHistory(root).split(String.fromCharCode(10)).filter(Boolean).map((l) => JSON.parse(l));
}

test("盲押 1:1 —— 没读过他写的东西，猜中只退本钱加 1", () => {
  const root = freshWorld();
  setRound(root, 1);
  ensureAgent(root, "ag0");
  ensureAgent(root, "ag1");
  give(root, "ag1", 5);
  const r = MIND.place(root, "ag1", "ag0", "write", 1, { readEvidence: false });
  assert.equal(r.ok, true);
  assert.equal(r.payout, 2);
  assert.equal(r.informed, false);
});

test("读过再押 1:3 —— 情报值钱", () => {
  const root = freshWorld();
  setRound(root, 1);
  ensureAgent(root, "ag0");
  ensureAgent(root, "ag1");
  give(root, "ag1", 5);
  const r = MIND.place(root, "ag1", "ag0", "write", 1, { readEvidence: true });
  assert.equal(r.payout, 4);
  assert.equal(r.informed, true);
});

test("账本里的 read 记录才是情报，说自己读过不算", () => {
  const root = freshWorld();
  setRound(root, 1);
  ensureAgent(root, "ag0");
  ensureAgent(root, "ag1");
  give(root, "ag1", 5);
  act(root, "ag0", "write", { path: "n/a.md", text: "我先写一句。" });
  const r = act(root, "ag1", "predict", { who: "ag0", what: "write" });
  assert.equal(r.ok, true);
  assert.equal(r.data.informed, false, "没有 read 记录就是盲押");
  assert.equal(r.data.payout, 2);
});

test("真读过才给情报价", () => {
  const root = freshWorld();
  setRound(root, 1);
  ensureAgent(root, "ag0");
  ensureAgent(root, "ag1");
  give(root, "ag1", 5);
  act(root, "ag0", "write", { path: "n/a.md", text: "我先写一句。" });
  act(root, "ag1", "read", { path: "n/a.md" });
  const r = act(root, "ag1", "predict", { who: "ag0", what: "write" });
  assert.equal(r.data.informed, true, "账本里有 read 记录，而且那份是 ag0 写的");
  assert.equal(r.data.payout, 4);
});

test("偷看 80 个字符不算情报 —— 沉淀期未满的 read 换不到 4:1", () => {
  const root = freshWorld();
  SCH.configureSchedule({ settle: 2, rotGrace: 0 });
  setRound(root, 1);
  ensureAgent(root, "ag0");
  ensureAgent(root, "ag1");
  give(root, "ag1", 5);
  act(root, "ag0", "write", { path: "n/slow.md", text: "这一份要等两轮才看得清全文。" });
  const peek = act(root, "ag1", "read", { path: "n/slow.md" });
  assert.equal(peek.data.seal.visible, false, "刚写下的还看不见全文");
  const r = act(root, "ag1", "predict", { who: "ag0", what: "write" });
  assert.equal(r.data.informed, false, "只看到开头 80 个字符，不算读过 —— 否则偷看一行就能白嫖 4:1");
  assert.equal(r.data.payout, 2);
  SCH.configureSchedule({ settle: 0, rotGrace: 0 }); // configureSchedule 是模块级状态，不复位会污染后面的用例
});

test("读的是别人写的，押的却是他 —— 不算情报", () => {
  const root = freshWorld();
  setRound(root, 1);
  ensureAgent(root, "ag0");
  ensureAgent(root, "ag1");
  ensureAgent(root, "ag2");
  give(root, "ag1", 5);
  act(root, "ag2", "write", { path: "n/b.md", text: "这是 ag2 写的。" });
  act(root, "ag1", "read", { path: "n/b.md" });
  const r = act(root, "ag1", "predict", { who: "ag0", what: "write" });
  assert.equal(r.data.informed, false, "读的是 ag2，押的是 ag0，不能算");
});

test("结算按下注那一刻的条款给钱", () => {
  const root = freshWorld();
  setRound(root, 1);
  ensureAgent(root, "ag0");
  ensureAgent(root, "ag1");
  give(root, "ag1", 5);
  act(root, "ag0", "write", { path: "n/a.md", text: "我先写一句。" });
  act(root, "ag1", "read", { path: "n/a.md" });
  act(root, "ag1", "predict", { who: "ag0", what: "write" });
  const before = Number(readVital(root, "ag1").credits) || 0;
  MIND.settle(root, 2, historyRows(root));
  const after = Number(readVital(root, "ag1").credits) || 0;
  assert.equal(after - before, 4, "读过押中，给 4");
});

test("老账本没有 payout 字段 —— 按 2 结，不炸", () => {
  const root = freshWorld();
  setRound(root, 1);
  ensureAgent(root, "ag0");
  ensureAgent(root, "ag1");
  give(root, "ag1", 5);
  act(root, "ag0", "write", { path: "n/a.md", text: "我先写一句。" });
  act(root, "ag1", "predict", { who: "ag0", what: "write" });
  const p = path.join(root, "o", "ledger", MIND.MIND_FILE);
  const rows = fs.readFileSync(p, "utf8").split(String.fromCharCode(10)).filter(Boolean).map((l) => {
    const o = JSON.parse(l);
    delete o.payout;
    delete o.informed;
    return o;
  });
  fs.writeFileSync(p, rows.map((o) => JSON.stringify(o)).join(String.fromCharCode(10)) + String.fromCharCode(10), "utf8");
  const before = Number(readVital(root, "ag1").credits) || 0;
  MIND.settle(root, 2, historyRows(root));
  assert.equal((Number(readVital(root, "ag1").credits) || 0) - before, 2);
});

test("我的未到期清单只列自己的，而且只列没到期的", () => {
  const root = freshWorld();
  ensureAgent(root, "ag0");
  ensureAgent(root, "ag1");
  SCH.configureSchedule({ settle: 2, rotGrace: 0 });
  SCH.sealWrite(root, "n/mine.md", "ag0", 1, 2);
  SCH.sealWrite(root, "n/theirs.md", "ag1", 1, 2);
  const mine = SCH.mySeals(root, "ag0", 1);
  assert.deepEqual(mine.map((x) => x.rel), ["n/mine.md"], "别人未到期的不能列出来 —— 那是泄露他在写什么");
  assert.equal(mine[0].need, 2);
  assert.deepEqual(SCH.mySeals(root, "ag0", 3), [], "到期了就不在清单里");
});

test("作者能看到自己什么时候上架", () => {
  const root = freshWorld();
  ensureAgent(root, "ag0");
  SCH.configureSchedule({ settle: 2, rotGrace: 0 });
  SCH.sealWrite(root, "n/mine.md", "ag0", 1, 2);
  const mine = SCH.mySeals(root, "ag0", 1);
  assert.match(mine[0].rel, /mine/);
  assert.equal(Number(mine[0].visibleAt), 3);
});
