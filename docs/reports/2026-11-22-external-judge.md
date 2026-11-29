# 外部判据实验：用 undici 自己的测试给我的进化循环打分

日期 2026-11-22 · 执行：DSH 会话

## 为什么要做

同一天里，quarry 给出过一个 **58/58 满分**的产物，实际把 2000ms 容差丢了。
判据是我写的，所以「满分」只证明它符合我的判据。要打破这个循环，只能让别人的测试当判官。

## 外部真值从哪来

- 仓库：`nodejs/undici@8.13.1`（911 文件，零运行时依赖）
- 判官：仓库自带的 `test/timers.js`（14 条断言，`@matteo.collina/tspl` 断言库、`node:test` 运行器）
- 被测单元：`lib/util/timers.js`（undici 的低分辨率定时器：`setTimeout` 500ms 粒度、`fastNow`、`kFastTimer`、`_idleStart`）
- 我没有改动这个测试的任何一个字符；它跑在隔离目录里，产物直接顶替单元文件。

## 基建（本轮新增）

`quarry/lib/external.mjs`：把外部仓库的一个单元做成 owta 能吃的题目
（搬单元闭包 + 搬测试 + 搬 `package.json`（决定 .js 是 CJS 还是 ESM）+ 搬 `node_modules` + 生成 `judge.mjs` + 生成只有导出名的种子）。
三个必修的坑：
1. 不搬 `package.json` → 父目录 `"type":"module"` 生效 → 测试里 `require` 直接报 `require is not defined`；
2. 只搬测试直接依赖不够（tspl 之外还要 `@sinonjs/fake-timers`）→ 改整包搬；
3. 生成种子会把单元文件覆盖成空壳 → 必须留 `__ref` 原版并在收尾恢复。

## 数据

| 对象 | 外部测试得分 |
|---|---|
| 空壳（只有函数名，无行为） | **0 / 14** |
| owta 第 0 代 | 0 / 14 |
| owta 第 1 代 | **6 / 14（0.429）** |
| 第 2 / 3 代 | 6 / 14（不再上升） |
| undici 原版实现 | 14 / 14（判官自检） |

运行参数：`--gens 4 --pop 2 --lane deepseek --no-bank`，总耗时 **12.2 秒**，产出 8 份候选。

`ascend 0.429`（有上升）、`diverge 0.553`（没塌缩）、`beat false`（没超过基线满分）。

## 失分点（8/14 红，全是同一个语义簇）

通过的是：基本 `setTimeout` 行为、`fastNow` 递进、1000ms 以内走原生定时器。

红的是 FastTimer 这一层：
- `setTimeout instantiates a FastTimer when delay is bigger than 1e3 ms`
- `a FastTimer will get a _idleStart value after short time`
- `a cleared FastTimer will reset the _idleStart value to -1`
- `a FastTimer can be cleared`
- `a cleared FastTimer can be refreshed`
- `refresh correctly with timeout > TICK_MS`
- `refresh correctly FastTimer with timeout > TICK_MS`
- `a FastTimer will only increment by the defined TICK_MS value`

一句话：**形状对了，语义没对** —— 它写出了能跑的定时器，但没有复现「把 500ms 粒度之外的定时器统一挂到一条 tick 链上、维护 `_idleStart`、支持 clear/refresh」这套设计。

## 这组数字说明了什么

1. 第一次有「我改不了的尺子」给出分数：**6/14，不是 14/14，也不是 0**。
2. 4 代内到 0.429 就不再涨 —— 和我之前在自家题目上「1–3 代命中满分」形成对照，说明自家题目的判据偏松（或题面泄了底）。
3. 12 秒跑完 8 份候选，成本可以忽略，这个实验可以反复做。
