import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeWorld, appendHistory } from "../lib/world.mjs";
import * as CMP from "../lib/compare.mjs";

// 对照器只有一个要害：判据先写死、由代码算、不靠事后肉眼。
// 所以每条断言都在问 —— 这个结论是算出来的，还是我说出来的。

function fresh(names) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "owta-cmp-"));
  makeWorld(dir);
  (names || []).forEach((n, i) => appendHistory(dir, "p" + (i % 2), { round: i, action: n }));
  return dir;
}

test("分布一样就是零变差 —— 判据不能靠某一行看着像变了", () => {
  const a = fresh(["write", "read", "write", "read"]);
  const b = fresh(["write", "read", "write", "read"]);
  const r = CMP.compareRoots(a, b);
  assert.equal(r.tvd, 0);
  assert.equal(r.felt, false);
});

test("全写换全读 —— 总变差到顶，判「感觉到了」", () => {
  const a = fresh(["write", "write", "write", "write"]);
  const b = fresh(["read", "read", "read", "read"]);
  const r = CMP.compareRoots(a, b);
  assert.equal(r.tvd, 1);
  assert.equal(r.felt, true);
});

test("一边没有动作时不许说「没变化」—— 那是没数据", () => {
  const a = fresh(["write", "read"]);
  const b = fresh([]);
  const r = CMP.compareRoots(a, b);
  assert.equal(r.felt, null);
  assert.ok(/没有数据/.test(r.note));
  assert.ok(/比不了/.test(CMP.formatCompare(r)));
});

test("关键行为计数与人数、轮数都是算出来的", () => {
  const a = fresh(["write", "read", "write", "answer", "claim", "predict", "buy"]);
  const p = CMP.profile(a);
  assert.equal(p.total, 7);
  assert.equal(p.key.write, 2);
  assert.equal(p.key.read, 1);
  assert.equal(p.key.predict, 1);
  assert.equal(p.key.buy, 1);
  assert.equal(p.agents, 2);
  assert.equal(p.rounds, 7);
});

test("人读输出必须同时给数、判据线、和一句人话结论", () => {
  const a = fresh(["write", "write", "write"]);
  const b = fresh(["read", "read", "read"]);
  const s = CMP.formatCompare(CMP.compareRoots(a, b, { labelA: "老世界", labelB: "新定律" }));
  assert.ok(/对照 老世界/.test(s));
  assert.ok(/TVD = 1\.000/.test(s));
  assert.ok(/感觉到了/.test(s));
  assert.ok(/write 3→0/.test(s));
});

test("没感觉到时要给出下一步，而不是只说不行", () => {
  const a = fresh(["write", "read", "write", "read"]);
  const b = fresh(["read", "write", "read", "write"]);
  const s = CMP.formatCompare(CMP.compareRoots(a, b));
  assert.ok(/没感觉到/.test(s));
  assert.ok(/换一种说法重写/.test(s));
});

test("空目录不崩，只是没有数据", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "owta-cmp-empty-"));
  const r = CMP.compareRoots(dir, dir);
  assert.equal(r.contract, CMP.COMPARE_CONTRACT);
  assert.equal(r.a.total, 0);
  assert.equal(r.felt, null);
  assert.ok(/先确认 root 指对了/.test(CMP.formatCompare(r)));
});

