# atwo realbatch：把「言行一致」仪器接到真产物上

日期：2026-11-23　动词：`atwo realbatch`　契约：`atwo-real-batch/1`

## 为什么做这个

`lib/consistency.mjs` 那台「言行一致」仪器在这之前只量过 owta 沙盒里的个体。
atwo 自己产出 197 路真实 fanout 产物，却从没被这台仪器量过一次 —— 判定链在，被判定物不在。

## 派活层拒了，验证层收了

`atwo should` 对这次任务判 `verdict: self`（`needs-context -3`、`judgment -3`，理由「依赖我脑里的上下文；判断类」），
`atwo fanout` 直接以退出码 3 拒派。于是「用 atwo 实现」的实际形态是：自己写代码，atwo 全程验收 ——
九步 gate、accept 五层、contract 冻结表、163 项全量测试。

## 接口

| 导出 | 作用 |
| --- | --- |
| `segmentsOf(text)` | 切 ANSWER / EVIDENCE / FALSIFY / WHY 四段；`--- raw ---` 之后一律丢弃；缺段给空串不抛 |
| `claimOf(seg)` | claim 只取 ANSWER + WHY —— 证据不能给自己作证 |
| `lineRefs(text)` | 抓 `path:line`，补上 consistency 丢掉的行号 |
| `auditBatch(dir, {root})` | 逐路判定 + totals |
| `formatRealBatch(r)` | 每路一行 + 合计 |

## 三条设计决定

1. **判定只在一处**：verdict 全部来自 `lib/consistency.mjs` 的 `check()`，adapter 只喂数据（测试有源码守卫）。
2. **盘上查不到 ≠ 编造**：任务输入文件与被清掉的临时产物都落在那里。曾经把 194 处全判成编造，是假阳性。
3. **行号超界才是硬证据**：文件在、行号超了，强制折算不一致。

## 全量读数（60 批 / 197 路）

```
批次 60 · 产物 197 路 · 可量 197
有引用 114 · 零引用 83 → 可核覆盖 57.9%
核了 197 条 · 一致 4 / 不一致 7 / 核不动 186
行号超界 0 处 · 批次 0
```

**可核率 5.6%（11/197）。** 186 路真实产物里没有一条断言能被机械核对 —— 它们不撒谎，只是说的话没法核。

按 mtime 排最近 6 批（全部是 ollama qwen3:8b 跑的）引用数全为 0；能核的都是 11-17 那批 codebuddy 产物。
这不是通道好坏问题，是**小模型写不出可核的引用** —— 它的产物天然无法进入分母。

## 顺手修的两个真红

- `lib/cli-spec.mjs` 的 `cost: 'free'` 不在允许集 `none/io/spawn` → `atwo_cli_spec` 红。改成 `none`。
- `test/sandbox_worktree.test.mjs` 断言 `git worktree list` 里不含 `atwo-wt-` 前缀 —— 共享工作区里历史残留
  （`atwo-wt-10252-2-d76311`、`D:/tmp-flaky/wt-verify`）让这条永远红。判据改成「本次刚建的那条不在了」，
  并清掉两条残留。这是判据写错了，不是功能坏了。

## 验收

```
atwo gate --no-tests --files ... → 九步全绿 7260ms
test/real_batch.test.mjs        → 11/11
test/contract_freeze.test.mjs   → 16/16
node test/all.mjs               → 163/163 · 439.4s · RC=0
```