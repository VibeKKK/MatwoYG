import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeWorld, ensureAgent, act, currentRound, loadEconomy } from "../lib/world.mjs";
import * as LAND from "../lib/land.mjs";
import * as SCH from "../lib/schedule.mjs";
import * as ECON from "../lib/economy.mjs";

// 世界不自己 new 经济层：入口（owta.mjs / run-world.mjs）装它，测试也得装。
// 不装的结果以前是「读不到钱」静默变成 paid:null —— 看起来像世界不付钱，实际是管道没接。
loadEconomy(ECON);

// 时间在这个世界里必须会走，而且要走得看得见。
// 每条断言问的都是同一件事：**它在第 3 轮看到的东西，和第 5 轮看到的，是不是同一份？**
// 如果答案永远是「是」，这个世界里就没有「以后」—— 个体也就没有理由做任何有延迟的事。
// 前六次真跑零押注、零个「等」字，根子就在这里：所有后果都在当轮兑现，预期无处落脚。

function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "owta-settle-"));
  makeWorld(dir);
  SCH.configureSchedule({ settle: 0, rotGrace: 0 });
  SCH.clearHandlers();
  return dir;
}
function reset() { SCH.configureSchedule({ settle: 0, rotGrace: 0 }); SCH.clearHandlers(); }

const REL = "land/l1/note.txt";

test("沉淀期 0：不登记、不建文件 —— 关掉的开关不该留下任何痕迹", () => {
  const dir = fresh();
  assert.equal(SCH.sealWrite(dir, REL, "p1", 3, 0), null);
  assert.equal(fs.existsSync(SCH.sealPath(dir)), false, "开关关着却建了 .sealed.json，等于偷偷改了世界");
  reset();
});

test("沉淀期 2：第 3 轮写下的，要第 5 轮才传出去", () => {
  const dir = fresh();
  const rec = SCH.sealWrite(dir, REL, "p1", 3, 2);
  assert.equal(rec.at, 3);
  assert.equal(rec.visibleAt, 5);
  assert.equal(SCH.sealOf(dir, REL).visibleAt, 5);
  reset();
});

test("作者自己随时看得见全文 —— 延迟的是传播，不是书写", () => {
  const dir = fresh();
  const seal = SCH.sealWrite(dir, REL, "p1", 3, 2);
  const v = SCH.visibility(seal, "p1", 3);
  assert.equal(v.visible, true);
  assert.equal(v.why, "author");
  reset();
});

test("还没到期时别人看不见，而且知道自己还要等几轮", () => {
  const dir = fresh();
  const seal = SCH.sealWrite(dir, REL, "p1", 3, 2);
  const v = SCH.visibility(seal, "p2", 3);
  assert.equal(v.visible, false);
  assert.equal(v.why, "settling");
  assert.equal(v.need, 2);
  assert.equal(SCH.visibility(seal, "p2", 4).need, 1, "过一轮就少一轮 —— 等是有刻度的");
  reset();
});

test("到期那轮别人看得见全文", () => {
  const dir = fresh();
  const seal = SCH.sealWrite(dir, REL, "p1", 3, 2);
  const v = SCH.visibility(seal, "p2", 5);
  assert.equal(v.visible, true);
  assert.equal(v.why, "settled");
  reset();
});

test("没登记过的东西一律可见 —— 老文件不该被新规则追溯", () => {
  const dir = fresh();
  SCH.configureSchedule({ settle: 2, rotGrace: 0 });
  const v = SCH.visibility(SCH.sealOf(dir, "land/l9/old.txt"), "p2", 1);
  assert.equal(v.visible, true);
  assert.equal(v.why, "noseal");
  reset();
});

test("看不清就只有开头那一段，而且明说还要等几轮", () => {
  const long = "第一句是钩子。" + "后面还有很多话。".repeat(40);
  const peek = SCH.peekText(long);
  assert.equal(peek.length, SCH.PEEK_CHARS);
  assert.ok(long.length > peek.length, "长文必须真的被截断，否则这条断言什么都没测");
  const notice = SCH.sealedNotice(2);
  assert.match(notice, /还没传出去/);
  assert.match(notice, /还要 2 轮/);
  reset();
});

test("调度器幂等：同一轮跑两次，第二次没有到期事件", () => {
  const dir = fresh();
  let hits = 0;
  SCH.registerHandler("probe", () => { hits += 1; return { ok: true }; });
  SCH.appendPending(dir, { id: "e1", at: 4, kind: "probe" });
  assert.equal(SCH.dueEvents(dir, 3).length, 0, "还没到点就不该到期");
  const first = SCH.tickSchedule(dir, 4, SCH.handlers());
  assert.equal(first.length, 1);
  assert.equal(hits, 1);
  const second = SCH.tickSchedule(dir, 4, SCH.handlers());
  assert.equal(second.length, 0, "同轮重跑又触发一次 —— 世界会被算两遍");
  assert.equal(hits, 1);
  reset();
});

test("处理器失败不吞：这轮不标完成，下一轮还会再来", () => {
  const dir = fresh();
  let n = 0;
  SCH.registerHandler("boom", () => { n += 1; if (n === 1) throw new Error("这次没成"); return { ok: true }; });
  SCH.appendPending(dir, { id: "e2", at: 2, kind: "boom" });
  const a = SCH.tickSchedule(dir, 2, SCH.handlers());
  assert.equal(a.length, 1);
  assert.equal(a[0].ok, false);
  assert.equal(SCH.dueEvents(dir, 3).length, 1, "失败要留着重试，但不能悄悄算成功");
  const b = SCH.tickSchedule(dir, 3, SCH.handlers());
  assert.equal(b[0].ok, true);
  assert.equal(SCH.dueEvents(dir, 4).length, 0);
  reset();
});

test("到期顺序稳定：先按轮次，同轮按 id 字典序", () => {
  const dir = fresh();
  SCH.appendPending(dir, { id: "b2", at: 5, kind: "noop" });
  SCH.appendPending(dir, { id: "a1", at: 4, kind: "noop" });
  SCH.appendPending(dir, { id: "a2", at: 5, kind: "noop" });
  const due = SCH.dueEvents(dir, 9);
  assert.deepEqual(due.map((x) => x.id), ["a1", "a2", "b2"], "顺序不稳，重放就对不上账");
  reset();
});

test("还没传出去的那一份，被读了也不给作者进账", () => {
  const dir = fresh();
  SCH.configureSchedule({ settle: 2, rotGrace: 0 });
  LAND.ensureLand(dir);
  ensureAgent(dir, "wa"); ensureAgent(dir, "rd");
  const w = act(dir, "wa", "write", { path: REL, text: "一份要说很久的话" });
  assert.equal(w.ok, true);
  const seen = act(dir, "rd", "read", { path: REL });
  const d = seen.data || seen;
  assert.equal(d.text.indexOf("还没传出去") > 0, true, "读者应该看到「看不清」，而不是全文");
  assert.equal(Number((d.paid || {}).paid || 0), 0, "还没传出去就付钱，等于给空气定价");
  assert.match(String((d.paid || {}).reason || ""), /沉淀期未满/);
  reset();
});

test("到期之后：同一份看得见全文，作者进账", () => {
  const dir = fresh();
  SCH.configureSchedule({ settle: 2, rotGrace: 0 });
  LAND.ensureLand(dir);
  ensureAgent(dir, "wa2"); ensureAgent(dir, "rd2");
  const P = "land/l3/later.txt";
  act(dir, "wa2", "write", { path: P, text: "等到后来才有人读的东西" });
  const now = currentRound(dir);
  const seal = SCH.sealOf(dir, P);
  assert.ok(seal, "write 必须登记封条，否则沉淀期形同不存在");
  assert.equal(seal.visibleAt, now + 2);
  // 把落笔时间挪到过去，等价于「时间已经过去了」—— 不去动轮次，只动这一条封条。
  SCH.sealWrite(dir, P, "wa2", now - 5, 2);
  const seen = act(dir, "rd2", "read", { path: P });
  const d = seen.data || seen;
  assert.equal(d.text.indexOf("还没传出去"), -1, "到期了就该看见全文");
  assert.equal(Number((d.paid || {}).paid || 0), 1, "被读一次，作者进账 1 点");
  assert.equal((d.paid || {}).author, "wa2");
  reset();
});
