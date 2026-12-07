# owta 借核验、两边判定并成一套话（2026-12-07）

用户「可以全部实现」的第二、三件：② owta 借 atwo 的折叠核验 ③ 两边判定合成一个服务。

## 为什么 owta 需要借

owta 的判定是「跑测试、数通过条数」（judge-contract 的 cases + baseline），
它判得动「这个个体算得对不对」，判不动「这句话引的那一行是不是真那么写的」。
`grep -rli fold` 在 owta 下命中 0 个文件 —— 它一条引用都没核过。

atwo 的折叠核验恰好是那一半：本地逐字比对，0 次模型调用。
跨目录 import 在 owta 里是既有做法（`owta/lib/consistency-run.mjs` 已经 import `../../lib/consistency.mjs`）。

## 改了什么

- `lib/verdict-unify.mjs`（新）：统一 contract `mg-verdict/1`，
  三态 `pass / fail / unknown`，映射 `atwo-fold/1`、`atwo-foldstats/1`、`atwo-consistency/1`。
  **unknown 不参与任何比率的分母**；不认识的判定一律 unknown（不许 `ok:true` 冒充结论）；
  `reconcile(a,b)` 两套判据冲突时返回 unknown 并说出分歧，不挑一边当结论。
- `owta/lib/fold-check.mjs`（新）：`checkText(base, text, opts)` / `checkFile(base, file)` / `formatCheck`。
  文件里的引用按 base（仓库根）解 —— 放在 `.atw/` 下的自述写「lib/genes.mjs:8」指的是仓库里的那份。
- `owta/matwoyg.mjs`：新动词 `fold <文件>`，三态三种退出码：过 0 / 核不过 4 / 判不了 5。
- `test/verdict_unify.test.mjs` 5 条：fold 三态映射、consistency 的 value 0 仍判不了、
  不认识的判定不冒充、冲突不挑边、owta 侧跨目录 import 真能跑（含阳性对照）。

## 验收（真跑）

```
node owta/matwoyg.mjs fold .atw/_fold_ok.md    → [fold] 过 · 核了 1 条 · 核过率 100%    exit 0
node owta/matwoyg.mjs fold .atw/_fold_bad.md   → [fold] 不过 —— 1 条引用对不上原文        exit 4
node owta/matwoyg.mjs fold .atw/_fold_none.md  → [fold] 判不了 —— 没有任何可核的引用      exit 5
```

`node test/verdict_unify.test.mjs` 5 pass / 0 fail。

## 还没做（诚实）

- **只统一了「形状」，没统一「阈值」**：两边都能出三态，但没有一个跨源的可信度数字。
- owta 的 judge-contract（cases + baseline 跑测试）还没映射进 `mg-verdict/1` ——
  它要跑测试才有 value，映射起来是下一件事。
- owta 自己产出的东西目前不带引用（agent 目录只有 vital.json），所以这个动词现在对
  「peer 回答 / 战报 / 外部文本」有用，对 owta 世界内部还没接上。
- atwo 那边的 `fold / verdict / rubric` 也还没全部走 `unify`，现在只是提供了入口。
