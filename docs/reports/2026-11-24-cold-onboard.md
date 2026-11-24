# 冷启动实测：从 clone 到第一条派活，人要动手几次

> 2026-11-24 · 用 MG 自己测自己 · 环境 win32 x64 / node v24.21.0
> 方法：`git worktree add --detach HEAD` 得到不含任何未提交改动的干净检出，只在里面跑命令。

## 结论先写

**人要动手 3 次，而且第 8 步（拿到可核结论）走不通。**

| 步 | 做什么 | 人要动手 | 实测 |
|---|---|---|---|
| 1 | `git worktree add --detach HEAD` | 0 | 793 文件 |
| 2 | `node atwo.mjs` 裸命令 | 0 | **第一步就崩**（见事故一） |
| 3 | `atwo try` 自检 | 0 | 93ms · 闭包 140 文件 / 三值判定 / 并发上限 全绿 |
| 4 | `atwo doctor` | 0 | 给出通道状态 + 每个缺口的修复命令 |
| 5 | 拉起本地 ollama | **1 次** | doctor 说「没在听」，但不会自己拉；3.2s 拉起 |
| 6 | 签授权书 | **1 次** | 派活时警告「这次按默认放行，边界没有生效」，并给出 `atwo grant set` 全命令 |
| 7 | 第一次派活被自己的闸门挡 | **1 次** | `fanout --parts 2` 判 `self` 拒跑，要人知道 `--force-should` |
| 8 | 拿到可核结论 | 0 | **不通**：ollama 父审说不出「文件:行」→ 2 路全部降级 `unrevd` |

## 事故一：HEAD 上的 atwo 根本启动不了

```
SyntaxError: The requested module './lib/dispatch-cli.mjs'
  does not provide an export named 'formatPick'
```

根因不是环境问题，是**提交不自洽**：HEAD 的 `atwo.mjs:16` 已经 import 了 `formatPick` / `pickRun`，
但这两个的实现（`lib/dispatch.mjs` 的 `formatPick` `rankCandidates` `arbitrate` `tryCompose` `judgedGap`，
`lib/dispatch-cli.mjs` 的 `readCandidates` `pickRun`）全部还躺在工作区没提交。

为什么 gate 没抓到：**`exports` 步只查工作区内部一致，不查 HEAD 是否自洽**。工作区里两个文件都在，所以一直是绿的。
这与此前「干净检出 110/110」那次不矛盾 —— 那次 HEAD 是好的，坏是后来才坏的。

→ 已修 `dafd210`（只补这两个配套文件，不动 atwo.mjs）。

## 事故二：doctor 的漂移段只在工作区

`lib/drift.mjs` 已入库，但调用它的三行写在 `atwo.mjs` 里而 atwo.mjs 没提交 →
干净检出跑 `atwo doctor` 看不到「会悄悄失效的」那一节。同一类问题，同一个根因：**改了但没进库的接线**。

→ 已修 `5ad512e`。

## 第 8 步为什么不通（这一条比前两条重要）

干净检出真派活（`--parts 2 --lanes ollama --review-lane ollama --force-should`）：

```
  ✓ child-2 [ollama] 9.5s 35 字
  ✓ child-1 [ollama] 12.2s 41 字
  ↻ child-1 机械闸门判死（EVIDENCE 没有「文件:行」，不可核对），不等父审当场重发
  ✓ child-1 [ollama] 3.8s 47 字
  ✓ 父审片 1/1（child-2,child-1）
  child-1  unrevd  父审判了 REVISE 但理由里没有可核对的「文件:行」，降级为没结论
  child-2  unrevd  同上
汇总：unreviewed（0 过 / 0 重做 / 2 没票）
```

链路全通（机械闸门抓到一次、投机重发救回来了），但**结论层是空的**：
父审本身说不出可核对的行号，于是它每一次 REVISE 都被降级。
这不是 bug —— 「拒必须指向比它更硬的第三方」这条判据在正确执行。
问题是：**在这台机器当前能用的通道上（ollama 8B / codebuddy 配额 429 / GUI 三通道不能读文件），
没有一条通道同时具备「能读源码」和「能说出位置」两个能力。**

## 已做的改动（都在这一轮）

1. `lib/fanout-cli.mjs` 的 should 拦截从两行冷话改成三行实话：
   `不应派：<理由>` / `这不是禁止，是劝 —— 这类活实测负收益` / `想先看它怎么跑：在原命令后面加 --force-should`。
   原来只说「真要对: 加 --force-should」，第一次用的人会把它读成报错。
2. `atwo.mjs` 裸命令的「下一步」补第四行：`atwo fanout "…" --dry-run`（先看派几路、跑多久，不花钱不写盘）。
   原来的三条下一步里，没有一条能告诉人「第一次派活会先被闸门挡」。

## 下一步我不建议做的

- **不建议**现在做 `doctor --fix` 自动拉起 ollama：拉起容易，回滚难；
  现在连「拉起 ollama」都还没写成幂等脚本，自动修等于制造「修坏了也不知道」的新失效。
- **不建议**为了第 8 步能通而放宽 assay 的「文件:行」判据：那条判据正是唯一抓到编造行号的闸门（8B 编过 `lib/fanout.mjs:135`）。
  该做的是换通道，不是降标准。

## 该做的下一步

把 lane 标识从 `通道` 扩成 `通道:模型`，让 GUI 三通道（能读自己工作区）各开独立 user-data-dir、各钉一个异源模型 ——
这是唯一已知能让第 8 步通的路，也是「异源父审 4 通道只有 1 个真能用」的解法。