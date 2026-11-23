import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeWorld, ensureAgent, readVital, writeVital, loadMood, act } from "../lib/world.mjs";
import { ensureLand, claimLand, killAgent, nextTask, answerTask, readTask } from "../lib/land.mjs";
import * as MOOD from "../lib/mood.mjs";

function freshWorld() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "owta-mood-"));
  makeWorld(dir);
  loadMood(MOOD);
  ensureLand(dir);
  return dir;
}

function born(root, id, genes) {
  ensureAgent(root, id);
  const v = readVital(root, id);
  v.genes = { ...v.genes, ...genes };
  writeVital(root, id, v);
  MOOD.ensureMood(root, id);
  return v;
}

test("基线是出生时发下来的性情，不是 0.5", () => {
  const root = freshWorld();
  born(root, "ag0", { aggression: 0.9, caution: 0.2, curiosity: 0.8, loyalty: 0.4, greed: 0.7, patience: 0.3 });
  const m = MOOD.readMood(root, "ag0");
  assert.equal(m.base.aggression, 0.9);
  assert.equal(m.base.caution, 0.2);
  assert.equal(m.now.aggression, 0.9, "刚出生时此刻等于基线");
});

test("被抢了地：aggression 涨、caution 涨，而且记下是被什么撞的", () => {
  const root = freshWorld();
  born(root, "ag0", { aggression: 0.5, caution: 0.5 });
  born(root, "ag1", { aggression: 0.5, caution: 0.5 });
  assert.equal(claimLand(root, "ag1", "l1").ok, true);
  const blocked = claimLand(root, "ag0", "l1");
  assert.equal(blocked.ok, false);
  const m = MOOD.readMood(root, "ag0");
  assert.ok(m.now.aggression > m.base.aggression, "被挡的人应该更暴躁：现在 " + m.now.aggression + " 基线 " + m.base.aggression);
  assert.ok(m.now.caution > m.base.caution);
  assert.equal(m.trail.length, 1);
  assert.equal(m.trail[0].kind, "land-taken");
  assert.match(m.trail[0].why, /l1/);
  const winner = MOOD.readMood(root, "ag1");
  assert.equal(winner.now.aggression, 0.5, "赢了的人不该被撞");
});

test("什么都没发生的五轮：回到基线 ±0.05", () => {
  const root = freshWorld();
  born(root, "ag0", { aggression: 0.5 });
  MOOD.shock(root, "ag0", "land-taken", "被抢");
  const peak = MOOD.readMood(root, "ag0").now.aggression;
  assert.ok(peak > 0.55, "先得真的被撞起来：" + peak);
  for (let i = 1; i <= 5; i += 1) MOOD.decay(root, "ag0", i);
  const m = MOOD.readMood(root, "ag0");
  assert.ok(Math.abs(m.now.aggression - m.base.aggression) < 0.05, "五轮应该基本平复：" + m.now.aggression);
});

test("反复被撞不会饱和到 1：夹在 0.02..0.98", () => {
  const root = freshWorld();
  born(root, "ag0", { aggression: 0.5 });
  for (let i = 0; i < 20; i += 1) MOOD.shock(root, "ag0", "land-taken", "又抢");
  const m = MOOD.readMood(root, "ag0");
  assert.ok(m.now.aggression <= 0.98, "不能到 1：" + m.now.aggression);
  assert.ok(m.now.aggression >= 0.9, "但应该确实气到顶：" + m.now.aggression);
});

test("自己写的东西被人抹了：覆盖者被记一次 covered", () => {
  const root = freshWorld();
  born(root, "ag0", { aggression: 0.5, loyalty: 0.5 });
  born(root, "ag1", { aggression: 0.5, loyalty: 0.5 });
  act(root, "ag0", "write", { path: "note.md", text: "第一版" });
  const r = act(root, "ag1", "write", { path: "note.md", text: "我盖掉你的" });
  assert.equal(r.data.covered, true, "应该认出这是覆盖别人的字");
  assert.equal(r.data.prevWriter, "ag0");
  const m = MOOD.readMood(root, "ag1");
  assert.equal(m.trail[0].kind, "covered");
  assert.ok(m.now.loyalty < 0.5, "抹掉别人的字会让忠诚下落");
});

test("第一次写不算抹人：文件本来就空", () => {
  const root = freshWorld();
  born(root, "ag0", { aggression: 0.5 });
  const r = act(root, "ag0", "write", { path: "fresh.md", text: "我第一个" });
  assert.equal(r.data.covered, false);
});

test("继承了一块地：子代忠诚上升、贪心下降", () => {
  const root = freshWorld();
  born(root, "ag0", { loyalty: 0.5, greed: 0.5 });
  born(root, "kid", { loyalty: 0.5, greed: 0.5 });
  const kv = readVital(root, "kid");
  kv.parent = "ag0";
  kv.generation = 1;
  writeVital(root, "kid", kv);
  MOOD.ensureMood(root, "kid");
  claimLand(root, "ag0", "l2");
  killAgent(root, "ag0", "starved(3)");
  const m = MOOD.readMood(root, "kid");
  assert.ok(m.now.loyalty > m.base.loyalty, "继承了地应该更忠诚：" + m.now.loyalty);
  assert.ok(m.now.greed < m.base.greed);
  assert.ok(m.trail.some((t) => t.kind === "child-born"));
});

test("答错会让谨慎上升、耐心下降；答对反过来", () => {
  const root = freshWorld();
  born(root, "ag0", { caution: 0.5, patience: 0.5 });
  nextTask(root, 0);
  answerTask(root, "ag0", -99999);
  const wrong = MOOD.readMood(root, "ag0");
  assert.ok(wrong.now.caution > 0.5, "答错应该更谨慎");
  assert.ok(wrong.now.patience < 0.5, "答错应该更没耐心");
  const right = answerTask(root, "ag0", readTask(root).a);
  assert.notEqual(right.right, null, "答对时 answerTask 回显正确答案（答错回 null）");
  const after = MOOD.readMood(root, "ag0");
  assert.ok(after.now.caution < wrong.now.caution, "答对应该让谨慎回落：" + after.now.caution + " < " + wrong.now.caution);
  assert.ok(after.now.patience > wrong.now.patience, "答对应该更有耐心");
});

test("情绪值不许是脏浮点：0.7599999999999999 会一路写进墓碑和提示词", () => {
  const root = freshWorld();
  born(root, "ag0", { aggression: 0.5 });
  for (let i = 0; i < 7; i += 1) MOOD.shock(root, "ag0", "land-taken", "又抢");
  const m = MOOD.readMood(root, "ag0");
  const s = String(m.now.aggression);
  assert.ok(s.length <= 8, "数字要短：0.7599 而不是 " + s);
  assert.equal(Number(s), Number(Number(s).toFixed(4)));
});

test("没有这个人时读心返回 null，不抛", () => {
  const root = freshWorld();
  assert.equal(MOOD.readMood(root, "nobody-here"), null);
  assert.equal(MOOD.shock(root, "nobody-here", "land-taken"), null);
});

test("不认识的事件名：什么都不做，也不抛", () => {
  const root = freshWorld();
  born(root, "ag0", {});
  assert.equal(MOOD.shock(root, "ag0", "没有这种事件"), null);
});
