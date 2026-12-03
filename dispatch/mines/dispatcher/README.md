# dispatcher 尺子（undici `test/dispatcher.js`）

## 实测（2026-12-03，本机）

| 跑法 | 结果 |
|---|---|
| 上游原版 `--ref` | **passed 2 / total 2 / fail 0** |
| 空壳 `exp/dispatcher/stub.cjs` | **fail 1**（`test/dispatcher.js` 直接红） |

首次跑法：沙箱把真仓 `_external/undici/lib` **整棵复制**进 tmp，候选覆盖
`lib/dispatcher/dispatcher.js`，`node_modules` junction 到真仓 —— 这样任何
`require('../core/symbols')` 都能真解析（不再像 coreutil 那样靠拼 core 文件）。

## 修正一条之前的错记

上一轮我曾写「参考 49/49、空壳也 49/49、此尺子无梯度（weak）」。
**那是错的，且在盘上从来没有这个目录**：`dispatch/mines/dispatcher/` 当时不存在。
真相是：`test/dispatcher.js` 只有 **2 个 top-level 用例**，49 是我用
`test(` 正则数出来的**断言/子测试行数**，不是 runner 报的数。
判分一律以 `node --test` 的汇总行为准（`pass N` / `fail N`），
不许拿正则数出来的数当用例数 —— 这条与 harvest 那次「用例数≠断言数」是同一个坑。

## 目前能证明什么

- 能证明：基类形状（`dispatch` 抛 `not implemented`、`close/destroy` 返 Promise、`Interceptor` 契约）
- 不能证明：任何真实派发行为（这个文件本身不测网络）

因此**计入「有梯度」但只算形状级真值**，不用于判行为正确性。
