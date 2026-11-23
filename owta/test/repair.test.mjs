import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ensureLand } from "../lib/land.mjs";
import { repairWorld, formatRepair } from "../lib/repair.mjs";

function freshWorld() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "owta-repair-"));
  ensureLand(dir);
  return dir;
}

function landDir(root, slot) { return path.join(root, "o", "land", slot); }

test("地力副本和真实字节不符：以文件系统为准修回来", () => {
  const root = freshWorld();
  fs.writeFileSync(path.join(landDir(root, "l1"), "note.md"), "0123456789", "utf8");
  const r = repairWorld(root, { dry: false });
  const hit = r.fixed.find((f) => f.what === "land-l1-used");
  assert.ok(hit, "应该发现地力不符：" + JSON.stringify(r.fixed));
  assert.equal(hit.before, 0);
  assert.equal(hit.after, 10);
  const now = Number(fs.readFileSync(path.join(landDir(root, "l1"), ".used"), "utf8"));
  assert.equal(now, 10, ".used 应该被改成真实字节数");
});

test("dry 只看不改：一个字节都不动", () => {
  const root = freshWorld();
  fs.writeFileSync(path.join(landDir(root, "l2"), "x.md"), "abcd", "utf8");
  const r = repairWorld(root, { dry: true });
  assert.ok(r.fixed.length > 0, "dry 也要报出会发现什么");
  const used = Number(fs.readFileSync(path.join(landDir(root, "l2"), ".used"), "utf8"));
  assert.equal(used, 0, "dry 模式不许改动磁盘");
});

test("上一轮没清的票：废票清掉，本轮的票留着", () => {
  const root = freshWorld();
  fs.mkdirSync(path.join(root, ".swarm"), { recursive: true });
  fs.writeFileSync(path.join(root, ".swarm", "slots.json"), JSON.stringify({
    tickets: [
      { id: "t1", agent: "ag0", lane: "codebuddy", round: 3 },
      { id: "t2", agent: "ag1", lane: "codebuddy", round: 4 },
    ],
    round: 4, seq: 2, history: [],
  }), "utf8");
  const r = repairWorld(root, { dry: false });
  const hit = r.fixed.find((f) => f.what === "swarm-stale-tickets");
  assert.ok(hit, "应该发现一张上一轮的票");
  assert.equal(hit.before, 1);
  const s = JSON.parse(fs.readFileSync(path.join(root, ".swarm", "slots.json"), "utf8"));
  assert.equal(s.tickets.length, 1);
  assert.equal(s.tickets[0].id, "t2", "本轮的票必须还在");
});

test("地主已经不在人世：地回公池", () => {
  const root = freshWorld();
  fs.writeFileSync(path.join(landDir(root, "l3"), ".owner"), "ghost", "utf8");
  const r = repairWorld(root, { dry: false });
  const hit = r.fixed.find((f) => f.what === "land-l3-owner");
  assert.ok(hit, "应该发现一个不存在的地主");
  assert.equal(hit.before, "ghost");
  assert.equal(fs.existsSync(path.join(landDir(root, "l3"), ".owner")), false);
});

test("活着的地主不许被清", () => {
  const root = freshWorld();
  const agentDir = path.join(root, "o", "agents", "ag9");
  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(path.join(agentDir, "vital.json"), JSON.stringify({ id: "ag9", status: "alive" }), "utf8");
  fs.writeFileSync(path.join(landDir(root, "l4"), ".owner"), "ag9", "utf8");
  const r = repairWorld(root, { dry: false });
  assert.equal(r.fixed.some((f) => f.what === "land-l4-owner"), false);
  assert.equal(fs.readFileSync(path.join(landDir(root, "l4"), ".owner"), "utf8"), "ag9");
});

test("干净的世界：什么都不改，也不崩", () => {
  const root = freshWorld();
  const r = repairWorld(root, { dry: false });
  assert.equal(r.ok, true);
  assert.equal(r.changed, 0);
  assert.match(formatRepair(r), /没有需要修的东西/);
});
