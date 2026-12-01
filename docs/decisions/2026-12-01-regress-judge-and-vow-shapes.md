# 从 git 历史造判官挂成动词 · 许愿机写死只吃九种句式（2026-12-01）

## 为什么做

用户 m04065「可以」批准三件：修掉两个红（vow 的 cost 破契约、closure 缺跟踪）、把 `lib/regress.mjs` 挂成动词并真跑 3 个历史 commit、vow 扩可数约束识别或明说句式。

## 1. `atwo regress` 两个子命令

```
atwo regress scan [--limit N] [--repo DIR] [--json]
atwo regress judge <sha> --cmd "<在树里跑的命令>" [--timeout ms] [--repo DIR] [--json]
```

- `scan` 走 `lib/regress.mjs` 的 `scanGitHistory`：找「改了源码却没改测试」的 commit —— 那些修复没留下尺子。
- `judge` 走 `judgeCandidate` 三判据：**坏版本红 → 好版本绿 → 把修复反变异回去必须再红**。三条缺一条都不算通过：
  - 坏树也绿 = `no-gradient`（这条题量不到那个 bug）
  - 好树也红 = `good-also-red`（红的原因不是这个 bug）
  - 变异不成功 = `mutate-failed`；变异后还绿 = `cheat`（测试没盯住，或作弊）
- 隔离：两棵树用 `git worktree add --detach` 建在 `.atw/regress/<sha8>-<tag>-bad|good/<rev>`，跑完 `worktree remove --force` + `worktree prune`，**主工作树一次都没被碰过**。
- 退出码：通过 0；判出红（no-gradient / cheat / good-also-red / mutate-failed）exit 4；缺参数 exit 2。

### 三个真洞（都是实跑才发现的）

1. **`--json` 打了两份 JSON**：动词自己写一份、`atwo.mjs` 主函数又包一层 `{ok,verb,exitCode,data,log}` → 下游 `JSON.parse` 直接失败。改法：动词只填 `RESULT.data`，JSON 出口只有主函数一处。
2. **仓库根取错**：工厂默认 `cwd` 是 atwo 自己的安装目录，于是 `--repo` 一省略，判官量的是 MG 自己那个仓库。改法：默认 `process.cwd()`。
3. **两棵临时树只删了一半**：`exportTree` 会在 destRoot 下再套一层 rev 目录，`rmTree(path.dirname(dir))` 只删掉 bad 那半截。改法：按 `destRoot` 删两次 + `worktree prune`。

### 验收（全部真跑）

| 场景 | 结果 |
|---|---|
| 合成仓库（初始把加法写成减法，修复提交改回来，两边都没测试） | `verified`，facts 四步全对 |
| 同一提交、传感器换成「永远 exit 0」 | `no-gradient`，exit 4 |
| `test/regress_cli.test.mjs` | **15 passed / 0 failed**（三值逻辑用桩 + 真 git 端到端 + 清理检查） |
| `atwo regress scan --limit 120`（真仓库） | 10 条候选 |

### 最重要的结论：现成测试量不到那些 commit

拿仓库里现成的测试当传感器判 3 个候选 commit，**三个全是 `no-gradient`（坏树上也绿）**：

```
717b2e77 + test/outcome.test.mjs       → no-gradient
3814f3c1 + test/outcome_scan.test.mjs  → no-gradient
f6ece169 + test/fanout.test.mjs        → no-gradient
```

含义很直接：**「改了代码没补测试」的 commit，仓库里没有任何一条现成测试盯得住它们的改动**。要判它们，必须按 diff 现写断言 —— 这正是这个模块存在的理由，也是 VOW 把愿望翻成可判条目的下一站。

对照组：给 `a175f5b fix(fanout): 降级票在屏幕上和「父审没回」分开` 按 diff 手写一条传感器（断言 `downgradedNote` 的三种行为），judge 立刻给出真实 `verified`（坏红 / 好绿 / 反变异成 / 变异后红）。所以问题不在判官，在**有没有人写那条断言**。

## 2. `vow` 补两类识别 + 写死只吃九种句式

原症状：`atwo vow "把仓库地图的字符预算从 3000 提到 4000，并保证截断时仍写明还有几个没进地图"` → `items: []`，理由「没有认出任何可数的约束」。这句话恰恰是全仓最可数的一句话。

补的两类：

| id | kind | 认什么 | 例子 |
|---|---|---|---|
| `number` | threshold | 数值门槛（旧值/新值/上下限） | 从 3000 提到 4000、不超过 200ms、共 3 条 |
| `disclose` | report | 可数披露（截断/跳过时必须给出数字） | 写明还有几个没进、提示失败多少条 |

同时导出 `VOW_SHAPES`（九种句式清单）并写进「认不出」的理由里：认不出来就把「只吃这几种」原样告诉人，**不许硬编一条像样的条目**。

验收：`test/vow.test.mjs` **20 passed / 0 failed**（真实那句话认出两类 / 认不出时列全九种 / 命名·次序·筛选各认一次 / 每条都必须 `needsJudge:true, judged:false` / 空愿望说人话 / 人类输出可读）。

## 3. 闸门自己写账（顺带修的）

`.atw/gate.log` 原来只有计划任务 `AtwoGate` 在写，人手跑 `atwo gate` 不落账 → `tools/score.mjs` 的 `J9e`（「闸门最近一次跑完是绿的」）读到的永远是定时任务那次的旧结果，于是刚跑完全绿也照红。
改法：`cmdGate` 在非 `--json` 时把 `formatGate(r)` 追加到 `.atw/gate.log`（`--no-log` 可关，写不进去也不影响结论）。

## 4. rubric 升 v8（34 → 40 条）

新增三条，都能真变红：

- `J17` 跑 `node test/regress_cli.test.mjs`（判官的三态本身要被验）
- `J17e` 查 `.atw/proofs.jsonl` 有成功真跑（账本里一条都没有 = 没人跑过）
- `J18` 拿真实那句愿望喂 `vow`，要求输出「可判条目 2 条」（这条在改之前是红的）

分数：v7 91.8 → v8 **94.9 / 100**（权重 149/157）；判卷侧 90.9（22/23）、干活侧 100、组织侧 100；唯一红仍是 `J10e`（没有任何人工复核记录，只能人来补）。

## 还没做

- `regress` 只判「单条命令」的梯度；一次判多个候选、按 commit 批量造判官没做。
- 传感器还得人（或子会话）按 diff 手写 —— 自动生成断言是 owta 进化环那侧的事，这里只提供判据与隔离。
- `vow` 认不出「时间段/区间」这类（如「上午的归上午」），也确实不该猜。
