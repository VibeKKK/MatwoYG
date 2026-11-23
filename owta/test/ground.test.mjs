import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeWorld, ensureAgent } from "../lib/world.mjs";
import * as GROUND from "../lib/ground.mjs";
import * as BAZAAR from "../lib/bazaar.mjs";

function freshWorld() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "owta-ground-"));
  makeWorld(dir);
  return dir;
}

test("链是链式的：第二条的 prev 等于第一条的 sig", () => {
  const r = freshWorld();
  const a = GROUND.append(r, { by: "ag0", t: "write", v: { path: "l1/a.md" } });
  const b = GROUND.append(r, { by: "ag0", t: "read", v: { path: "l1/a.md" } });
  assert.equal(b.prev, a.sig);
  assert.equal(b.seq, a.seq + 1);
});

test("串起来没有断，verify 一路对得上", () => {
  const r = freshWorld();
  for (let i = 0; i < 5; i += 1) GROUND.append(r, { by: "ag" + i, t: "note", v: { i } });
  const v = GROUND.verify(r);
  assert.equal(v.ok, true);
  assert.equal(v.n, 5);
});

test("空链也是自洽的（还没发生过事，不是坏事）", () => {
  const r = freshWorld();
  const v = GROUND.verify(r);
  assert.equal(v.ok, true);
  assert.equal(v.n, 0);
  assert.equal(GROUND.head(r).sig, GROUND.GENESIS);
});

test("改了一条的内容 → 断在它自己身上", () => {
  const r = freshWorld();
  GROUND.append(r, { by: "ag0", t: "write", v: { path: "l1/a.md" } });
  GROUND.append(r, { by: "ag0", t: "write", v: { path: "l1/b.md" } });
  const p = GROUND.chainPath(r);
  const rows = fs.readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  rows[1].v.path = "l1/FAKE.md";
  fs.writeFileSync(p, rows.map((x) => JSON.stringify(x)).join("\n") + "\n");
  const v = GROUND.verify(r);
  assert.equal(v.ok, false);
  assert.equal(v.brokenAt, 1);
  assert.match(v.reason, /签名|指纹/);
});

test("删掉中间一条 → 序号断，断点能指名", () => {
  const r = freshWorld();
  for (let i = 0; i < 3; i += 1) GROUND.append(r, { by: "ag0", t: "note", v: { i } });
  const p = GROUND.chainPath(r);
  const rows = fs.readFileSync(p, "utf8").split("\n").filter(Boolean);
  fs.writeFileSync(p, rows.filter((_, i) => i !== 1).join("\n") + "\n");
  const v = GROUND.verify(r);
  assert.equal(v.ok, false);
  assert.equal(v.brokenAt, 1);
});

test("从中间截断整条尾巴 —— 前面的仍然自洽（这是它诚实的地方：它不假装知道自己少了什么）", () => {
  const r = freshWorld();
  for (let i = 0; i < 4; i += 1) GROUND.append(r, { by: "ag0", t: "note", v: { i } });
  const p = GROUND.chainPath(r);
  const rows = fs.readFileSync(p, "utf8").split("\n").filter(Boolean);
  fs.writeFileSync(p, rows.slice(0, 2).join("\n") + "\n");
  assert.equal(GROUND.verify(r).ok, true);
  assert.equal(GROUND.readChain(r).length, 2);
});

test("坏的 JSON 行不会让整个账本炸，但会判断", () => {
  const r = freshWorld();
  GROUND.append(r, { by: "ag0", t: "note", v: { i: 1 } });
  fs.appendFileSync(GROUND.chainPath(r), "{不是 json}\n");
  const v = GROUND.verify(r);
  assert.equal(v.ok, false);
  assert.equal(v.brokenAt, 1);
});

test("meter 从链上数，不靠缓存", () => {
  const r = freshWorld();
  GROUND.append(r, { by: "ag0", t: "write", v: {} });
  GROUND.append(r, { by: "ag0", t: "write", v: {} });
  GROUND.append(r, { by: "ag1", t: "write", v: {} });
  assert.equal(GROUND.meter(r, "ag0", "write"), 2);
  assert.equal(GROUND.meter(r, "ag1", "write"), 1);
  assert.equal(GROUND.meter(r, null, "write"), 3);
});

test("tally 按事件类型分组", () => {
  const r = freshWorld();
  GROUND.append(r, { by: "ag0", t: "write", v: {} });
  GROUND.append(r, { by: "ag0", t: "read", v: {} });
  GROUND.append(r, { by: "ag0", t: "read", v: {} });
  assert.deepEqual(GROUND.tally(r, "ag0"), { write: 1, read: 2 });
});

test("sig 是确定的：同样的字段重算得到同一个值", () => {
  const r = freshWorld();
  const e = GROUND.append(r, { by: "ag0", t: "note", v: { a: 1 } });
  const again = GROUND.verify(r);
  assert.equal(again.ok, true, "同一个文件重算必须稳定，否则 verify 就是随机数");
  assert.equal(e.sig.length, 64);
});

test("自己不能给自己判 —— 不进链，当没发生", () => {
  const r = freshWorld();
  const s = BAZAAR.settle(r, { id: "ag0", verdict: "pass", by: "ag0" });
  assert.equal(s.ok, false);
  assert.equal(GROUND.readChain(r).length, 0, "被拒的结算一条链都不该留");
});

test("没写评审者也不算验收", () => {
  const r = freshWorld();
  assert.equal(BAZAAR.settle(r, { id: "ag0", verdict: "pass" }).ok, false);
  assert.equal(GROUND.readChain(r).length, 0);
});

test("verdict 只认 pass / fail，没有「差不多」", () => {
  const r = freshWorld();
  assert.equal(BAZAAR.settle(r, { id: "ag0", verdict: "差不多", by: "ag1" }).ok, false);
  assert.equal(GROUND.readChain(r).length, 0);
});

test("信誉 = 别人判过的一切之和，自己算不出来", () => {
  const r = freshWorld();
  BAZAAR.settle(r, { id: "ag0", verdict: "pass", by: "ag1" });
  BAZAAR.settle(r, { id: "ag0", verdict: "pass", by: "ag2" });
  BAZAAR.settle(r, { id: "ag0", verdict: "fail", by: "ag3" });
  const rep = BAZAAR.reputationOf(r, "ag0");
  assert.equal(rep.score, 1);
  assert.equal(rep.reviews, 3);
  assert.equal(rep.reviewed, true);
});

test("没人判过是 0，不是及格 —— 这两件事在制度上必须分开", () => {
  const r = freshWorld();
  const rep = BAZAAR.reputationOf(r, "ag0");
  assert.equal(rep.score, 0);
  assert.equal(rep.reviewed, false);
  assert.match(BAZAAR.formatReputation(rep), /没人背书/);
});

test("继承人拿到父母信誉的 0.8 倍，父母的不减", () => {
  const r = freshWorld();
  BAZAAR.settle(r, { id: "p0", verdict: "pass", by: "x" });
  BAZAAR.settle(r, { id: "p0", verdict: "pass", by: "y" });
  BAZAAR.settle(r, { id: "p0", verdict: "pass", by: "z" });
  BAZAAR.settle(r, { id: "p0", verdict: "pass", by: "w" });
  BAZAAR.settle(r, { id: "p0", verdict: "pass", by: "v" });
  const inh = BAZAAR.inherit(r, "p0", "c0");
  assert.equal(inh.inherited, 4);
  assert.equal(BAZAAR.reputationOf(r, "p0").score, 5, "继承不是转账，父母的信誉不减");
});

test("判别人也算一种信誉：fairness 数得出他判过几个", () => {
  const r = freshWorld();
  BAZAAR.settle(r, { id: "ag0", verdict: "pass", by: "judge" });
  BAZAAR.settle(r, { id: "ag1", verdict: "fail", by: "judge" });
  const f = BAZAAR.fairnessOf(r, "judge");
  assert.equal(f.judged, 2);
  assert.equal(f.pass, 1);
  assert.equal(f.fail, 1);
});

test("身价公式：信誉×2 + 产出×0.5 + 现金", () => {
  const r = freshWorld();
  BAZAAR.settle(r, { id: "ag0", verdict: "pass", by: "j" });
  GROUND.append(r, { by: "ag0", t: "write", v: {} });
  GROUND.append(r, { by: "ag0", t: "write", v: {} });
  const p = BAZAAR.priceOf(r, "ag0", 3);
  assert.equal(p.reputation, 1);
  assert.equal(p.produced, 2);
  assert.equal(p.price, 1 * 2 + 2 * 0.5 + 3);
});