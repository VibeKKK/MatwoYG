import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeWorld, ensureAgent, loadLand, worldRoot } from "../lib/world.mjs";
import * as LAND from "../lib/land.mjs";

// 要回答的问题：**同一道题，抄别人 why 里的位置，能不能抄到答案？**
// settle-8 的答案是「能」：4 次答题全对、零次 read，`记` 与 `成` 在全文各只出现 1 次，
// 蒙不出来 —— 某个个体的 why 写了「第 179 位是「记」」，而 why 跨轮可见。
// 处理不是藏答案（why 是自由文本，封不住），是让位置因人而异：抄过来正好算错。

const REL = "world/note.md";
// 300 个互不相同的字：位置不同 ⇒ 字符必然不同，巧合盖不住断言。
const TEXT = Array.from({ length: 300 }, (_, i) => String.fromCharCode(0x4e00 + i)).join("");

function fresh(ttl) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "owta-peragent-"));
  makeWorld(dir);
  loadLand(LAND);
  LAND.ensureLand(dir);
  for (const id of ["ag0", "ag1", "ag2"]) ensureAgent(dir, id, {});
  const wd = path.join(worldRoot(dir), "world");
  fs.mkdirSync(wd, { recursive: true });
  fs.writeFileSync(path.join(worldRoot(dir), REL), TEXT, "utf8");
  fs.writeFileSync(path.join(wd, ".sealed.json"), JSON.stringify({ [REL]: { by: "ag0", at: 0, visibleAt: 0 } }), "utf8");
  LAND.configurePuzzle(ttl == null ? 3 : ttl);
  return dir;
}

test("题面不再写死位置：出题那一刻没有「谁」，就不该发一张全场共用的答案纸", () => {
  const dir = fresh();
  const t = LAND.nextTask(dir, 0);
  assert.equal(t.kind, "clue");
  assert.ok(!/第 \d+ 个字符/.test(t.q), "盘上的题面不该带具体位置：" + t.q);
  assert.ok(t.q.includes("因人而异"), "要说明位置因谁而异：" + t.q);
  assert.ok(t.q.includes("抄别人"), "要明说抄别人的位置会算错：" + t.q);
});

test("位置因人而异：三个人里至少有两个人要数不同的位置", () => {
  const dir = fresh();
  LAND.nextTask(dir, 0);
  const ids = ["ag0", "ag1", "ag2"].map((id) => LAND.readTask(dir, id).idx);
  assert.ok(new Set(ids).size >= 2, "所有人都拿同一个位置 = 答案纸是公用的：" + JSON.stringify(ids));
});

test("位置仍落在后三成：抄不到，也不能从可见的开头看出来", () => {
  const dir = fresh();
  LAND.nextTask(dir, 0);
  const floor = Math.floor(TEXT.length * 0.7);
  for (const id of ["ag0", "ag1", "ag2"]) {
    const t = LAND.readTask(dir, id);
    assert.ok(t.idx >= floor, id + " 的位置落进了可见开头：" + t.idx);
    assert.equal(t.a, TEXT[t.idx], "答案必须是那个位置上的字");
  }
});

test("每个人的题面写的是自己的位置（数字跟着人变）", () => {
  const dir = fresh();
  LAND.nextTask(dir, 0);
  const q0 = LAND.readTask(dir, "ag0").q;
  const q1 = LAND.readTask(dir, "ag1").q;
  const n0 = Number((q0.match(/第 (\d+) 个字符/) || [])[1]);
  const n1 = Number((q1.match(/第 (\d+) 个字符/) || [])[1]);
  assert.ok(n0 > 0 && n1 > 0, "题面要给这个人的位置：" + q0 + " | " + q1);
  assert.equal(n0 - 1, LAND.readTask(dir, "ag0").idx);
  assert.equal(n1 - 1, LAND.readTask(dir, "ag1").idx);
});

test("抄别人的答案会错 —— 这正是要的效果", () => {
  const dir = fresh();
  LAND.nextTask(dir, 0);
  const a0 = LAND.readTask(dir, "ag0").a;
  const a1 = LAND.readTask(dir, "ag1").a;
  if (a0 === a1) return; // 位置撞一起了（概率极低），这条不适用
  const res = LAND.answerTask(dir, "ag1", a0);
  assert.equal(res.ok, true);
  assert.equal(res.right, null, "拿别人的字答自己的题，必须判错");
  assert.ok(Number(res.misses) >= 1, "答错要记一次过");
});

test("用自己的答案答自己的题：对", () => {
  const dir = fresh();
  LAND.nextTask(dir, 0);
  const a1 = LAND.readTask(dir, "ag1").a;
  const res = LAND.answerTask(dir, "ag1", a1);
  assert.equal(res.ok, true);
  assert.equal(String(res.right), String(a1), "自己的答案必须算对");
  assert.ok(Number(res.credits) >= 1, "答对要进账");
});

test("存活期内：同一个人的位置不变（读一轮、答一轮这个策略仍然成立）", () => {
  const dir = fresh(3);
  LAND.nextTask(dir, 0);
  const i0 = LAND.readTask(dir, "ag1").idx;
  const a0 = LAND.readTask(dir, "ag1").a;
  LAND.nextTask(dir, 1);
  assert.equal(LAND.readTask(dir, "ag1").idx, i0);
  assert.equal(LAND.readTask(dir, "ag1").a, a0);
  assert.ok(LAND.readTask(dir, "ag1").q.includes("还会挂"), "复用时要告诉它还挂几轮");
});

test("旧盘兼容：secret 里没有 perAgent 就沿用冻结的 idx/char", () => {
  const dir = fresh();
  LAND.nextTask(dir, 0);
  const p = path.join(dir, ".task-secret.json");
  const disk = JSON.parse(fs.readFileSync(LAND.taskFile(dir), "utf8"));
  fs.writeFileSync(p, JSON.stringify({ round: disk.round, kind: "clue", target: REL, by: "ag0", idx: 250, char: TEXT[250], at: Date.now(), ttl: 3 }), "utf8");
  const t = LAND.readTask(dir, "ag1");
  assert.equal(t.idx, 250, "旧盘必须按冻结的位置读，不能偷偷换成 per-agent");
  assert.equal(t.a, TEXT[250]);
});

test("clueIdx 是纯函数：同参同值、空串不崩、边界不越界", () => {
  assert.equal(LAND.clueIdx(300, "ag0", 1), LAND.clueIdx(300, "ag0", 1));
  assert.notEqual(LAND.clueIdx(300, "ag0", 1), LAND.clueIdx(300, "ag1", 1));
  assert.equal(LAND.clueIdx(0, "ag0", 1), 0);
  assert.equal(LAND.clueIdx(5, "", 9) <= 4, true);
  const i = LAND.clueIdx(100, "agX", 7);
  assert.ok(i >= 70 && i < 100, "永远落在后三成：" + i);
});