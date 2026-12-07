# 每路不同的「眼睛」：性情无效，角度 + 判据有效

日期 2026-12-07 · 触发：用户「可以全部实现」= atwo 借 owta 的 genes。

## 现象

owta 里每个个体出生时带一组 genes（aggression / caution / curiosity …），写进提示词第 46–47 行，
看得出真实生效。atwo 的 fanout 却是「同一个模型、同一个提示词喂 N 遍」——
2026-12-04 实测同一任务三路并发，child-2 89.6s 与 child-1 27.8s 交出的东西几乎一样。

想法很自然：把 owta 的 genes 搬过来，每路一套性情，就不重了。

## 实测：性情没有用

夹具 `.atw/bench/r1`（3 个文件 48 行，金标准 8 条真缺陷 + 1 条诱饵），deepseek，每臂 4 次：

| 臂 | 引用集合两两重合 | 并集 | 召回 |
|---|---|---|---|
| 无附加（base） | 0.93 | 7 | 6/8 |
| 性情 genes | 0.88 | 8 | 6/8 |
| 角度 axis | **0.53** | 7 | 6/8 |
| 生产判据 spec | 0.95 | 10 | **8/8** |
| 角度 + 判据 mix | **0.55** | 10 | **8/8** |

- **性情不改变它找到哪些行**（重合 0.88–1.00；另两轮 n=3 一次 base 5/8 vs gene 6/8、一次 6/8 vs 5/8，方向不稳）。
  换脾气 = 换语气，不换检索路径。
- **角度真分化**（0.93 → 0.53）：只找「结果错」的那一路不会去读异常路径。
- **判据上下文单独就把判据类缺陷补齐**：`a.mjs:4`（折扣该不该取整）、`c.mjs:3`（重试该不该封顶）
  这两条属「判据含糊」，检索不到，只有告诉它「这份代码真在生产里跑」才抓得住。
- **两者合起来既分化又满分**，所以接进 fanout 的是 mix，不是 genes。

## 改了什么

- `lib/genes.mjs`：保留 owta 那套 genes（确定性 `genesFor(index, seed)` / `driftGenes` / `geneBlock`，
  供需要「语气分化」时显式开），新增 `AXES` 六角度、`axisFor(index)`、`axisBlock`、
  `PRODUCTION_CONTEXT` / `productionBlock`。
- `lib/fanout-run.mjs`：子会话提示词改成三段拼接
  `[childPromptBase, lensText, foldInstruction]`，`lensText` = 角度块 + 判据块（默认都开）。
  子会话结果与产物头都写 `angle` / `angleLabel`，事后能算「哪一只眼睛看到它」。
- `lib/fanout-cli.mjs` / `lib/cli-spec.mjs`：`--angle` / `--no-angle` / `--production` / `--no-production`。
- `tools/gene-probe.mjs`：五臂对照探针（`--gold` 算召回、`overlap` 算两两重合）。
- `test/genes.test.mjs` 6 条：确定性、漂移边界、六角度相邻不撞、判据默认开、接线守卫（源码里真拼了没）、产物头写角度。

## 验收

- 真跑 `.atw/fanout/20261207-151833`（4 路 deepseek，12 行/片）：
  `# child-1 · 角度 wrong-value（结果错）` / `throw` / `edge` / `order`，
  并集召回 **8/8**，诱饵 `a.mjs:9` 被识别，**exit 0**，父审 4 票 PASS。
- 回归：genes 6 / fanout 21 / fold_gate 12 / fanout_fold_retry 4 / fold_prompt 4 /
  atwo_cli_spec 39 / fold_brief 9 / judge_tree 14 / tree_metrics 5 —— 全绿。

## 还没做

- 角度只到 6 种，超过 6 路会循环（第 7 路和第 1 路同一个角度）。
- 判据上下文只有一段写死的「生产语境」；真正该来自项目的 `definition-of-done` 或调用方给的验收标准。
- 没量过「角度+判据」对**假阳性**的影响（这次只算了召回；10 条引用里 1 条是诱饵，比例太低）。
