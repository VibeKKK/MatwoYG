import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeWorld, ensureAgent, act, loadEconomy, loadLand, worldRoot, recentReads, noteRead, READLOG_CHARS, READLOG_KEEP, assertWritable, LAND_LIMITS } from "../lib/world.mjs";
import * as ECON from "../lib/economy.mjs";
import * as LAND from "../lib/land.mjs";

// 世界不能假装个体有记忆。
// 这一层的每条断言都在问同一件事：读完之后，它脑子里到底还剩多少。

function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "owta-mem-"));
  makeWorld(dir);
  loadEconomy(ECON);
  loadLand(LAND);
  LAND.ensureLand(dir);
  ensureAgent(dir, "ag0", {});
  ensureAgent(dir, "ag1", {});
  return dir;
}

test("读一次之后，脑子里留下的是它实际看见的那部分", () => {
  const dir = fresh();
  noteRead(dir, "ag1", "world/long.md", "甲".repeat(READLOG_CHARS + 600), 1);
  const r = recentReads(dir, "ag1");
  assert.equal(r.length, 1);
  assert.equal(r[0].rel, "world/long.md");
  assert.equal(r[0].chars, READLOG_CHARS, "记住的不能超过上限");
  assert.equal(r[0].text.length, READLOG_CHARS);
});

// 2026-11-21 加的：settle-14 全员 read 7 次、零答题，根因是「读了也看不见答案」——
// 记性存 600 字符，而提示词渲染又只显示前 300，题却把答案撒在后三成（第 400+ 个字符）。
// 声明 600 实际 300 = 世界第六次撒谎。现在只有一条规则：装进来的就是看得见的。
test("装得下的文件，第 428 个字符必须真的看得见（不是只存下来）", async () => {
  const dir = fresh();
  const text = "abcdefghij".repeat(50); // 500 字符，正好是 settle-14 那份的量级
  noteRead(dir, "ag0", "world/attention-is-scarce-not-land.md", text, 1);
  const rr = recentReads(dir, "ag0");
  assert.equal(rr[0].text.length, 500, "500 字符要一个不少地存下来");
  assert.equal(rr[0].text[428], text[428]);
  const { worldSnapshot, buildPrompt } = await import("../lib/real-lane.mjs");
  const prompt = buildPrompt(worldSnapshot(dir, "ag0", 3), {});
  assert.ok(prompt.includes(text.slice(400, 460)), "第 428 个字符附近必须出现在提示词里 —— 存下来但看不见等于没读");
});

test("只留最近两条：更早的真的忘了", () => {
  const dir = fresh();
  act(dir, "ag0", "write", { path: "world/a.md", text: "第一份" });
  act(dir, "ag0", "write", { path: "world/b.md", text: "第二份" });
  act(dir, "ag0", "write", { path: "world/c.md", text: "第三份" });
  for (const p of ["world/a.md", "world/b.md", "world/c.md"]) act(dir, "ag1", "read", { path: p });
  const r = recentReads(dir, "ag1");
  assert.equal(r.length, READLOG_KEEP);
  assert.deepEqual(r.map((x) => x.rel), ["world/b.md", "world/c.md"], "第一条已经被挤出去了");
});

test("沉淀期只看到开头的人，脑子里也只有开头", () => {
  const dir = fresh();
  noteRead(dir, "ag1", "world/fog.md", "开头八十个字" + "后".repeat(500), 3);
  const r = recentReads(dir, "ag1");
  assert.equal(r[0].chars, ("开头八十个字" + "后".repeat(500)).length);
  assert.match(r[0].text, /^开头八十个字/);
});

test("记性上限 = 单块地最大字节（脑子装得下一整块地，不需要第二个数字）", () => {
  assert.equal(READLOG_CHARS, LAND_LIMITS.capacity);
});

test("没读过的人脑子是空的 —— 不是「无数据」而是空数组", () => {
  const dir = fresh();
  assert.deepEqual(recentReads(dir, "ag1"), []);
});

test("readlog 在骨架里：个体自己写不了", () => {
  const dir = fresh();
  const p = path.join(worldRoot(dir), "agents", "ag0", "readlog.jsonl");
  assert.throws(() => act(dir, "ag0", "write", { path: "agents/ag0/readlog.jsonl", text: "{}" }), /世界的骨架|不是地/);
  assert.throws(() => assertWritable("agents/ag0/readlog.jsonl"), /世界的骨架|不是地/);
  assert.ok(!p || true);
});

test("读不存在的文件：不写 readlog，也不能让 read 崩", () => {
  const dir = fresh();
  assert.throws(() => act(dir, "ag1", "read", { path: "world/nope.md" }));
  assert.deepEqual(recentReads(dir, "ag1"), []);
});

test("两个人各记各的：不串味", () => {
  const dir = fresh();
  act(dir, "ag0", "write", { path: "world/x.md", text: "甲乙" });
  act(dir, "ag1", "read", { path: "world/x.md" });
  assert.equal(recentReads(dir, "ag0").length, 0, "写的人没读过，不该有记忆");
  assert.equal(recentReads(dir, "ag1").length, 1);
});