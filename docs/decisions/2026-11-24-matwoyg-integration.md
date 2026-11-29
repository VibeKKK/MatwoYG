# MatwoYG 整合判断：能合成一个入口，不能合成一套判定

2026-11-24 · rank2 dsh-work-replace · 触发：用户指出「owta 的作用很大一部分是扩量的代表，不只是实验区」

## 0. 先纠正一个我自己的定位错误

我此前把 owta 写在「实验仪器」这一栏，于是所有派活都走 `atwo fanout`。这是错的。

- `atwo fanout` 并行的是**单元**：N 份互不相同的产物，分而治之，每份都要能交。
- `owta` 并行的是**尝试**：同一个问题 N 个独立个体各试一遍，产出的是**分布**，不是答案。

两者都叫「并行」，但一个解决「活太多」，一个解决「答案不确定」。混用会得到两种坏结果：

| 判错 | 会得到什么 | 真实代价 |
|---|---|---|
| 该扩却派了 | 一份看着像结论的东西（单样本冒充结论） | 比没做更坏：它带证据链，很难被怀疑 |
| 该派却扩了 | 一堆没有收敛的候选 | 收不回，还得人再判一遍 |

所以「按两个软件的不同调配任务」不是优化，是**避免产出伪装成结论**。

## 1. 能合的

- **入口**：`atwo <verb>` 已经是唯一入口，`owta <verb>` 的 48 个动词不必搬进来，但 `atwo should` 的结论要能直接给出哪边的命令。
- **账本**：都在同一个仓库、不同目录（`memory/*.jsonl` 与 `owta/o/ledger/*`），`atwo brief` 已经跨两边读。
- **闸门**：`atwo gate` 十步对两边都适用（owta 已在库里，closure 141 文件）。
- **简报**：跨两边的现状汇总已经有了。

## 2. 不适配的五条（每条都有实证，不是设想）

### 2.1 判定对象不同：产物 vs 理由

- atwo 判「这产物能不能核」：`path:line` 真不真、引文逐字、行号不超界。
- owta 判「这理由具不具体」：`whyAssay` 的 warns、novelty。

现况是**同一份 assay 代码承载两套判据**，靠 `ctx.tests` 分表 + `wantFileAnchor` 开关绕开。这是补丁不是设计 —— 每次加判据都要问「这条会不会在另一边误伤」。

**结论：不合并判定表。** 合并等于让两边互相污染。

### 2.2 时间尺度差一个量级

- atwo fanout：一次 30–100 秒，批次即单位。
- owta：一个世界 4 个体 × 8 轮 = **541 秒**（settle-15 实测，concurrency 4 · ollama），才出 4 条可判死判据。

塞进同一个调度器，atwo 的快任务会被 owta 的慢任务堵住（父审带宽约 4 份/次）。

**结论：不合调度器。** 各自跑各自的池。

### 2.3 真值来源不同

- atwo 的真值可机械验：命令 exit 0、expect 命中。
- owta 的真值是**行为账本**：谁在什么条件下做了什么。它没有对错，只有分布。

把它们塞进同一个 Ground，会让「可复现」（TVD 0.0000）和「可核」（引文逐字）两个不同判据混成一个。

**结论：Ground 里要分两个域，不共用判据。**

### 2.4 经济模型冲突（最硬的一条）

- atwo 的成本是**真钱**：token / $（成本账已在 `memory/cost.jsonl`）。
- owta 的成本是**世界内的 credits**：自己印的。

`dispatch` 现在只给等权，就是因为这个 —— 两边的「单位代价」不是同一种货币，没法直接比。硬要合成一个 ROI 公式，会得出「owta 几乎免费所以什么都该给它」这种荒谬结论（它花的是墙钟）。

**结论：两个账本分开，只在简报层并列，不换算。**

### 2.5 输出消费方式不同

- atwo 的产物给人的：一份结论 + FALSIFY。
- owta 的产物给**下一轮**用的：个体读到别人的东西才改行为。

混一起会出现两种事故：atwo 的结论被当养料喂进世界（污染实验），或者 owta 的候选被当结论交出去（污染交付）。

**结论：产物目录分开（已经在分），交叉引用要显式声明。**

## 3. 已落地的分流（不是建议，是代码）

`lib/should.mjs` 从三岔改成四岔，新增 `OWTA_SIGNALS` 七条判据（独立累加 `expandScore`，**不进 atwo 的 score**）：

| 判据 | 权重 | 触发词（节选） |
|---|---|---|
| explore | +3 | 哪种更好 / 哪些方案 / 候选 / 解空间 / 试几种 |
| many-trials | +3 | 几十次 / 上百次 / 反复试 / 采样 / 多轮 |
| distribution | +2 | 大多数情况 / 通常 / 概率 / 分布 / 多少比例 |
| adversarial | +2 | 互相影响 / 竞争 / 博弈 / 不同人 / 各自判断 |
| cheap-at-scale | +1 | 本地 / 离线 / 不花钱 / 零成本 |
| need-verdict | −3 | 可核 / 逐字 / 引用 / 交给别人 / 测试通过 |
| one-answer | −3 | 只要一个 / 唯一答案 / 标准答案 |

判定：

```
expandScore >= 3 且 atwoScore <  3  → expand（owta 扩量）
expandScore >= 3 且 atwoScore >= 3  → pipe = 'owta→atwo'（先扩再收，verdict 仍落 atwo）
either 且 expandScore <= -3 且 atwoScore >= 0 → delegate（owta 明说不行，那是 atwo 的地盘）
其余保持原三岔
```

`veto` 仍然优先于一切 —— `删库` 即使被判成「要跑几十次试哪种」也一律 self。

实测六条：

```
[expand]   atwo=0  owta=9  试试看哪种写法更好，本地模型跑几十次看分布
[delegate] atwo=5  owta=0  把这三个文件的 import 统一改成 ESM
[self]     atwo=-3 owta=0  帮我看看这个 bug 为什么会出现
[expand]   atwo=0  owta=5  跑几十次看大多数情况下会不会都超时
[expand]   atwo=0  owta=9  对比几种缓存放法哪个更好，本地跑很多遍统计
[delegate] atwo=0  owta=-3 把这些结论整理成可核的报告交给别人验收
```

契约版本 `atwo-should/1` → `atwo-should/2`（新增 expandScore / expandSignals / pipe）。

`atwo should` 现在对 expand 直接打印**能真跑的命令**（`node owta/run-world.mjs --agents N --rounds R --lane ollama --root <世界目录>` + `owta stats` / `owta compare`），而不是一句建议。第一版我写成了 `owta report` —— 那个动词不存在，已核实 48 个动词后改正为 `stats` / `compare`。**编造命令比不给命令更坏。**

## 4. 流水线：owta 扩 → atwo 收

两边都强时不是二选一，是一条流水线：

1. `owta` 跑一个世界，出 N 个独立个体的候选 + 行为账本（谁读了什么、为什么这么选）。
2. 把候选当 atwo fanout 的单元，每份要求 `path:line` + `FALSIFY`。
3. atwo 的 assay + 父审裁决，产出可核结论。

这一步的价值在于：**owta 给的是「有多种可能」，atwo 给的是「这一种站得住」**。缺任何一环，结论要么单薄（只有一份），要么不可核（只有一堆候选）。

## 5. 已知限制（不粉饰）

- 分流判据是**词面**的，不是语义的。写成反讽或绕弯的表述会判错 —— 和 atwo 原有三条判据同一类缺陷。
- owta 侧产物**没有可核锚点**：`pollution` 里那批 `dispatch/cand-*` 就是它产的，没人能机械核。
- 流水线**还没真跑过一条完整的**。上面第 4 节是设计，不是实测。真跑需要 codebuddy 配额（现在是 429）或接受全部走 ollama。

## 6. 测试

- 新建 `test/should_owta.test.mjs` 13 条：三档 expand 触发 / need-verdict 不触发 / one-answer 不触发 / 机械改造不被抢走 / 上下文依赖仍 self / 两条路都强出流水线 / veto 优先 / 契约字段 / 代价是墙钟不是钱 / 人读版措辞 / 源码守卫（owta 信号不许写进 atwo score）。
- `test/should_gate.test.mjs` 21/21（契约版本断言同步到 /2）。
- `test/should_readonly.test.mjs` 14/14。
