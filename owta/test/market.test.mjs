import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeWorld, ensureAgent, readVital, writeVital, readHistory, act, loadMarket, currentRound } from "../lib/world.mjs";
import * as MARKET from "../lib/market.mjs";
import { EXIT } from "../lib/cli-spec.mjs";

function freshWorld() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "owta-market-"));
  makeWorld(dir);
  loadMarket(MARKET);
  return dir;
}

function born(root, id, credits, misses) {
  ensureAgent(root, id);
  const v = readVital(root, id);
  v.credits = credits || 0;
  v.misses = misses || 0;
  writeVital(root, id, v);
  return v;
}

test("价格是递增的：1 → 2 → 4 → 8，不是平价", () => {
  assert.deepEqual([0, 1, 2, 3, 4].map(MARKET.priceOf), [1, 2, 4, 8, 16]);
  assert.equal(MARKET.priceOf(-3), 1, "负数当下标不该算出分数价");
  assert.equal(MARKET.priceOf("x"), 1, "NaN 不该算出 NaN 价");
});

test("买得起：扣钱、清记过、涨价一次", () => {
  const root = freshWorld();
  born(root, "ag0", 1, 2);
  const r = MARKET.buy(root, "ag0", "life");
  assert.equal(r.ok, true);
  assert.equal(r.paid, 1);
  assert.equal(r.creditsLeft, 0);
  assert.equal(r.missesBefore, 2, "得记下买之前欠了几次，否则看不出这一笔干了什么");
  assert.equal(r.misses, 0);
  assert.equal(r.next, 2, "下一次更贵");
  const v = readVital(root, "ag0");
  assert.equal(v.credits, 0);
  assert.equal(v.misses, 0);
  assert.equal(v.bought.life, 1);
});

test("买不起：被拒，而且点名这是第几次买 —— 只说「钱不够」等于没说", () => {
  const root = freshWorld();
  born(root, "ag0", 1, 0);
  MARKET.buy(root, "ag0", "life");
  const r = MARKET.buy(root, "ag0", "life");
  assert.equal(r.ok, false);
  assert.equal(r.exit, EXIT.REFUSED);
  assert.match(r.reason, /第 2 次买/, "被拒时必须说清这是第几次，否则个体不知道要攒多少");
  assert.match(r.reason, /2 点/);
  const v = readVital(root, "ag0");
  assert.equal(v.credits, 0, "被拒不许扣钱（他已经把第一次的 1 点花掉了，仍然只剩 0）");
  assert.equal(v.bought.life, 1, "被拒不许把购买次数算进去，否则下一次莫名更贵");
});

test("死人买不回命：钱得在还活着的时候花", () => {
  const root = freshWorld();
  const v0 = born(root, "ag0", 99, 3);
  v0.status = "dead";
  writeVital(root, "ag0", v0);
  const r = MARKET.buy(root, "ag0", "life");
  assert.equal(r.ok, false);
  assert.equal(r.exit, EXIT.REFUSED);
  assert.match(r.reason, /死人/);
});

test("世界不认识你：不许凭空买", () => {
  const root = freshWorld();
  const r = MARKET.buy(root, "ghost", "life");
  assert.equal(r.ok, false);
  assert.equal(r.exit, EXIT.REFUSED);
});

test("只卖 life，别的一律 exit 2（是用法错，不是世界拒绝）", () => {
  const root = freshWorld();
  born(root, "ag0", 99, 0);
  const r = MARKET.buy(root, "ag0", "land");
  assert.equal(r.ok, false);
  assert.equal(r.exit, EXIT.USAGE);
  assert.match(r.reason, /只卖 life/);
});

test("走 act 时世界必须记账 —— 不记账的买卖等于没发生", () => {
  const root = freshWorld();
  born(root, "ag0", 4, 2);
  const r = act(root, "ag0", "buy", { what: "life" });
  assert.equal(r.ok, true);
  const rows = String(readHistory(root) || "")
    .split(String.fromCharCode(10)).filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter((x) => x && x.action === "buy");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].by, "ag0");
  assert.equal(rows[0].price, 1);
  assert.equal(rows[0].nth, 1);
  assert.equal(rows[0].creditsLeft, 3);
});

test("act 被拒时抛的是世界错误，不是静默返回 ok:false", () => {
  const root = freshWorld();
  born(root, "ag0", 0, 0);
  assert.throws(() => act(root, "ag0", "buy", { what: "life" }), /要 1 点/);
});

test("买命不许把 misses 买成负数，也不许顺手改性格", () => {
  const root = freshWorld();
  const v0 = born(root, "ag0", 1, 0);
  const genesBefore = Object.assign({}, v0.genes);
  MARKET.buy(root, "ag0", "life");
  const v = readVital(root, "ag0");
  assert.equal(v.misses, 0);
  assert.deepEqual(v.genes, genesBefore, "钱能买命，不能买性格");
});

test("价格算的是这个人自己买过几次，不是全场总次数", () => {
  const root = freshWorld();
  born(root, "ag0", 1, 0);
  born(root, "ag1", 1, 0);
  assert.equal(MARKET.nextPrice(root, "ag0", "life"), 1);
  MARKET.buy(root, "ag0", "life");
  assert.equal(MARKET.nextPrice(root, "ag0", "life"), 2);
  assert.equal(MARKET.nextPrice(root, "ag1", "life"), 1, "别人买贵了不该连累我");
});