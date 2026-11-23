import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeWorld, ensureAgent, readVital, writeVital, loadMood, currentRound } from "../lib/world.mjs";
import { ensureLand, claimLand, claimForce, landState } from "../lib/land.mjs";
import * as MOOD from "../lib/mood.mjs";

function freshWorld() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "owta-force-"));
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
}

function ownerFileOf(root, slot) { return path.join(root, "o", "land", slot, ".owner"); }

test("抢一块没人的地：就是圈地，不用骰子", () => {
  const root = freshWorld();
  born(root, "ag0", {});
  const r = claimForce(root, "ag0", "l1");
  assert.equal(r.ok, true);
  assert.equal(r.won, undefined, "空地不该走对抗流程");
  assert.equal(fs.readFileSync(ownerFileOf(root, "l1"), "utf8"), "ag0");
});

test("抢自己的地：直接拒绝，不掷骰", () => {
  const root = freshWorld();
  born(root, "ag0", {});
  claimLand(root, "ag0", "l1");
  const r = claimForce(root, "ag0", "l1");
  assert.equal(r.ok, false);
  assert.match(r.reason, /本来就是你的/);
});

test("骰子可复算：同样的 (地,轮次,谁抢,谁的地) 必得同样的点数", () => {
  const root = freshWorld();
  born(root, "ag0", { aggression: 0.5, greed: 0.5 });
  born(root, "ag1", { caution: 0.5, patience: 0.5 });
  claimLand(root, "ag1", "l1");
  const round = currentRound(root);
  const r = claimForce(root, "ag0", "l1");
  const manual = parseInt(crypto.createHash("sha256").update("l1|" + round + "|ag0|ag1", "utf8").digest("hex").slice(0, 13), 16) / Math.pow(16, 13);
  assert.equal(r.roll, Number(manual.toFixed(4)), "骰子必须能从世界外的同一份输入重算出来");
});

test("抢赢了：地易主，原主被记一次 land-lost", () => {
  const root = freshWorld();
  // 让抢的人必赢：把骰子逼到极小的一侧没法直接控制，所以造两次，取赢的那次验。
  born(root, "ag0", { aggression: 0.98, greed: 0.98 });
  born(root, "ag1", { caution: 0.02, patience: 0.02 });
  claimLand(root, "ag1", "l1");
  // p 约 0.98，理论上一次就该赢；但骰子绑轮次，换个轮次就换个点数。
  // 连试 30 轮才认输 —— 30 连不中的概率是 0.02^30，可以当不存在。
  let won = null;
  for (let i = 0; i < 30 && !won; i += 1) {
    const r = claimForce(root, "ag0", "l1");
    assert.ok(r.p > 0.9, "极端性格下胜率该接近上限：" + r.p);
    if (r.won) won = r;
    else fs.writeFileSync(path.join(root, ".swarm", "slots.json"), JSON.stringify({ tickets: [], round: i + 1, seq: 0, history: [] }), "utf8");
  }
  assert.ok(won, "p=0.98 连抢 30 轮全输是不可接受的");
  assert.equal(fs.readFileSync(ownerFileOf(root, "l1"), "utf8"), "ag0", "赢了地就该易主");
  const m = MOOD.readMood(root, "ag1");
  assert.ok(m.trail.some((t) => t.kind === "land-lost"), "被抢的人必须留下 land-lost 的痕迹");
});

test("抢输了：记一次过，而且自己被撞得暴躁", () => {
  const root = freshWorld();
  born(root, "ag0", { aggression: 0.02, greed: 0.02 });
  born(root, "ag1", { caution: 0.98, patience: 0.98 });
  claimLand(root, "ag1", "l1");
  const r = claimForce(root, "ag0", "l1");
  assert.ok(r.p < 0.1, "极端性格下胜率该接近下限：" + r.p);
  assert.equal(r.won, false);
  assert.equal(readVital(root, "ag0").misses, 1, "抢输了要付代价");
  const m = MOOD.readMood(root, "ag0");
  assert.ok(m.now.aggression > m.base.aggression);
  assert.equal(fs.readFileSync(ownerFileOf(root, "l1"), "utf8"), "ag1", "输了地不动");
});

test("连续抢输两次：触发快饿死的那次冲击", () => {
  const root = freshWorld();
  born(root, "ag0", { aggression: 0.02, greed: 0.02 });
  born(root, "ag1", { caution: 0.98, patience: 0.98 });
  claimLand(root, "ag1", "l1");
  claimForce(root, "ag0", "l1");
  claimForce(root, "ag0", "l1");
  const m = MOOD.readMood(root, "ag0");
  assert.equal(readVital(root, "ag0").misses, 2);
  assert.ok(m.trail.some((t) => t.kind === "starving"), "两次记过必须触发饥饿冲击");
});

test("性子接进了物理：暴躁贪心的人抢谨慎耐心的人，胜率明显高过一半", () => {
  const root = freshWorld();
  born(root, "atk", { aggression: 0.98, greed: 0.98 });
  born(root, "def", { caution: 0.02, patience: 0.02 });
  claimLand(root, "def", "l1");
  let wins = 0;
  const N = 100;
  for (let i = 0; i < N; i += 1) {
    const r = claimForce(root, "atk", "l1");
    if (r.won) { wins += 1; fs.writeFileSync(ownerFileOf(root, "l1"), "def", "utf8"); }
    // 换一轮：骰子绑轮次，否则同一对永远同一个点数
    const v = readVital(root, "atk");
    void v;
    fs.writeFileSync(path.join(root, ".swarm", "slots.json"), JSON.stringify({ tickets: [], round: i + 1, seq: 0, history: [] }), "utf8");
  }
  const rate = wins / N;
  assert.ok(rate > 0.85, "极端优势方胜率该接近上限，实测 " + rate);
});

test("CLI 层：--force 真的传到了动作里（声明了开关却没人读，就是假契约）", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "owta-force-cli-"));
  const entry = fileURLToPath(new URL("../owta.mjs", import.meta.url));
  const run = (args) => spawnSync(process.execPath, [entry, ...args], {
    cwd: root,
    env: { ...process.env, OWTA_ROOT: root },
    encoding: "utf8",
  });
  run(["born", "a", "--genes", "aggression=0.98,greed=0.98"]);
  run(["born", "b", "--genes", "caution=0.02,patience=0.02"]);
  const claimed = run(["claim", "l1", "--agent", "b"]);
  assert.equal(claimed.status, 0, "先把地占上：" + claimed.stderr);
  let won = null;
  for (let i = 0; i < 30 && !won; i += 1) {
    const r = run(["claim", "l1", "--force", "--agent", "a", "--json"]);
    let j = null;
    try { j = JSON.parse(r.stdout); } catch { j = null; }
    assert.ok(j, "CLI 必须吐 JSON：" + r.stdout + r.stderr);
    if (j.won) won = j;
    else fs.writeFileSync(path.join(root, ".swarm", "slots.json"), JSON.stringify({ tickets: [], round: i + 1, seq: 0, history: [] }), "utf8");
  }
  assert.ok(won, "--force 没传到 act 就会永远报「已经是 b 的了」");
  assert.equal(won.from, "b");
  assert.ok(won.p > 0.9);
});
