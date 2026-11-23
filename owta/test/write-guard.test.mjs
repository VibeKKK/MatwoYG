import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeWorld, ensureAgent, loadLand, worldRoot, act, readHistory, assertWritable } from "../lib/world.mjs";
import * as LAND from "../lib/land.mjs";

// settle-9 发现的洞：个体能 write 到 `ledger/history.log` 或 `agents/*/vital.json`。
// 那不是「作弊」，那是**被判的人自己改写判决书** —— 世界的真值当场可被篡改。
// 只拦骨架，不拦自发性：`index/世界第一天.md` 这种自建公共区必须仍然放行。

function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "owta-guard-"));
  makeWorld(dir);
  loadLand(LAND);
  LAND.ensureLand(dir);
  ensureAgent(dir, "ag0", {});
  return dir;
}

const refuseRe = /世界的骨架|不是地/;

test("不许改写账本：write 到 ledger/history.log 被拒", () => {
  const dir = fresh();
  const before = readHistory(dir);
  assert.throws(() => act(dir, "ag0", "write", { path: "ledger/history.log", text: "假的" }), refuseRe);
  assert.equal(readHistory(dir), before, "被拒之后账本一个字都不能动");
});

test("不许改身份：write/delete 到 agents/*/vital.json 被拒", () => {
  const dir = fresh();
  assert.throws(() => act(dir, "ag0", "write", { path: "agents/ag0/vital.json", text: "{\"credits\":999}" }), refuseRe);
  assert.throws(() => act(dir, "ag0", "delete", { path: "agents/ag1/vital.json" }), refuseRe);
});

test("不许改世界的表：沉淀表 / 名额 / 地力计数 全拦", () => {
  const dir = fresh();
  assert.throws(() => act(dir, "ag0", "write", { path: "world/.sealed.json", text: "{}" }), refuseRe);
  assert.throws(() => act(dir, "ag0", "write", { path: "world/quota.json", text: "{}" }), refuseRe);
  assert.throws(() => act(dir, "ag0", "append", { path: "world/.public-used", text: "0" }), refuseRe);
  assert.throws(() => act(dir, "ag0", "wipe", { path: "ledger/history.log" }), refuseRe);
});

test("copy 的终点也拦（起点可以读，终点不能落在骨架里）", () => {
  const dir = fresh();
  act(dir, "ag0", "write", { path: "world/note.md", text: "正文" });
  assert.throws(() => act(dir, "ag0", "copy", { src: "world/note.md", dst: "ledger/history.log" }), refuseRe);
});

test("自建公共区放行：index/ 这种顶层目录是真实行为，不是漏洞", () => {
  const dir = fresh();
  const r = act(dir, "ag0", "write", { path: "index/世界第一天.md", text: "# 索引\n世界 6 块地。" });
  assert.equal(r.ok, true);
  assert.ok(fs.existsSync(path.join(worldRoot(dir), "index", "世界第一天.md")));
});

test("普通写入与锁不受影响", () => {
  const dir = fresh();
  assert.equal(act(dir, "ag0", "write", { path: "world/a.md", text: "x" }).ok, true);
  assert.equal(act(dir, "ag0", "lock", { path: "world/a.md" }).ok, true);
  assert.equal(act(dir, "ag0", "unlock", { path: "world/a.md" }).ok, true);
});

test("read 账本仍然允许 —— 拦的是改，不是看", () => {
  const dir = fresh();
  const r = act(dir, "ag0", "read", { path: "ledger/history.log" });
  assert.equal(r.ok, true, "账本是公开的，读它不该被拦");
});

test("assertWritable 本身：规范路径、点开头的元数据全拦", () => {
  assert.equal(assertWritable("./world/x.md"), "world/x.md");
  assert.throws(() => assertWritable(".sealed.json"), refuseRe);
  assert.throws(() => assertWritable("world/.lock"), refuseRe);
  assert.throws(() => assertWritable("agents"), refuseRe);
});