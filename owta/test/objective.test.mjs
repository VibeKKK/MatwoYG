import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeWorld, ensureAgent, readVital, writeVital, act, loadEconomy } from "../lib/world.mjs";
import * as ECON from "../lib/economy.mjs";
import * as MIND from "../lib/mind.mjs";
import * as OBJ from "../lib/objective.mjs";

// 「人的一句要求」怎么变成世界的结算公式。
// 每条断言都在问同一件事：改一个定律，个体的账会不会跟着变 —— 而不是提示词有没有多一句话。

function freshWorld() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "owta-laws-"));
  makeWorld(dir);
  loadEconomy(ECON);
  OBJ.resetLaws();
  return dir;
}

function setRound(root, n) {
  const f = path.join(root, "o", "land", ".task.json");
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify({ round: n }), "utf8");
}

function pen(root, id, rel, text) {
  ensureAgent(root, id);
  act(root, id, "write", { path: rel, text });
  return text;
}

test.after(() => { OBJ.resetLaws(); });

test("不装定律 = 全默认，报告里一行都不列", () => {
  OBJ.resetLaws();
  const l = OBJ.currentLaws();
  assert.equal(l.readPays, true);
  assert.equal(l.authorMustRead, false);
  assert.equal(OBJ.changedLaws(l).length, 0, "没改过的定律不该出现在报告里，噪声会盖住真改动");
});

test("拼错一个定律名就硬失败，并列出白名单", () => {
  assert.throws(() => OBJ.validateLaws({ readPay: true }),
    (e) => /不认识的定律/.test(e.message) && /readPay/.test(e.message) && /readPays/.test(e.message),
    "拼错的定律静默失效，是最贵的一种 bug —— 人以为定律生效了");
});

test("类型不对就拦：布尔定律传数字、数字定律传字符串都要报错", () => {
  assert.throws(() => OBJ.validateLaws({ readPays: 1 }), /readPays 必须是/);
  assert.throws(() => OBJ.validateLaws({ quota: "2" }), /quota 必须是非负数字/);
  assert.throws(() => OBJ.validateLaws({ quota: -1 }), /quota 必须是非负数字/);
});

test("定律互相抵消要拦在门口（硬规矩①）", () => {
  assert.throws(() => OBJ.validateLaws({ readPays: false, authorMustRead: true }), /互相抵消|等于「谁都不该拿钱」/);
  assert.throws(() => OBJ.validateLaws({ settle: 3, rotGrace: 3 }), /还没显影就已经烂了/);
  assert.throws(() => OBJ.validateLaws({ paybackBlind: 6, paybackInformed: 4 }), /情报变成负资产/);
});

test("定律文件：读进来、装上、报告只列改过的那几条", () => {
  const dir = freshWorld();
  const f = path.join(dir, "laws.json");
  fs.writeFileSync(f, JSON.stringify({ name: "先读再写", why: "别喊话，改公式", laws: { authorMustRead: true, settle: 2, rotGrace: 4 } }), "utf8");
  const o = OBJ.loadObjective(f);
  const l = OBJ.applyObjective(o);
  assert.equal(OBJ.activeName(), "先读再写");
  assert.equal(l.authorMustRead, true);
  assert.equal(l.settle, 2);
  const changed = OBJ.changedLaws(l).map((x) => x.key).sort();
  assert.deepEqual(changed, ["authorMustRead", "rotGrace", "settle"], "只列改过的三条");
  assert.match(OBJ.formatLaws(o), /先读再写/);
  OBJ.resetLaws();
  assert.equal(OBJ.currentLaws().authorMustRead, false);
});

test("authorMustRead：作者没读过别人的东西，他的字被读也不计价 —— 而且要留档", () => {
  const root = freshWorld();
  OBJ.applyObjective({ name: "先读再写", laws: { authorMustRead: true } });
  setRound(root, 1);
  const text = pen(root, "ag0", "notes/a.md", "我没读过任何人的东西。");
  ensureAgent(root, "ag1");
  const r = ECON.payForRead(root, "ag1", "notes/a.md", text);
  assert.equal(r.paid, 0);
  assert.match(r.reason, /先读再写/);
  const earned = ECON.earningsOf(root, "ag0");
  assert.equal(earned.total, 0);
  assert.equal(earned.blocked.length, 1, "被挡住也要记档 —— 结果看得见，它才推得出该干嘛（硬规矩②）");
  assert.match(earned.blocked[0].reason, /先读再写/);
  assert.match(ECON.formatEarnings(earned), /被读过但没进账|被读过一分没进|被读过.*没进/);
});

test("入场券只收一次：读过别人的东西之后，同样的作者就被付钱了", () => {
  const root = freshWorld();
  OBJ.applyObjective({ name: "先读再写", laws: { authorMustRead: true } });
  setRound(root, 1);
  const other = pen(root, "ag2", "notes/other.md", "别人写的东西。");
  const mine = pen(root, "ag0", "notes/a.md", "我先读了一次再来写。");
  ensureAgent(root, "ag1");
  assert.equal(ECON.authorHasRead(root, "ag0"), false);
  act(root, "ag0", "read", { path: "notes/other.md" });
  assert.equal(ECON.authorHasRead(root, "ag0"), true, "读过别人的作品才算 —— 读账本、读自己的都不算");
  const r = ECON.payForRead(root, "ag1", "notes/a.md", mine);
  assert.equal(r.paid, 1);
  const v = readVital(root, "ag0");
  assert.equal(Number(v.credits) || 0, 1);
});

test("读账本不算「读过别人的东西」—— 一本谁都能读的总账不产生信息差", () => {
  const root = freshWorld();
  setRound(root, 1);
  pen(root, "ag0", "notes/a.md", "先垫一点东西让账本有内容。");
  act(root, "ag0", "read", { path: "ledger/history.log" });
  assert.equal(ECON.authorHasRead(root, "ag0"), false, "读账本不算读过别人的作品");
});

test("readPays=false：这条世界不按被读付钱，谁都不进账", () => {
  const root = freshWorld();
  OBJ.applyObjective({ name: "不靠读付钱", laws: { readPays: false } });
  setRound(root, 1);
  const text = pen(root, "ag0", "notes/a.md", "写了也没人给钱。");
  ensureAgent(root, "ag1");
  const r = ECON.payForRead(root, "ag1", "notes/a.md", text);
  assert.equal(r.paid, 0);
  assert.match(r.reason, /readPays=false/);
  assert.equal(Number(readVital(root, "ag0").credits) || 0, 0);
});

test("赔率也是定律的档位：调 paybackInformed，下注时就按新条款记", () => {
  const root = freshWorld();
  OBJ.applyObjective({ name: "让读更值钱", laws: { paybackInformed: 10 } });
  setRound(root, 1);
  ensureAgent(root, "ag0");
  ensureAgent(root, "ag1");
  const v = readVital(root, "ag0");
  v.credits = 5;
  writeVital(root, "ag0", v);
  const r = MIND.place(root, "ag0", "ag1", "write", 1, { readEvidence: true });
  assert.equal(r.payout, 10, "读过再押的赔率该跟着定律走");
  const blind = MIND.place(root, "ag0", "ag1", "write", 1, {});
  assert.equal(blind.payout, 2, "没读过还是 1:1");
});

test("定律文件坏了要报清楚：读不到 / 不是 JSON / 不是对象", () => {
  assert.throws(() => OBJ.loadObjective(path.join(os.tmpdir(), "owta-no-such-laws.json")), /读不到定律文件/);
  const dir = freshWorld();
  const bad = path.join(dir, "bad.json");
  fs.writeFileSync(bad, "{ nope", "utf8");
  assert.throws(() => OBJ.loadObjective(bad), /不是合法 JSON/);
  assert.throws(() => OBJ.validateLaws([1, 2]), /laws 必须是对象/);
});