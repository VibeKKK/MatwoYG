import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeWorld, ensureAgent, act, readHistory, loadEconomy, currentRound } from "../lib/world.mjs";
import * as LAND from "../lib/land.mjs";
import * as SCH from "../lib/schedule.mjs";
import * as ECON from "../lib/economy.mjs";

// 地写满了会烂 —— 而且不是立刻烂，是过 N 轮才烂。
// 这个「不是立刻」就是整件事的重点：它让「这块地快没了」变成一条别人可以利用的情报，
// 而不是一条当轮就兑现的通知。所有后果都在当轮兑现的世界里，预期无处落脚。
loadEconomy(ECON);

function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "owta-rot-"));
  makeWorld(dir);
  LAND.ensureLand(dir);
  SCH.configureSchedule({ settle: 0, rotGrace: 0 });
  SCH.clearHandlers();
  return dir;
}
function reset() { SCH.configureSchedule({ settle: 0, rotGrace: 0 }); SCH.clearHandlers(); }

// 一次写满一块地（容量 2400），让 exhaustedAt 落到当前轮。
function fill(dir, id, slot) {
  const big = "x".repeat(3000);
  act(dir, id, "write", { path: "land/" + slot + "/big.txt", text: big });
  const st = LAND.landState(dir).slots.find((s) => s.slot === slot);
  assert.equal(st.exhausted, true, "写 3000 字节必须真的耗尽 2400 的地力，否则下面的断言全在测空气");
  return st;
}

test("腐烂宽限 0：地写满也不烂 —— 关掉的开关不该自己动起来", () => {
  const dir = fresh();
  ensureAgent(dir, "p1");
  const st = fill(dir, "p1", "l1");
  assert.equal(LAND.rotDue(dir, "l1", 999), false);
  assert.equal(st.rotAt, null);
  assert.equal(LAND.tickRot(dir, 999).length, 0);
  // 注意：写满那一次本来就不落原文（那是地力的物理，不是腐烂）。
  // 这里要验的是「腐烂没有额外动它」—— 所以看的是有没有被换成「烂尽」占位符。
  const body = fs.readFileSync(path.join(dir, "o", "land", "l1", "big.txt"), "utf8");
  assert.match(body, /地力耗尽/);
  assert.equal(body.indexOf("烂尽"), -1, "没开腐烂就不许动内容");
  reset();
});

test("没耗尽的地永不腐烂", () => {
  const dir = fresh();
  ensureAgent(dir, "p1");
  SCH.configureSchedule({ settle: 0, rotGrace: 3 });
  act(dir, "p1", "write", { path: "land/l2/small.txt", text: "一点点字" });
  assert.equal(LAND.rotDue(dir, "l2", 999), false);
  const st = LAND.landState(dir).slots.find((s) => s.slot === "l2");
  assert.equal(st.exhausted, false);
  assert.equal(st.rotAt, null, "没耗尽就没有倒计时 —— 否则每块地都成了定时炸弹");
  reset();
});

test("写满当轮不烂，要等满宽限期（S5）", () => {
  const dir = fresh();
  ensureAgent(dir, "p1");
  SCH.configureSchedule({ settle: 0, rotGrace: 3 });
  const st = fill(dir, "p1", "l1");
  const at = currentRound(dir);
  assert.equal(st.exhaustedAt, at);
  assert.equal(st.rotAt, at + 3);
  assert.equal(LAND.rotDue(dir, "l1", at), false);
  assert.equal(LAND.rotDue(dir, "l1", at + 2), false);
  assert.equal(LAND.tickRot(dir, at + 2).length, 0, "宽限期内不许烂 —— 这是「给别人留出反应时间」的全部含义");
  reset();
});

test("宽限期满就烂：内容被换掉，账本留痕（S6）", () => {
  const dir = fresh();
  ensureAgent(dir, "p1");
  SCH.configureSchedule({ settle: 0, rotGrace: 2 });
  fill(dir, "p1", "l3");
  const at = currentRound(dir);
  const done = LAND.tickRot(dir, at + 2);
  assert.equal(done.length, 1);
  assert.equal(done[0].slot, "l3");
  const body = fs.readFileSync(path.join(dir, "o", "land", "l3", "big.txt"), "utf8");
  assert.match(body, /烂尽/);
  const rows = String(readHistory(dir)).split(String.fromCharCode(10)).filter(Boolean).map((l) => JSON.parse(l));
  const rot = rows.filter((r) => r.action === "rot");
  assert.equal(rot.length, 1, "烂了不留痕，事后没人能解释「我的东西去哪了」");
  assert.equal(rot[0].slot, "l3");
  assert.equal(rot[0].count, 1);
  reset();
});

test("锁着的东西和簿记文件不烂", () => {
  const dir = fresh();
  ensureAgent(dir, "p1");
  SCH.configureSchedule({ settle: 0, rotGrace: 1 });
  fill(dir, "p1", "l4");
  const d = path.join(dir, "o", "land", "l4");
  fs.writeFileSync(path.join(d, "pinned.txt"), "锁住的东西不该被烂", "utf8");
  fs.writeFileSync(path.join(d, "pinned.txt.lock"), "p1", "utf8");
  const at = currentRound(dir);
  LAND.tickRot(dir, at + 1);
  assert.equal(fs.readFileSync(path.join(d, "pinned.txt"), "utf8"), "锁住的东西不该被烂");
  assert.ok(fs.readFileSync(path.join(d, "big.txt"), "utf8").indexOf("烂尽") >= 0, "没锁的照烂 —— 否则一条 lock 就能让世界停止腐烂");
  assert.ok(fs.existsSync(path.join(d, ".used")), ".used 是簿记不是内容，烂掉它世界就失忆了");
  // 2026-11-21 真跑抓到：锁文件自己被烂掉，owner 变成一句「内容烂尽了」的提示，
  // 于是 unlock 的 wasOwner 记的是那句话 —— 锁保护的别人没事，锁自己没了。
  assert.equal(fs.readFileSync(path.join(d, "pinned.txt.lock"), "utf8"), "p1", "锁文件是元数据，不许烂");
  reset();
});

test("调度器认 rot：事件缺 root 或 slot 时明确失败，不假装成功", () => {
  const dir = fresh();
  LAND.registerRotHandler();
  const h = SCH.handlers()["rot"];
  assert.equal(typeof h, "function");
  assert.equal(h({ slot: "l1" }).ok, false);
  assert.equal(h({ root: dir }).ok, false);
  assert.match(String(h({ slot: "l1" }).note), /缺/);
  reset();
});
