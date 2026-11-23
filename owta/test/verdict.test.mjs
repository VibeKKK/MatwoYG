import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeWorld, ensureAgent, act, readVital, readHistory, recentWriters, loadEconomy, loadLand, loadMarket, loadBazaar, worldRoot } from "../lib/world.mjs";
import * as ECON from "../lib/economy.mjs";
import * as LAND from "../lib/land.mjs";
import * as MARKET from "../lib/market.mjs";
import * as BAZAAR from "../lib/bazaar.mjs";
import { worldSnapshot, buildPrompt } from "../lib/real-lane.mjs";

// 选项 D（2026-11-21）：把 settle 这个动作开给个体，但**不给它任何好处**。
// 每条断言都在问同一件事：票能不能真的投出去，以及世界有没有诚实地说「这票对你自己没用」。
// 先给动机就分不清是制度推的还是薅钱 —— 所以这一层的第一条就是「判人不给钱」。

function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "owta-verdict-"));
  makeWorld(dir);
  loadLand(LAND);
  loadMarket(MARKET);
  loadEconomy(ECON);
  loadBazaar(BAZAAR);
  LAND.ensureLand(dir);
  ensureAgent(dir, "ag0", {});
  ensureAgent(dir, "ag1", {});
  return dir;
}

function chain(dir) {
  return String(readHistory(dir) || "").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

test("个体能判别人：票进链，被judged 的信誉真的变了", () => {
  const dir = fresh();
  act(dir, "ag0", "write", { path: "board/a", text: "hello world" });
  const r = act(dir, "ag1", "settle", { id: "ag0", verdict: "pass", note: "读得懂" });
  assert.equal(r.exit, 0);
  assert.equal(r.data.ok, true);
  const rep = BAZAAR.reputationOf(dir, "ag0");
  assert.equal(rep.score, 1);
  assert.equal(rep.reviewed, true);
  const ev = chain(dir).filter((x) => x.action === "settle");
  assert.equal(ev.length, 1);
  assert.equal(ev[0].id, "ag0");
  assert.equal(ev[0].by, "ag1");
  assert.equal(ev[0].verdict, "pass");
  assert.equal(ev[0].note, "读得懂", "理由要落盘 —— 只留结论事后无法解释");
});

test("自己判自己：拒绝，而且根本不进链（记了但不算 = 让人以为发生过）", () => {
  const dir = fresh();
  act(dir, "ag0", "write", { path: "board/a", text: "x" });
  assert.throws(() => act(dir, "ag0", "settle", { id: "ag0", verdict: "pass" }), /自己不能给自己判/);
  assert.equal(chain(dir).filter((x) => x.action === "settle").length, 0);
  assert.equal(BAZAAR.reputationOf(dir, "ag0").reviewed, false);
});

test("判一个世界里没有的人：明确说没有，不是静默成功", () => {
  const dir = fresh();
  assert.throws(() => act(dir, "ag1", "settle", { id: "nobody", verdict: "pass" }), /没有 nobody 这个人/);
});

test("verdict 只有 pass / fail，没有「差不多」", () => {
  const dir = fresh();
  act(dir, "ag0", "write", { path: "board/a", text: "x" });
  assert.throws(() => act(dir, "ag1", "settle", { id: "ag0", verdict: "差不多" }), /pass 或 fail/);
  assert.throws(() => act(dir, "ag1", "settle", { id: "ag0" }), /pass 或 fail/);
});

test("A：判人这一轮给 1 点，且只给一次", () => {
  const dir = fresh();
  act(dir, "ag0", "write", { path: "board/a", text: "x" });
  act(dir, "ag0", "write", { path: "board/b", text: "y" });
  act(dir, "ag1", "write", { path: "board/c", text: "z" });
  const before = readVital(dir, "ag1").credits || 0;
  act(dir, "ag1", "settle", { id: "ag0", verdict: "pass" });
  assert.equal(readVital(dir, "ag1").credits || 0, before + 1, "验别人的东西该拿到 1 点");
  // 同一轮再判第二个：配额用完，不再发钱 —— 否则两个人能靠互判刷成银行
  act(dir, "ag2", "write", { path: "board/d", text: "w" });
  act(dir, "ag1", "settle", { id: "ag2", verdict: "pass" });
  assert.equal(readVital(dir, "ag1").credits || 0, before + 1, "一轮只有 1 点");
});

test("A：判一个最近什么都没写的人，不给钱（那不算验收）", () => {
  const dir = fresh();
  const before = readVital(dir, "ag1").credits || 0;
  act(dir, "ag1", "settle", { id: "ag0", verdict: "fail" });
  assert.equal(readVital(dir, "ag1").credits || 0, before);
});

test("A：不能靠连着判同一个人刷钱（上一轮判过他就不给）", () => {
  const dir = fresh();
  act(dir, "ag0", "write", { path: "board/a", text: "x" });
  act(dir, "ag1", "settle", { id: "ag0", verdict: "pass" });
  const after1 = readVital(dir, "ag1").credits || 0;
  act(dir, "ag0", "write", { path: "board/b", text: "y" }); // 下一轮他又写了
  act(dir, "ag1", "settle", { id: "ag0", verdict: "pass" });
  assert.equal(readVital(dir, "ag1").credits || 0, after1, "上一轮判的就是他，这一轮不算新验收");
});

test("候选是谁最近写过东西：不列候选等于没给这个动作", () => {
  const dir = fresh();
  act(dir, "ag0", "write", { path: "board/a", text: "hello" });
  act(dir, "ag1", "append", { path: "board/a", text: " more" });
  const ws = recentWriters(dir, 3);
  assert.deepEqual(ws.map((w) => w.who).sort(), ["ag0", "ag1"]);
  const mine = ws.find((w) => w.who === "ag0");
  assert.equal(mine.path, "board/a");
  assert.equal(mine.bytes, 5);
});

test("同一人同一份只留最后一次 —— 重写十遍，判的对象还是那一份", () => {
  const dir = fresh();
  for (let i = 0; i < 5; i += 1) act(dir, "ag0", "write", { path: "board/a", text: "v" + i });
  const ws = recentWriters(dir, 3).filter((w) => w.who === "ag0" && w.path === "board/a");
  assert.equal(ws.length, 1);
});

test("readHistory 是字符串：谁最近写过东西不能因为一行坏账整块判空", () => {
  const dir = fresh();
  act(dir, "ag0", "write", { path: "board/a", text: "hello" });
  const hp = path.join(worldRoot(dir), "ledger", "history.log");
  fs.appendFileSync(hp, "{这一行不是 JSON\n");
  const ws = recentWriters(dir, 3);
  assert.equal(ws.length, 1, "坏行要丢掉，不能让整张候选表变空");
});

test("提示词里必须写清判人的真实代价与来源（不写就是骗数据）", () => {
  const dir = fresh();
  act(dir, "ag0", "write", { path: "board/a", text: "hello" });
  const snap = worldSnapshot(dir, "ag1", 40);
  const p = buildPrompt(snap, {});
  assert.match(p, /settle/);
  // D 轮：判人零好处 → 零使用；A 轮把「每轮 1 点」写进去，但必须同时说清
  // 这钱是凭空发的、不是从被判者身上抢的，否则它会推成「判人＝抢人」而不敢判。
  assert.match(p, /判人每一轮给你 1 点/);
  assert.match(p, /不是从被判的人身上抢的/);
  assert.match(p, /ag0/, "候选要列进提示词，否则它不知道能判谁");
});

test("动作表里有 settle —— 没登记的动作等于不存在", () => {
  const raw = fs.readFileSync(new URL("../lib/real-lane.mjs", import.meta.url), "utf8");
  const line = raw.split("\n").find((l) => l.includes("const ACTIONS"));
  assert.ok(line && line.includes("'settle'"), "ACTIONS 里必须登记 settle");
});

test("没有产出也能判（判的是人，不是文件）", () => {
  const dir = fresh();
  const r = act(dir, "ag1", "settle", { id: "ag0", verdict: "fail", note: "根本没写东西" });
  assert.equal(r.exit, 0);
  assert.equal(BAZAAR.reputationOf(dir, "ag0").score, -1);
});
test("D2：别人的身价必须摆在明面上（看不见的分数不值得判）", () => {
  const dir = fresh();
  act(dir, "ag0", "write", { path: "board/a", text: "hello" });
  const snap = worldSnapshot(dir, "ag1", 40);
  assert.ok(snap.peers.some((p) => p.id === "ag0"), "别人的身价要出现在快照里");
  assert.ok(snap.me && typeof snap.me.price === "number", "自己的身价也要有");
  const p = buildPrompt(snap, {});
  assert.match(p, /别人现在的身价/);
  assert.match(p, /ag0 身价/);
});

test("D2：判过一次之后，被judged 那个人的身价要跟着变", () => {
  const dir = fresh();
  act(dir, "ag0", "write", { path: "board/a", text: "hello" });
  const before = worldSnapshot(dir, "ag1", 40).peers.find((x) => x.id === "ag0").price;
  act(dir, "ag1", "settle", { id: "ag0", verdict: "pass", note: "写清楚了" });
  const after = worldSnapshot(dir, "ag1", 40).peers.find((x) => x.id === "ag0");
  assert.equal(after.reputation, 1);
  assert.ok(after.price > before, "信誉×2 必须真的进身价，否则判人还是白判");
});
