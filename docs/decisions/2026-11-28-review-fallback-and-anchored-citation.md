# 2026-11-28 review 换人链 / 漏票补问 / 理由必须带位置

## 现象（三次真跑）

1. `atwo fanout --lanes ollama --parts 2 --review-lane ollama --inline-files lib/gate.mjs --allow-paths "…"`
   → 父审回了 `[{"id":"child-2","verdict":"REVISE","reason":"这一行没人替我读过，无法核对"}, …]`，
   2 张票全被判 `unrevd`、`downgraded = "revise-without-citation"`、汇总 `unreviewed`、档位 `replayable`。
2. `atwo review --lane codex` 起不来时：`reviewDir` 只有一次 `await ask(...)`（`lib/review-cli.mjs:74`），
   catch 即落 `verdict:null`，整轮白跑；而 review 专跑 GUI 慢通道（默认 `--timeout 300000`）。
3. 父审只给一半的票时，剩下那几份直接记 `noVote`，没有任何补问动作。

## 根因

- 现象 1 不在闸门，在**契约**：`lib/fanout.mjs` 的提示词原文命令父审「引的行没出现在原文里 → 判 REVISE，
  理由写『这一行没人替我读过，无法核对』」。这句话没有「文件:行」，而 `lib/fanout-run.mjs` 的
  `requireCitation` 只认带位置的引文 → 模型照命令做，票必被降级。**契约要求的格式必须是闸门认的格式。**
- 现象 2/3 是 `review-cli.mjs` 只有单通道单次调用，没有候选链，也没有补票动作。

## 改法

### `lib/review-cli.mjs`
- `reviewTimeoutForLane({lane, source, timeoutMs, guiFloorMs=300000, staticCapMs=90000})`：与
  `lib/fanout-run.mjs` 的 `reviewTimeoutFor` 语义一字不差（不 import，避免把 assay/sandbox/snapshot 拉进 review 路径）。
- `buildReviewCandidates({lane, lanes, explicit})`：显式列表优先，否则 `[lane]` + `REVIEW_ORDER` 里
  `roles` 含 `review` 且 `laneReady` 的（上限 3，去重）；`injected` / 无 lanes 时只回 `[lane]`。
- `reviewDir` 内部：每片父审走 `for (const cand of chainNow())`，每条候选带自己的超时与提示词；
  成功判据 `!errMsg && text.trim().length >= 8`，`res.ok === false` 也算失败；换人记 `reviewFallbacks`；
  链全失败时错误里列出每条通道与原因。
- 漏票补问：只在「部分漏票」时对缺的那几份补问一次，结果落 `voteRetry = {asked, got, lane, err}`；
  `voteRetry:false` 可关；一份都没给时不补问。
- 只收原文里真点了名的票（`got.filter(v => text.includes(v.id))`），防复读被顶错位。

### `lib/fanout.mjs`（提示词）
- canRead 分支：理由必须写成 `<文件>:<行> —— 我读到的是 …`，并写明「不带位置会被降级」。
- 无工具分支：仍是「引的行没出现在原文里 → 判 REVISE」，但理由必须从它引的那个 `文件:行` 写起，
  给了范例 `lib/x.mjs:15 —— 内联原文第 15 行是 const a = 1，不是它写的 init，这一行不存在`。

## 验收

- 新增 `test/review_fallback.test.mjs` 11 通过（换人 / ok:false 也算失败 / 链全失败留清单 / 补票 2 次且
  `voteRetry={asked:['child-2'],got:1}` / 一份没给不补问 / `voteRetry:false` 不补问 / 只收点名票 /
  默认不偷偷换真通道 / 源码守卫 / 候选链与超时矩阵）。
- `test/review_async.test.mjs` 10 通过（旧断言按新语义从 `EXIT.channel` 改成 `EXIT.precondition`）。
- 回归：fanout 21 / fanout_review_tier 8 / fanout_vote_retry 3 / fanout_review_fallback 5 /
  atwo_cli_spec 39 / cite_check 21 / fanout_plan_guard 11 / verdict_program 18 全绿。
- 提示词修完真跑 `.atw/fanout/20261128-123010`：**2 张带位置的 REVISE、汇总 REVISE、档位 verifiable**
  （子会话 19.2s + 审查 20.1s）。ground truth 复核：`lib/gate.mjs` 447 行，第 12 行是 import、第 15 行是注释，
  两个子会话确实在编 —— 父审 REVISE 是对的。

## 还没做

- 换人链的「成功切换」只有 codex→codebuddy（fanout 侧）与假 ask（review 侧）两条实测；
  trae/workbuddy 300s 级超时换人没真跑（太贵）。
- 补票只补一次，父审反复漏票时不会自动降档到更小分片。
- review 侧换人链默认关（`allowLaneFallback:false`），只有 CLI 打开 —— 因为注入假 ask 的测试
  默认开链会静默打到真通道（实测花了一次 codebuddy 调用）。
