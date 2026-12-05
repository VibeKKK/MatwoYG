# 已知限制（KNOWN-LIMITS）

记录「我们知道它不稳 / 不完美，并有证据」的地方。写进来的目的是**不让下一次误把环境问题当成逻辑红**。

## 1. 全量回归在本机 4 路并行下不是稳定绿

实测记录（2026-12-05）：

| 跑法 | 结果 | 判读 |
|---|---|---|
| `node test/all.mjs --quiet`（默认 4 路） | 271 文件里 `regress_live.test.mjs` 偶发红，形态有 `code=143`（SIGTERM）与 `code=3221225794`（0xC0000142 DLL 初始化失败） | 环境性：并行火力下进程起不来 / 被硬超时打断，不是判据红 |
| `node test/regress_live.test.mjs` 单跑 | **65 通过 / 0 失败**（连续三次） | 逻辑是绿的 |
| `node test/contract_freeze.test.mjs` 单跑 | **16 通过 / 0 失败** | 逻辑是绿的 |
| `TEST_PARALLEL=2 node test/all.mjs --quiet` | **1500s 未跑完，超时** | 降并行不是解法：单文件慢下来后总时长爆炸 |

已做的缓解（不掩盖真实失败）：

- `exp/regress/run.mjs` 的 `runAt` 外层超时 120s → **300s**（必须大于候选内层 180s，否则 `code=143` 是假红）。
- `runAt` 只对 **0xC0000142** 重试一次，其它退出码照红。
- `regress_live` 已在 `test/all.mjs` 的独占队列里串行跑。

仍存在的风险：**并行火力足够大时，`59e2f2d` / `fc6478ea` 会有一次环境性红**。判读规矩：
先单跑该文件；单跑绿 → 记环境红，不算回归；单跑红 → 才是真的。

## 2. 判官层面的两个已知盲区

- `dispatch/mines/proxy-agent` 的 https 目标：我们的实现**没有接 CONNECT 隧道**，显式抛错（不静默降级成明文转发）。所以真链路 10 条里「https 不静默成功」是过的，但「https 能通」从未被验证。
- `undici` 的 CJS 模块族（`memory-cache-store` 20 例）：`stubOf` 只造 ESM 桩，CJS 矿脉需要 `carve/judge/evolve` 走 `.cjs` 支线，尚未打通。

## 3. 超时口径必须分层

一次 143 的教训：**外层超时必须大于内层**。

| 层 | 位置 | 值 |
|---|---|---|
| 候选判官内部起 `atwo gate` | `exp/regress/cand_*.test.mjs` | 180s |
| 驱动跑候选测试 | `exp/regress/run.mjs` 的 `runAt` | 300s（本轮从 120s 提上来） |
| 测试文件整体 | `test/regress_live.test.mjs` 的 spawn | 300s |
| 全量运行器的单文件上限 | `test/all.mjs` 的 `SLOW_MS` | 300000（`regress_live` 已登记） |

任何一层小于上一层需求，都会得到「看起来像判据出错」的假红。
