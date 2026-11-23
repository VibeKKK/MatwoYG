import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeWorld, ensureAgent, act, readHistory, loadReasonJudge } from "../lib/world.mjs";
import { judgeReason, OWTA_TESTS } from "../lib/reason-tests.mjs";
import * as ASSAY_TESTS from "../../assay/tests.mjs";

function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "owta-reason-"));
  makeWorld(dir);
  return dir;
}
function history(root) {
  return readHistory(root).split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

test("机制共用、判据各带各的：owta 的表判得出世界里的对象", () => {
  const mk = (why) => ({ answer: "", evidence: "", falsify: "", why });
  assert.deepEqual(ASSAY_TESTS.runTests(mk("六块地二十三个人抢，l1 已被占"), { tests: OWTA_TESTS }), [],
    "提到地块与数字的理由不该被挑刺");
  assert.equal(ASSAY_TESTS.runTests(mk(""), { tests: OWTA_TESTS })[0].name, "why-empty");
  assert.equal(ASSAY_TESTS.runTests(mk("我要 write 因为我要写文件"), { tests: OWTA_TESTS })[0].name, "why-echo");
  assert.equal(ASSAY_TESTS.runTests(mk("规矩已经写得够多，缺的是一笔账"), { tests: OWTA_TESTS })[0].name, "why-concrete");
});

test("atwo 那张表不会因为换了 ctx 失效：不传 tests 仍是产物判据", () => {
  const c = { answer: "结论", evidence: "lib/x.mjs:9", falsify: "如果第 89 个字符算错就整体偏 1", why: "" };
  assert.ok(Array.isArray(ASSAY_TESTS.runTests(c)));
});

test("装了判据：具体理由不标注，复述理由被标注进账本", () => {
  const root = fresh();
  loadReasonJudge((why, o) => judgeReason(why, { ...o, assay: ASSAY_TESTS }));
  ensureAgent(root, "ag0");
  act(root, "ag0", "say", { text: "一", why: "l1 还空着，先占住再说" });
  act(root, "ag0", "say", { text: "二", why: "我要 say 因为我要说" });
  const h = history(root).filter((e) => e.action === "say");
  assert.equal(h.length >= 2, true, "两次 say 都该落账");
  const flat = h.map((e) => JSON.stringify(e.whyAssay || null)).join("|");
  assert.ok(!/why-concrete/.test(h[0] ? JSON.stringify(h[0].whyAssay || {}) : ""), "具体理由不该被打标");
  assert.ok(/why-echo/.test(flat), "复述动作的理由必须被标注（账：" + flat.slice(0, 200) + "）");
});

test("没装判据也能跑：为什么都不崩，只是账上没有 whyAssay", () => {
  const root = fresh();
  loadReasonJudge(null);
  ensureAgent(root, "ag0");
  act(root, "ag0", "say", { text: "三", why: "随便说说" });
  const last = history(root).filter((e) => e.action === "say").pop();
  assert.equal(last.whyAssay, undefined);
  assert.equal(last.why, "随便说说", "理由本身照旧要落账");
});

test("判据不改世界：被标注的动作照样生效", () => {
  const root = fresh();
  loadReasonJudge((why, o) => judgeReason(why, { ...o, assay: ASSAY_TESTS }));
  ensureAgent(root, "ag0");
  const r = act(root, "ag0", "say", { text: "四", why: "我要 say 因为我要说" });
  assert.equal(r.ok, true, "打标不许让动作失败");
});

test("判据自身抛错也不许掀翻行动", () => {
  const root = fresh();
  loadReasonJudge(() => { throw new Error("判据炸了"); });
  ensureAgent(root, "ag0");
  const r = act(root, "ag0", "say", { text: "五", why: "l2 是空的" });
  assert.equal(r.ok, true);
  assert.equal(history(root).filter((e) => e.action === "say").pop().whyAssay, undefined);
});