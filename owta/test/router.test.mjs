import test from "node:test";
import assert from "node:assert/strict";
import * as R from "../lib/router.mjs";

// 「整合高质量与快速度」这件事，唯一可说清的部分是：**哪一次决策值得问慢腿**。
// 所以这一层的测试全在问同一件事 —— 同样的输入会不会给出同样的用腿决定。

test("TIERS 分层：快腿、慢腿、不认识", () => {
  assert.equal(R.tierOf("deepseek"), "fast");
  assert.equal(R.tierOf("ollama"), "fast");
  assert.equal(R.tierOf("qoder"), "slow");
  assert.equal(R.tierOf("trae"), "slow");
  assert.equal(R.tierOf("qwen-max"), "unknown");
  assert.equal(R.tierOf(null), "unknown");
});

test("抽样桶是决定性的：同一个人同一轮永远落同一个桶", () => {
  const a = R.bucketOf("ag0", 3, "review");
  const b = R.bucketOf("ag0", 3, "review");
  assert.equal(a, b, "用 Math.random 会变成跑两次数据不一样");
  assert.ok(a >= 0 && a < 100);
  const vals = new Set([0, 1, 2, 3, 4, 5].map((r) => R.bucketOf("ag0", r, "review")));
  assert.ok(vals.size > 1, "不同轮不能全落同一个桶，否则抽样是假的");
});

test("配的就是快腿：不改，也不标复核", () => {
  const d = R.decide({ lane: "deepseek", agentId: "ag0", round: 1 });
  assert.equal(d.tier, "fast");
  assert.equal(d.review, false);
});

test("校准锚点：到第 N 轮全员走慢腿", () => {
  const d = R.decide({ lane: "qoder", agentId: "ag0", round: 5, anchorEvery: 5, rate: 0 });
  assert.equal(d.tier, "slow");
  assert.equal(d.review, true);
  assert.match(d.why, /校准锚点/);
});

test("rate=0 时非锚点一律快腿（省到极限）", () => {
  for (let r = 1; r <= 4; r += 1) {
    const d = R.decide({ lane: "qoder", agentId: "ag0", round: r, anchorEvery: 5, rate: 0 });
    assert.equal(d.tier, "fast", "第 " + r + " 轮不该用慢腿");
  }
});

test("rate=1 时非锚点也全员慢腿", () => {
  const d = R.decide({ lane: "qoder", agentId: "ag0", round: 3, anchorEvery: 5, rate: 1 });
  assert.equal(d.tier, "slow");
  assert.equal(d.review, true);
});

test("决定性用腿：同参连调五次，结论一模一样", () => {
  const outs = [0, 1, 2, 3, 4].map(() => R.decide({ lane: "qoder", agentId: "ag2", round: 7, rate: 0.2 }));
  assert.equal(new Set(outs.map((o) => o.lane + "|" + o.review)).size, 1);
});

test("按腿账：20 人 50 轮 rate 0.2 anchor 5 → 慢腿 400 次", () => {
  const e = R.estimate({ agents: 20, rounds: 50, rate: 0.2, anchorEvery: 5, concurrency: 3 });
  assert.equal(e.calls, 1000);
  assert.equal(e.slowCalls, 400, "200 次抽样 + 10 个锚点轮 × 20 人");
  assert.equal(e.fastCalls, 600);
  assert.ok(e.hours > 3 && e.hours < 5, "400×110s / 3 并发 ≈ 4 小时");
  assert.match(R.formatEstimate(e), /不是跑出来的结果/);
});