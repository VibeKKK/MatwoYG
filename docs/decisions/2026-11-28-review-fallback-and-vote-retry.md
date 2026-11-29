# 父审换人链 + 漏票补问（2026-11-28）

## 现象（用户 m00523 的三件「补上」里的两件）
1. **父审超时不换人**：`--review-lane X` 选的通道超时/挂掉 → 整批 `unreviewed` + exit 5，不会去试下一条。
   实测形态：指定 codex（`app-server 初始化被拒（os error 5）`）时，runFanout 在选路阶段就 throw，
   一次父审都没发生过。
2. **父审漏票**：ollama（8B）当父审时 2 份产物只回 1 条 JSON，另 1 条落成 `verdict:none`。
   屏幕上看起来像「那一路没结论」，真相是「问过了它忘了答」——两者该做的处置完全不同。

## 改法
### 换人链（`lib/fanout-run.mjs`）
- 新增 `reviewCandidates()`：`[当前 reviewLane] + REVIEW_ORDER 里 laneReady 的评审通道（最多 3 条）+ 主力通道兜底`；`reviewLane === 'injected'` 时只有它自己（注入场景不许换）。
- `runReviewChunk` 从「单通道 try/catch」改成「按候选链循环」：
  - 每条候选**自己的超时** `tmoCand = reviewTimeoutFor({lane: cand})`；拿上一条的超时去等另一家等于换个名字继续超时。
  - 提示词按该候选 `laneCanRead(cand)` 现建（读不到仓库的要换成「只凭内联原文判」的措辞）。
  - 成功判定：`ok !== false` 且回文 `>= 8` 字；成功后把它记成当前 `reviewLane`（后续分片直接用它，不再重复撞死通道）。
  - 换人时记 `reviewFallbacks.push({from,to,tried})` + `reviewWanted` + `reviewFallback`，并推 `phase:'review-fallback'`。
  - 链全失败：`err = '父审换人链全部失败：<lane>（<why>）；…'`。
- 显式 `--review-lane` 解析失败不再 `throw`：记 `reviewWanted`/`reviewFallback`，`reviewAsk = null`，交给链。

### 漏票补问（`lib/fanout-run.mjs` + `lib/fanout.mjs`）
- `parseReview` 给漏掉的 id 补的占位票加 `noVote: true` —— 原来只靠 reason 文本，下游分不清「占位」与「真判 none」。
- 新增 `fillMissingVotes(r, kids)`：`missing = kids.filter(有 noVote 票 或 压根没票)` → 只对这几份**再问一次**；
  补到的票**替换**占位票；`summary.voteRetry = {asked, got, lane, err}`。
- 只补一次（再漏就是模型不守契约），`opts.voteRetry === false` 可关。
- 只收「原文里真的点了名」的票：`parseReview` 的 id 归一化会把不认识的 id 按位置顶上去，
  「它又给了一遍 child-1」会被错认成 child-2 的结论 —— 给错票比漏票更坏，所以 `text.includes(id)` 才收。
- 两条送审路径（`reviewOnce` 批量、`streamRound` 流式）都接上了。

## 验收
- 单测：`test/fanout_vote_retry.test.mjs` 3 通过（补一次拿到两票 / 补后仍漏只补一次 / 开关关掉不多问）；
  `test/fanout_review_fallback.test.mjs` 5 通过（候选链、按候选超时、留痕、不直接抛、失败理由含清单）。
- 回归：`fanout` 21 / `fanout_plan_guard` 11 / `fanout_review_tier` 8 / `assay_wire` 6 / `cite_check` 21 / `verdict_program` 18 全绿。
- 真跑（`.atw/fanout/20261128-115842/FANOUT.md`）：`--review-lane codex` → `reviewWanted: codex`、
  `reviewFallbacks: [{from:"codex",to:"codebuddy",tried:[{lane:"codex",why:"app-server 初始化被拒（os error 5）"}]}]`、
  父审 codebuddy 27.4s 给出 2 张带可核对引文的 REVISE、档位 `verifiable`。
- 同日 ollama 父审真跑（`.atw/fanout/20261128-115926`）：2 张票、`voteRetry: null`（这次没漏，不补问）。

## 还没做
- 换人链的**成功切换**只有 codex→codebuddy 一条实测；trae/workbuddy 这类 GUI 通道 300s 级别的超时换人没有真跑（太贵）。
- 补票只补一次；多次漏票（8B 反复只回一条）没有自动降档到「换更小分片」这类更激进的手段。
