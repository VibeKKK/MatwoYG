# 成本账：从「记了但全是 0」到「三档来源 + 真测占比」

日期：2026-11-22　作者：dsh-work-replace　状态：已落地，160/160 测试全绿

## 为什么要做

用户问「同类型产品效率怎么样」时我能报 Codex $7.47 / Claude Code $12.39 一个任务（nops.io, 2026-09），
却报不出**我自己**一个任务多少钱。`atwo cost` 能跑，但账本上 8 条全是 `tokensIn:0 tokensOut:0 usd:0`，
备注写着「token 未采集（CLI json 无稳定 usage 字段）」。

## 三重断裂（侦查结论）

| 断在哪 | 事实 |
|---|---|
| 采集器写了没人读 | `agents/codebuddy.mjs:229` 早就返回 `usage:{in,out}`，但没有任何记账代码读它 |
| 主路径一分没记 | `appendCost` 只有 `lib/pool-cli.mjs:61` 与 `lib/queue-cli.mjs:58` 两处调用；**`lib/fanout-run.mjs`（最大的花钱口）一次没接** |
| 唯一的稳数据被丢掉 | `agents/ollama.mjs:77` 只取 `eval_count`，`prompt_eval_count` 从来没进过账 |

实测：`askOllama` 的 `/api/generate` 回 `prompt_eval_count 23 / eval_count 29 / prompt_eval_cached_count`。
账上 `in=0` 不是「没花」，是「没采」。

## 改了什么

### 1. 采集分三档，来源写进账

- `measured`：通道自己报了 `usage.in/out` 且非双 0（ollama 稳定给；codebuddy 看版本）
- `estimated`：拿不到就按 `FIXED_IN_TOKENS[lane] + ceil(promptChars/3.2)` / `ceil(outChars/2.6)` 估
  - `codebuddy: 7633`（来自 `agents/codebuddy.mjs` 注释的 2026-11-13 实测：`--tools "default"` 23130 / `"Write,Edit,Read"` 7633 / `""` 6175）
  - `ollama: 0`（HTTP 无系统提示，实测 23 tokens 全是 prompt）
- `unknown`：失败且连 prompt 长度都不知道

**为什么必须分档**：三档混着平均就是自欺。所以账里存 `source` 字段，`atwo cost` 第二行直接打出
`token 真测 43%  measured=6 estimated=0 unknown=8` —— 读账的人有权知道这一行是量的还是猜的。

### 2. 主路径三处接上

| 位置 | kind | 说明 |
|---|---|---|
| `lib/fanout-run.mjs:169` | `fanout-child` | 每一路子会话 |
| `lib/fanout-run.mjs:355` | `fanout-plan` | 父审两阶段计划（army 用） |
| `lib/fanout-run.mjs:438` | `fanout-review` | 父审主调用（常常是整批最贵的一次） |
| `lib/writeback.mjs:146` | `patch-child` | patch 子会话；lane 拿不到（ask 是注入的），记 `patch` 不编假通道名 |

三处都包 `try/catch`：记账失败不该让一整路白跑，也不该让一个补丁白做。

### 3. 两个「账虽记了但看不出是谁花的」修正

- **model**：调用方没给就采通道自己报的（`r.model`）。不改的话账上全是 `default`，一份账只记了总数。
- **taskId**：`ATWO_RUN_ID` 只有长任务入口会写，普通 fanout 拿不到 → 补一个进程内批次号
  `ATWO_COST_TASK = fanout-<UTC紧凑时间戳>`。**故意不复用 ATWO_RUN_ID**：那会顺手打开 checkpoint（跑测会多出一堆 chk 目录）。

## 真跑验证（ollama 通道，因为 codebuddy 配额 429 已耗尽）

```
atwo fanout "用一句话说明什么是竞态条件" --parts 2 --lanes ollama --review-lane ollama --follow
```

落盘三行，全部 `source: "measured"`：

```json
{"taskId":"fanout-20261121132346","kind":"fanout-child","lane":"ollama","model":"qwen3:8b","tokensIn":167,"tokensOut":58,"source":"measured"}
{"taskId":"fanout-20261121132346","kind":"fanout-child","lane":"ollama","model":"qwen3:8b","tokensIn":167,"tokensOut":67,"source":"measured"}
{"taskId":"fanout-20261121132346","kind":"fanout-review","lane":"ollama","model":"qwen3:8b","tokensIn":646,"tokensOut":58,"source":"measured"}
```

`atwo cost` 汇总：`total calls=14 72.20s in=1916 out=325 $0.0014` / `token 真测 43% measured=6 unknown=8`。

## 一个被抓出来的污染（比功能更值得记）

跑第一次全量测试后账本从 14 行变成 **218 行** —— 测试注入的假 ask 走同一条记账路径，
几百条 0.1ms 的「调用」把真账埋了。

修法不是「测试里加判断」，而是给账本本身一个闸：`ATWO_COST=0` 时 `recordAsk` 一个字不写，
`test/all.mjs` 统一给子进程设上。真账本已清理（备份 `memory/cost.polluted-20261121.jsonl.bak` 218 行留证）。

**判据**：任何「记录现实」的代码，测试都不该往里写。测的时候它是假现实。

## 顺手补的两个既有红

- `test/contract_freeze.test.mjs`：`landed` 动词在 f423b58 加了却漏登冻结表 → 表里 39 / 实际 40。
  补登并写明「冻结测试因此红了一整个提交周期，恰好证明这张表在起作用」。
- `test/done_gate.test.mjs`：断言「输出里有 closure 字样」—— 那是**排版断言**。
  done 内嵌 gate 走 compact 汇总（只打「闸门 ✓ 九步全绿 · 耗时」），逐条明细只在 `atwo gate` 详细模式。
  改成断言「gate 真被调起来并出了结论」。

## 现在的诚实口径

- 一次 fanout（2 路 + 父审，ollama）：约 1000 tokens in / 180 out，$0.0004 量级。
- codebuddy 那条通道的账仍是 estimated（本机 CLI json 不给 usage），$ 数偏保守 —— 高估不低估。
- **真测比例 43% 是我现在能给的诚实数字**：14 条账里 6 条是量的，8 条是早期未采集的历史遗留。
  以后每跑一次都只增 measured。
