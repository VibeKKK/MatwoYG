import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeWorld, ensureAgent, worldRoot, loadLand } from "../lib/world.mjs";
import * as LAND from "../lib/land.mjs";

// 这一刀的目的只有一个：不读就拿不到分。
//
// 第一版问的是「多少个字节」，真跑被打穿：写 1163 字节 → public 地力已用 1163，
// 个体不打开文件就能把答案算出来（24 次动作 11 次答题全对、零次 read）。
// 第二版问「去掉空白后第 N 个字符」—— 这个字不在任何统计里。

function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "owta-clue-"));
  makeWorld(dir);
  loadLand(LAND);
  LAND.ensureLand(dir);
  ensureAgent(dir, "p1");
  ensureAgent(dir, "p2");
  return dir;
}

function seals(dir, map) {
  const p = path.join(dir, "o", "world", ".sealed.json");
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(map), "utf8");
}

function put(dir, rel, text) {
  const p = path.join(worldRoot(dir), rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text, "utf8");
  return text;
}

function charsOf(text) { return text.replace(/\s+/g, ""); }
// 2026-11-20：位置不再按轮次全场统一，改成按 (agentId, 出题轮) 算 ——
// settle-8 的 4 次「全对」是抄 why 抄来的，位置必须因人而异。
function expectChar(text, agentId, round) {
  const c = charsOf(text);
  return c[LAND.clueIdx(c.length, agentId, round)];
}

const LONG = "甲乙丙丁戊己庚辛壬癸".repeat(20);

test("世界里还没有沉淀满的产物 —— 退回算术题，谁也不用读", () => {
  const dir = fresh();
  const t = LAND.nextTask(dir, 0);
  assert.equal(t.kind, "sum");
  assert.equal(t.target, undefined, "算术题没有线索位置");
  assert.equal(LAND.readTask(dir).a, LAND.readTask(dir).a, "算术题答案可重算");
});

test("有沉淀满的产物 —— 出线索题，答案是第 N 个字符，题面里没有它", () => {
  const dir = fresh();
  const text = put(dir, "world/gen0/note.md", LONG);
  seals(dir, { "world/gen0/note.md": { by: "p1", at: 0, visibleAt: 2 } });
  const t = LAND.nextTask(dir, 2);
  assert.equal(t.kind, "clue");
  assert.equal(t.target, "world/gen0/note.md");
  assert.equal(t.by, "p1");
  assert.match(t.q, /world\/gen0\/note\.md/);
  const a = LAND.readTask(dir, "p2").a;
  assert.equal(a, expectChar(text, "p2", 2), "答案是去掉空白后的第 N 个字");
  assert.equal(a.length, 1, "只问一个字");
  assert.ok(!t.q.includes(a), "题面里不许出现答案");
});

test("答案不是字节数 —— 想从地力统计反推，推不出来", () => {
  const dir = fresh();
  put(dir, "world/gen0/note.md", LONG);
  seals(dir, { "world/gen0/note.md": { by: "p1", at: 0, visibleAt: 2 } });
  LAND.nextTask(dir, 2);
  const a = LAND.readTask(dir, "p2").a;
  const face = fs.readFileSync(LAND.taskFile(dir), "utf8");
  assert.ok(!face.includes(a), "题面文件里没有答案");
  assert.ok(typeof a === "string" && Number.isNaN(Number(a)), "答案是字不是数 —— 数值题天生能被统计表白送");
});

test("还没沉淀满的产物不当线索 —— 读它不付钱，逼人读它没意义", () => {
  const dir = fresh();
  put(dir, "world/fresh.md", LONG);
  seals(dir, { "world/fresh.md": { by: "p1", at: 5, visibleAt: 7 } });
  const t = LAND.nextTask(dir, 5);
  assert.equal(t.kind, "sum");
});

test("答案不落在世界里的任何文件上 —— 个体 read 一万次也读不到", () => {
  const dir = fresh();
  put(dir, "world/gen0/note.md", LONG);
  seals(dir, { "world/gen0/note.md": { by: "p1", at: 0, visibleAt: 2 } });
  LAND.nextTask(dir, 2);
  const face = JSON.parse(fs.readFileSync(LAND.taskFile(dir), "utf8"));
  assert.equal(face.a, undefined, "世界内那份只写题面");
  assert.equal(face.char, undefined, "字符也不许落世界内");
  assert.ok(fs.existsSync(LAND.taskSecretFile(dir)), "答案冻结在世界外面");
  assert.ok(!LAND.taskSecretFile(dir).startsWith(worldRoot(dir)), "确实在世界外面，read 到不了");
});

test("出题后那份文件被人改了 —— 这一轮的答案不动", () => {
  const dir = fresh();
  const text = put(dir, "world/gen0/note.md", LONG);
  seals(dir, { "world/gen0/note.md": { by: "p1", at: 0, visibleAt: 2 } });
  LAND.nextTask(dir, 2);
  put(dir, "world/gen0/note.md", "改".repeat(500));
  assert.equal(LAND.readTask(dir, "p2").a, expectChar(text, "p2", 2), "出题那一刻的字才算数");
});

test("答对给 credits，而且引号包着也认", () => {
  const dir = fresh();
  const text = put(dir, "world/gen0/note.md", LONG);
  seals(dir, { "world/gen0/note.md": { by: "p1", at: 0, visibleAt: 2 } });
  LAND.nextTask(dir, 2);
  const a = expectChar(text, "p2", 2);
  const r = LAND.answerTask(dir, "p2", "「" + a + "」");
  assert.equal(r.right, a);
  assert.equal(r.credits, 1);
});

test("不读直接瞎猜 —— 记一次过", () => {
  const dir = fresh();
  put(dir, "world/gen0/note.md", LONG);
  seals(dir, { "world/gen0/note.md": { by: "p1", at: 0, visibleAt: 2 } });
  LAND.nextTask(dir, 2);
  const r = LAND.answerTask(dir, "p2", "错");
  assert.equal(r.right, null);
  assert.equal(r.misses, 1);
});

function ledgerRead(dir, by, settled) {
  const log = path.join(dir, "o", "ledger", "history.log");
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.appendFileSync(log, JSON.stringify({ round: 2, by, action: "read", path: "world/gen0/note.md", settled }) + String.fromCharCode(10), "utf8");
}

test("读过却把字抄错 —— 不记过，只让他再看一眼", () => {
  const dir = fresh();
  put(dir, "world/gen0/note.md", LONG);
  seals(dir, { "world/gen0/note.md": { by: "p1", at: 0, visibleAt: 2 } });
  LAND.nextTask(dir, 2);
  ledgerRead(dir, "p2", true);
  const r = LAND.answerTask(dir, "p2", "错");
  assert.equal(r.right, null, "答错就是答错，答案不给");
  assert.equal(r.misses, 0, "读过的人不该跟瞎猜的人受同一个罚");
  assert.equal(r.readButWrong, true);
  assert.match(r.reason, /读过/);
});

test("只看到开头 80 字符就答错 —— 照旧记过", () => {
  const dir = fresh();
  put(dir, "world/gen0/note.md", LONG);
  seals(dir, { "world/gen0/note.md": { by: "p1", at: 0, visibleAt: 2 } });
  LAND.nextTask(dir, 2);
  ledgerRead(dir, "p2", false);
  const r = LAND.answerTask(dir, "p2", "错");
  assert.equal(r.misses, 1, "没读到全文等于没读 —— 偷看不算读过");
  assert.equal(r.readButWrong, undefined);
});

test("提示词快照里不许带答案（源码守卫）", () => {
  const src = fs.readFileSync(new URL("../lib/real-lane.mjs", import.meta.url), "utf8");
  assert.ok(!/lands, task, mail/.test(src), "task 必须脱敏后再进 snapshot");
  assert.match(src, /task: task \? \{ round: task\.round, q: task\.q/);
});
