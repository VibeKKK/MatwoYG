# 幽灵账与「自己判自己」：把两个统计口径修回真话

日期：2026-12-05 · 触发：用户批准三个改进数（异源 2.6%→30%、父审 injected→0、一次通过率 9.3%→30%）

## 现象

上一轮我给出的三条判词里，两条是**统计假象**：

| 我说的 | 真值（同一天重算） | 差在哪 |
|---|---|---|
| 父审 injected 313 批 = 57%「自己判自己」 | 有产物的 65 个批次里 injected **0** | 313 这个数来自 `memory/cost.jsonl` 里 1656 行 `lane:'injected'` 幽灵账 |
| 同批异源写手 2.6%（14/545） | **10.8%（7/65）** | 分母混进了 479 个没有任何产物目录的批次 |

## 根因：两本账对不上

`memory/cost.jsonl` 记了 1656 行 `lane:'injected'` / `kind:'fanout-review'`，涉及 490 个 taskId，
而 `.atw/fanout/` 下一个对应目录都没有。它们是测试与实验里用 `runFanout({ ask })` 注入宿主模型
就地代跑留下的——**没有走任何通道、没有产出交付物，却把「父审是谁」这条统计带偏了**。

第二个口径漏洞：`tierOf()` 只看「judged 且票数 > 0」就判 `verifiable`，
于是「宿主自己判自己」的产物也被记成可核，进一步污染按档位的统计。

## 改了三处

1. `lib/taskcost.mjs` · `appendCost(cwd, record)` 开头加守卫：`lane === 'injected'` 且未设
   `ATWO_INJECTED_COST=1` 时直接返回 `{ ok: true, skipped: true, why: 'injected 不记真账（宿主代跑，无通道成本）' }`。
   要真把宿主 token 当成本时开开关，默认不写。
2. `lib/artifact-index.mjs` · `tierOf(result)` 新增 `selfJudged`（`reviewLane/reviewSource === 'injected'` 或 `injectedReview === true`），
   条件改成 `r.judged && !selfJudged && (votes === null || votes > 0)`。
3. 数据迁移：`memory/cost.jsonl` 10058 → **8402** 行，移出的 1656 行留在
   `memory/cost.injected-phantom.jsonl`（证据不销毁），原文件另有 `.bak-before-phantom-*`。

## 验收

- `test/cost_injected_guard.test.mjs` **5/5**：injected 默认不落账且文件不新增 / 真通道 codebuddy 照常落账 /
  `ATWO_INJECTED_COST=1` 时仍能落账 / `tierOf` 对 injected 父审返回 `prose-only`、对 qoder 返回 `verifiable` /
  账本里已无 injected 行且迁移档存在。
- 回归：`test/artifact_index.test.mjs` 9/9、`test/check.test.mjs` 15/15。

## 清洗后的诚实画像（近 7 天，只算能对上产物目录的批次）

- 544 个批次里只有 **65** 个有产物目录；479 个没有 → 两本账对不上，属于待 `atwo reconcile` 的真问题。
- 父审通道：codebuddy 18 · qoder 17 · ollama 16 · deepseek 5 · qwen 5 · trae 4 · workbuddy 1 · doubao 1（**injected 0**）。
- 写手通道种类：1 种 58 · 2 种 5 · 3 种 2 → 真异源 **10.8%**。
- 每批子会话数：1 路 14 · 2 路 24 · 3 路 8 · 4 路 10 · 5–10 路各 1–3。

## 还没做

- 10.8% 是**历史**数字。`planFormation` 从 12-04 起默认按 deepseek→ollama→qoder 铺通道，
  理论上新批次的异源率显著更高，但需要一批新真跑去证。
- 一次通过率（452 票 42 PASS = 9.3%）的口径同样没有排除幽灵账影响，重算前不下新结论。
- 479 个「有账无产物」的批次未归因（可能是 `--json` 模式、被清理的产物、或 job runner 路径）。
