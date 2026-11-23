import crypto from "node:crypto";

// 快和好不能兼得，但可以分开结账。
//
// 一次真跑里 99.9% 的墙钟花在「每个动作都问一遍最贵的腿」（qoder 110s/动作）。
// 但慢腿和后不后的关系不是线性的：它能提供的是**校准锚点**，不是每一轮都要在场。
//
// 所以这一层只回答一个问题：**这一轮这个人的这次决策，值不值得问慢腿。**
// 判据必须是可复现的（同 seed 同人同轮 → 同答案），否则「快慢混跑」就是不可比的噪声。

export const ROUTER_CONTRACT = "owta-router/1";

// 「贵」不是感觉，是实测：deepseek ~1.0s/动作，qoder ~110s/动作。
export const TIERS = {
  fast: { lanes: ["deepseek", "ollama"], msPerAction: 1000 },
  slow: { lanes: ["qoder", "codebuddy", "codex", "trae", "workbuddy"], msPerAction: 110000 },
};

export const REVIEW_RATE_DEFAULT = 0.2; // 慢腿抽样复核比例
export const ANCHOR_EVERY_DEFAULT = 5;  // 每 N 轮全员走一次慢腿（校准锚点）

export function tierOf(lane) {
  const l = String(lane == null ? "" : lane).trim();
  if (TIERS.fast.lanes.includes(l)) return "fast";
  if (TIERS.slow.lanes.includes(l)) return "slow";
  return "unknown";
}

// 决定性抽样：同样的 (agentId, round, salt) 永远落在同一个桶里。
// 用 Math.random 会变成「跑两次数据不一样」——那正是我在 settle-8 之前踩过的坑。
export function bucketOf(agentId, round, salt) {
  const seed = String(agentId == null ? "" : agentId) + "|" + (Number(round) || 0) + "|" + String(salt == null ? "" : salt);
  const hex = crypto.createHash("sha256").update(seed).digest("hex").slice(0, 8);
  return Number.parseInt(hex, 16) % 100;
}

/**
 * 这一轮这个人该用哪条腿。
 *
 * 三条规则，按顺序判：
 *  1. 到了锚点轮（round % anchorEvery === 0）→ 全员慢腿。这是让两档数据仍然可比的唯一办法。
 *  2. 抽样桶 < rate*100 → 慢腿（这一轮的决策被完整质量地做一次）。
 *  3. 其余 → 快腿。
 *
 * 返回里的 `review` 表示「这一次是不是抽样复核」，账本要记下来 ——
 * 否则事后无法回答「快腿和慢腿在同样情境下会不会做不一样的事」。
 */
export function decide(opts) {
  const o = opts || {};
  const lane = o.lane == null ? "deepseek" : String(o.lane);
  const round = Number(o.round) || 0;
  const rate = o.rate == null ? REVIEW_RATE_DEFAULT : Number(o.rate);
  const anchorEvery = o.anchorEvery == null ? ANCHOR_EVERY_DEFAULT : Number(o.anchorEvery);
  const fastLane = o.fastLane || TIERS.fast.lanes[0];
  const tier = tierOf(lane);

  if (tier === "fast") {
    return { lane: fastLane, tier: "fast", review: false, why: "本来就配的是快腿" };
  }
  if (tier === "unknown") {
    return { lane, tier: "unknown", review: false, why: "不认识的腿，原样用" };
  }

  if (anchorEvery > 0 && round > 0 && round % anchorEvery === 0) {
    return { lane, tier: "slow", review: true, why: "第 " + round + " 轮是校准锚点：全员走慢腿，两档数据才可比" };
  }
  const b = bucketOf(o.agentId, round, o.salt || "review");
  if (b < Math.round(Math.max(0, Math.min(1, rate)) * 100)) {
    return { lane, tier: "slow", review: true, why: "抽样桶 " + b + " < " + Math.round(rate * 100) + "：这一轮用慢腿做一次完整质量" };
  }
  return { lane: fastLane, tier: "fast", review: false, why: "抽样桶 " + b + " 不中：这一轮用快腿，省下 " + Math.round((TIERS.slow.msPerAction - TIERS.fast.msPerAction) / 1000) + "s" };
}

/** 按腿账算一次真跑要多久（只算决策时间，不含 act 与结算）。 */
export function estimate(opts) {
  const o = opts || {};
  const agents = Math.max(1, Number(o.agents) || 1);
  const rounds = Math.max(1, Number(o.rounds) || 1);
  const rate = o.rate == null ? REVIEW_RATE_DEFAULT : Number(o.rate);
  const anchorEvery = o.anchorEvery == null ? ANCHOR_EVERY_DEFAULT : Number(o.anchorEvery);
  const concurrency = Math.max(1, Number(o.concurrency) || 1);
  const calls = agents * rounds;
  let anchors = 0;
  for (let r = 1; r <= rounds; r += 1) if (anchorEvery > 0 && r % anchorEvery === 0) anchors += 1;
  const slowCalls = Math.round(calls * Math.max(0, Math.min(1, rate))) + anchors * agents;
  const fastCalls = calls - slowCalls;
  const ms = (slowCalls * TIERS.slow.msPerAction + fastCalls * TIERS.fast.msPerAction) / concurrency;
  return { contract: ROUTER_CONTRACT, calls, slowCalls, fastCalls, ms, hours: ms / 3600000, concurrency };
}

export function formatEstimate(e) {
  const L = [];
  L.push("按腿账（只算决策，不含结算）：" + e.calls + " 次决策 = 慢腿 " + e.slowCalls + " + 快腿 " + e.fastCalls);
  L.push("墙钟约 " + (e.hours >= 1 ? e.hours.toFixed(1) + " 小时" : Math.round(e.ms / 60000) + " 分钟") + "（并发 " + e.concurrency + "）");
  L.push("注意：这是按实测 110s / 1s 算的账，不是跑出来的结果。");
  return L.join("\n");
}

export function formatDecide(d) {
  return "[用腿] " + d.lane + "（" + d.tier + (d.review ? " · 复核" : "") + "）—— " + d.why;
}