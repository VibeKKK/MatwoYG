# 红点回头 + 提交回执（2026-11-25 凌晨）

两件都是「把已经有的判断接成一个环」，不是新能力。

## 一、提交回执 `atwo dispatch --submit <目录>`

`lib/adapter.mjs` 新增 `SUBMIT_CONTRACT='matwoyg-submit/1'` / `submit()` / `formatReceipt()`，`atwo.mjs` 接 `--submit`（`lib/cli-spec.mjs` 同步登记）。

适配层原来只有 ingest（收）和 emit（递），缺中间那一步：**向上游回一句话**。没有回执的交付只是把东西扔出去 —— 上游没法说「为什么不收」。

三档 verdict 与五类 code：

| verdict | 条件 | 含义 |
|---|---|---|
| rejected | 0 份产物 | 退回 |
| partial | 有产物，0 份 useful | **有货但没人用**，不是「差不多可以了」 |
| accepted | ≥1 份 useful | 收下 |

每条不收都带 `code + ask`（要它拿什么来）：`unreadable` / `no-products` / `nobody-used-it` / `not-reproducible` / `no-verdict`。回执落 `<目录>/out/receipt.json`（tempfile + rename 原子替换）。`next` 只给一条最省力的下一步 —— 多给等于让人自己挑。

真跑（`owta-det-20x50`，996 次动作 / 70 份产物）：

```
提交回执 · 收下有保留 · owta c2ef6fc95274
  计数：产物 70 / 有用 0 / 动作 996
  为什么不收（2 条）：
    [nobody-used-it] 70 份产物没有一份被别人用过（引用核得过 + 有人读过）；没人用的产物不算交付
    [not-reproducible] 没记 seed / 没钉快照 —— 同一份东西第二次做不出来，验收方只能相信这一次
  下一条：先让一个人读一份产物（land/l1/ag19.det-r1.md）—— 读是这个世界唯一免费的动作。
```

`test/submit_receipt.test.mjs` 8/8。

## 二、红点回头 `atwo redloop`

`lib/redloop.mjs`（约 175 行）。这是「自动化」里唯一能机器判的那一半：

```
跑闸门 → 取红点原文 → 出任务书 →（--apply 时）派活 → 再跑闸门 → 判有没有改善
```

**三处硬闸**（都是判据，不是劝）：

1. **轮数上限**：默认 3，硬顶 9。没有上限的自动完善一定优化「它自己觉得像做完了」。
2. **同一红点两轮没变 → 停**（`no-progress`）。判据是红点的 key（step + 去掉耗时的 detail，sha 前 12 位）—— 所以 detail 里的 `123ms` 必须剥掉，否则每轮 key 都不同，永远判不出没改善。
3. **尺子被改 → 立刻停**（`ruler-touched`）。`RULER_FILES = lib/gate.mjs / assay/tests.mjs / vm/oracle-contract.json / lib/pregate.mjs / lib/should.mjs` + `test/` 前缀。派完活立刻查 `git status --porcelain`，命中就中止并回滚建议。**让它改尺子，三分钟就能全绿。**

缺省**不派活**（`advised-only`）：自动改文件的权力不该是默认行为。要真跑加 `--apply`（走 `atwo patch`，落 worktree，不直接改主仓）。

每轮落账 `.atw/redloop/<stamp>.jsonl`：没有账的自动完善，第四轮一定会重犯第一轮。

### 第一次真跑就抓到真错

```
红点回头 · 停在 advised-only · 1/3 轮
  第 1 轮  closure  → advised
      [closure] 闭包里有 1 个文件从没被 git 跟踪（别人 clone 下来会 ERR_MODULE_NOT_FOUND）：lib/redloop.mjs
```

`lib/redloop.mjs` 是我刚写的新文件、没 `git add` —— 和 2026-11-21 那次 HEAD 不自洽是同一类错。`git add` 后复跑 `红点回头 · 绿了 · 1/3 轮`。

`test/redloop.test.mjs` 9/9。

## 三、验收

```
node atwo.mjs redloop                      → 绿了 · 1/3 轮
node atwo.mjs gate --no-tests              → 十步全绿 20476ms（closure 146 文件 / syntax 199 文件）
node --test test/submit_receipt.test.mjs   → 8/8
node --test test/redloop.test.mjs          → 9/9
```

## 四、这一轮没做的三件（附理由）

1. **决策层 4 动词**（propose/challenge/settle/record）：设计定了，没写。理由：它的 `settle` 要一个价值函数，而外部真值仍是 0 条 —— 现在写出来只会是「AI 自己出题自己判分」的第四份实现，和 83% 散文同源。**先把真值补上比先有决策层重要。**
2. **Rebellion 接适配层**（现在 `grep -rln adapter rebellion/` = 0 命中）：该接，但接了要重跑 7 发弹药并重写覆盖表，是本轮时间外的一整件。
3. **适配层搬出 atwo 仓库**：这是目录重构，会让 100 多个 import 路径同时变；共享工作区里做这个等于给别人埋雷。需要单独一轮 + 对方知情。

## 五、一句话

这一轮补的是**闭环的两端**：下游能收到「为什么不收」（submit），上游能收到「该改哪」（redloop）。中间那个「谁来定做什么」仍然空着 —— 那是决策层，也是唯一一个我不建议现在做的。
