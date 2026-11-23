import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeWorld, ensureAgent, readVital, writeVital, readHistory, act, loadEconomy } from "../lib/world.mjs";
import * as ECON from "../lib/economy.mjs";

// 钱从哪来这一层的第一条规矩：作者的钱只能来自「别人真读了他的东西」。
// 所以每条断言都在问同一个问题 —— 这一笔钱，到底是凭什么进来的。

function freshWorld() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "owta-econ-"));
  makeWorld(dir);
  loadEconomy(ECON);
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

// 世界的骨架不许经 act 写（write-guard），但测试要造「账本里有一份带作者的文件」这种状态 ——
// 那是造世界，不是让个体越权，所以直接落盘。
function rawPen(root, rel, text) {
  const abs = path.join(root, "o", rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text, "utf8");
  return text;
}

test("读别人的东西：作者进账 1，读者不被扣钱", () => {
  const root = freshWorld();
  setRound(root, 1);
  const text = pen(root, "ag0", "notes/a.md", "一亩三分地，先落笔。");
  ensureAgent(root, "ag1");
  const before = readVital(root, "ag0").credits || 0;
  const r = ECON.payForRead(root, "ag1", "notes/a.md", text);
  assert.equal(r.paid, 1);
  assert.equal(r.author, "ag0");
  assert.equal(readVital(root, "ag0").credits, before + 1, "作者该涨");
  assert.equal(readVital(root, "ag1").credits || 0, 0, "读者不该被扣 —— 读不是花钱，读是给别人钱");
});

test("读自己的东西不给钱 —— 否则自己读自己就能印钞", () => {
  const root = freshWorld();
  setRound(root, 1);
  const text = pen(root, "ag0", "notes/self.md", "自言自语。");
  const r = ECON.payForRead(root, "ag0", "notes/self.md", text);
  assert.equal(r.paid, 0);
  assert.match(r.reason, /自己的/);
});

test("同一读者同一内容只付一次 —— 反复读同一份不能刷", () => {
  const root = freshWorld();
  setRound(root, 1);
  const text = pen(root, "ag0", "notes/b.md", "读一遍就够了。");
  ensureAgent(root, "ag1");
  assert.equal(ECON.payForRead(root, "ag1", "notes/b.md", text).paid, 1);
  assert.equal(ECON.payForRead(root, "ag1", "notes/b.md", text).paid, 0);
  assert.equal(readVital(root, "ag0").credits, 1);
});

test("作者改了内容，读者再读就该再付 —— 按路径去重会让改动白写", () => {
  const root = freshWorld();
  setRound(root, 1);
  const v1 = pen(root, "ag0", "notes/c.md", "第一版。");
  ensureAgent(root, "ag1");
  assert.equal(ECON.payForRead(root, "ag1", "notes/c.md", v1).paid, 1);
  const v2 = "第二版，多了点东西。";
  act(root, "ag0", "write", { path: "notes/c.md", text: v2 });
  assert.equal(ECON.payForRead(root, "ag1", "notes/c.md", v2).paid, 1, "内容变了就是新东西");
  assert.equal(readVital(root, "ag0").credits, 2);
});

test("一轮最多被读进账 3 次 —— 围读刷分要有上限", () => {
  const root = freshWorld();
  setRound(root, 1);
  const text = pen(root, "ag0", "notes/d.md", "被围读的那一份。");
  for (const who of ["ag1", "ag2", "ag3"]) ensureAgent(root, who);
  assert.equal(ECON.payForRead(root, "ag1", "notes/d.md", text).paid, 1);
  assert.equal(ECON.payForRead(root, "ag2", "notes/d.md", text).paid, 1);
  assert.equal(ECON.payForRead(root, "ag3", "notes/d.md", text).paid, 1);
  ensureAgent(root, "ag4");
  const r = ECON.payForRead(root, "ag4", "notes/d.md", text);
  assert.equal(r.paid, 0, "第 4 个读者该被拦");
  assert.match(r.reason, /围读|次/);
  assert.equal(readVital(root, "ag0").credits, 3);
});

test("换一轮又能收 —— 上限是按轮的，不是终身额度", () => {
  const root = freshWorld();
  setRound(root, 1);
  const text = pen(root, "ag0", "notes/e.md", "跨轮的那一份。");
  for (const who of ["ag1", "ag2", "ag3"]) ensureAgent(root, who);
  ECON.payForRead(root, "ag1", "notes/e.md", text);
  ECON.payForRead(root, "ag2", "notes/e.md", text);
  ECON.payForRead(root, "ag3", "notes/e.md", text);
  setRound(root, 2);
  ensureAgent(root, "ag4");
  assert.equal(ECON.payForRead(root, "ag4", "notes/e.md", text).paid, 1);
  assert.equal(readVital(root, "ag0").credits, 4);
});

test("没有作者的文件不付钱 —— 世界自己的东西不是谁写的", () => {
  const root = freshWorld();
  setRound(root, 1);
  fs.mkdirSync(path.join(root, "o", "loose"), { recursive: true });
  fs.writeFileSync(path.join(root, "o", "loose", "orphan.txt"), "没主的东西", "utf8");
  ensureAgent(root, "ag1");
  const r = ECON.payForRead(root, "ag1", "loose/orphan.txt", "没主的东西");
  assert.equal(r.paid, 0);
  assert.match(r.reason, /没有作者/);
});

test("真的 act read 会付钱，且账上留一条 creditTo", () => {
  const root = freshWorld();
  setRound(root, 1);
  pen(root, "ag0", "notes/f.md", "被真读一遍。");
  ensureAgent(root, "ag1");
  act(root, "ag1", "read", { path: "notes/f.md" });
  assert.equal(readVital(root, "ag0").credits, 1);
  const rows = readHistory(root).split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.action === "read");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].creditTo, "ag0", "账上得写清这笔钱给了谁");
  assert.equal(rows[0].paid, 1);
});

test("读账本和点开头文件不付钱 —— 世界的内部事务不算「被用过」", () => {
  const root = freshWorld();
  setRound(root, 1);
  ensureAgent(root, "ag0");
  rawPen(root, "ledger/r.md", "账本正文");
  rawPen(root, "notes/.hidden.md", "点开头的草稿");
  ensureAgent(root, "ag1");
  act(root, "ag1", "read", { path: "ledger/r.md" });
  act(root, "ag1", "read", { path: "notes/.hidden.md" });
  assert.equal(readVital(root, "ag0").credits || 0, 0, "账本和点开头文件不该触发付钱");
  const rows = readHistory(root).split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.action === "read");
  assert.equal(rows.length, 2, "读要留痕 —— 观测不到的动作用来下结论等于没有数据");
  assert.ok(rows.every((r) => !r.creditTo && (r.paid || 0) === 0), "但一分钱不给，也不挂 creditTo");
});

test("earningsOf 分得清谁给的钱、给了多少", () => {
  const root = freshWorld();
  setRound(root, 1);
  const a = pen(root, "ag0", "notes/g.md", "第一份。");
  const b = pen(root, "ag0", "notes/h.md", "第二份。");
  ensureAgent(root, "ag1");
  ensureAgent(root, "ag2");
  ECON.payForRead(root, "ag1", "notes/g.md", a);
  ECON.payForRead(root, "ag2", "notes/h.md", b);
  const e = ECON.earningsOf(root, "ag0");
  assert.equal(e.reads, 2);
  assert.equal(e.total, 2);
  assert.equal(e.from.ag1, 1);
  assert.equal(e.from.ag2, 1);
  assert.equal(ECON.earningsOf(root, "ag1").total, 0, "读者没有进账，只有作者有");
});

test("formatEarnings 两种状态都说得清 —— 没人读的时候不装作有钱", () => {
  const root = freshWorld();
  ensureAgent(root, "ag0");
  assert.match(ECON.formatEarnings(ECON.earningsOf(root, "ag0")), /没人/);
  setRound(root, 1);
  const t = pen(root, "ag0", "notes/i.md", "被读一次。");
  ensureAgent(root, "ag1");
  ECON.payForRead(root, "ag1", "notes/i.md", t);
  const s = ECON.formatEarnings(ECON.earningsOf(root, "ag0"));
  assert.match(s, /被读 1 次/);
  assert.match(s, /ag1/);
});
