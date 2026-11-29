# 中间适配层：从「没有归属」到「等一次对照实验」

日期：2026-11-23 · 归属：rank2（本工作区）· 用户令：m18498「可以开始做中间适配层了，依据你的记忆和另一个工作区的记忆去做，用atwo和owta」

## 一句话结论

层建成了、闸门全绿、23 条判据测试过；**它现在只给等权，因为它拒绝在没有可比观测时假装打平** —— 而这个世界的真实状态就是「两边都还没产出可以放上同一张桌子的观测」。

## 形态（为什么是这三个文件，不是一个大模块）

| 文件 | 职责 | 硬约束 |
|---|---|---|
| `lib/dispatch.mjs` | 纯函数：成对、单位代价、三值机判档、配比、判死检验 | 无 IO / 无 Date / 无 random（测试用源码守卫强制）；阈值只从 `vm/oracle-contract.json` 读 |
| `lib/dispatch-cli.mjs` | 采集与落表：读 `memory/cost.jsonl`、读 `.atw/fanout` 真值代理、读 owta 世界代价账 | 只认 `source=measured/external`；采不到就报 gap，不回等权装作结论 |
| `dispatch/weights.json` | 人可 diff 的配比表 | `contract: atwo-dispatch/1`，契约不符直接抛错，不许静默兼容 |

`atwo dispatch [--owta-root PATH]` 是唯一入口。**依据不足退出码仍是 0** —— 降级不是错误，装成有结论才是。

## 两条硬约束（用户 2026-11-18 手稿定的，原样执行）

1. **只加权，不合并**：中间层不改 atwo / owta 任何内部判定，只输出「这一类活该往哪边偏」。`policies.onlyWeightNotMerge = true`，`policies.executes = false`。
2. **依据只能来自结算数据，不许工具自报**：`evidenceSources = [external, measured]`，`rejectedSources = [self]`。工具自己说「我这路很好」一律降级成 `evidence-self-only`，不进权重。

## 本轮最重要的真发现：三值机的 `value` 判的是「能不能判」，不是「判成什么」

```
judge({ z: [-2.93, -2.81, -3.02, -2.74, -2.87, -2.96, -2.63, -3.00, -2.89] })
→ { value: 1, confidence: 0.994, details: { stats: { meanZ: -2.914 } } }
```

九个证据全说「owta 明显更便宜」，`value` 却回 `+1` —— 因为契约里 `strength = tanh(|meanZ|)`，**取了绝对值**。它回答的是「证据够不够强」，不是「谁更好」。

把它当方向用，就会得出「owta 便宜 → 偏 atwo」这种反的结论。修法：`directionOf(meanZ)` 读 `details.stats.meanZ` 的符号（不是顶层字段 —— 这也踩过一次：读 `j.meanZ` 拿到 `undefined`，方向永远算成平）。

再补一道：`j.value <= 0 || dir === 0` 时配比回 `even`。拿一份「判不了」去调权，等于把噪音写进表。

## 采集：三条连线，两条现在拿不到数

| 侧 | 数据源 | 缺点 | 现状 |
|---|---|---|---|
| atwo 代价 | `memory/cost.jsonl`（`source=measured`） | 有墙钟和 token，**没有 verified** | 通 |
| atwo 真值 | `.atw/fanout/*` 的 `auditBatch` 读数（`consistent`） | 245 批里**没有一批的断言能被机械核对** | 连线通、真值为 0 |
| owta 代价 | `<root>/o/ledger/cost.jsonl`（新建 `owta/lib/costlog.mjs`） | **token 不采，如实记 0** | 通，已真跑 3 轮落账 |

### 修的一个真 bug：两边永远对不上账
成本账的 `taskId` 曾是 `fanout-` + `toISOString()`（**UTC、无横杠**），批次目录名是本地时间（`20261123-152605`，**有横杠**）。时区差 8 小时 + 格式不同 → 「这批花了多少」与「这批产出了什么」永远配不上，单位代价永远算不出来。
修法：`lib/fanout-cli.mjs` 建完目录后写 `process.env.ATWO_COST_TASK = path.basename(dir)`，`fanout-run.mjs` 原有的兜底自然让位。真跑验证：新记录 `taskId: "20261123-152605"` 与目录同名。

### 修的第二个坑：owta 的代价账写错了世界层级
世界内容在 `<root>/o/` 下（`worldRoot`），`history.log` 在那儿。第一版把 `cost.jsonl` 写到 `<root>/ledger/` → 造出第二个「世界在哪」的答案。这套系统已经因为「两个入口对世界在哪有不同答案」吃过一次亏（`run-world.mjs` 只认 `--root` 不认 `OWTA_ROOT`）。已移进 `<root>/o/ledger/cost.jsonl`。
顺带一个：`history.log` 的 `round` 是 **0-based**（首轮记 0），而轮循环变量 `r` 也是 0-based —— 写成 `r + 1` 会让 `actions` 恒为 0，看起来像「世界没人动」。

## 真跑输出（这就是当前世界的读数，没修饰）

```
atwo dispatch --owta-root D:/tmp-flaky/owta-costprobe
[配比] atwo 50.0% / owta 50.0% · 降级：no-external-evidence
  · fanout-child → atwo 50.0% / owta 50.0%　这一族还没有两边都跑过的可比观测
  · fanout-review → atwo 50.0% / owta 50.0%　这一族还没有两边都跑过的可比观测
  · world → atwo 50.0% / owta 50.0%　这一族还没有两边都跑过的可比观测
  只加权不合并；依据只吃 external/measured；执行权仍在 atwo / owta 各自手里
  ! 有 6 条成本记录对应的批次在盘上，但产物里一条断言都核不动 —— 有代价、没真值
  ! 有 6 条成本记录的批次号在 .atw/fanout 里找不到（army/patch 或改造前的 UTC 批次号）
  ! owta 侧 token 未采（记 0）—— 它的单位代价只算墙钟，跨工具比时对 owta 不利
```

## 为什么「配对」现在还配不上 —— 这是设计，不是缺陷

`pairOf` 要求**同 family + 同 task** 两边都在。这挡住了一件很危险的事：拿「owta 这个世界的第 1 轮」去和「atwo 那次 fanout」配成 A/B —— 它们跑的根本不是同一件事。
所以 owta 的任务键写成 `<世界名>#r<轮次>`：两个不同世界跑的不是同一件事，跨世界不许配对（有测试钉住）。

**真正的可比族只有一个：验证一个猜想。** owta 用世界模拟去验，atwo 用多路派发去验，两边都能产出「可机械核对的结论条数」。这一族现在 0 对 —— 缺的不是代码，是一次真正的对照实验。

## 判死标准（已写进配比表的 `killCriteria`，不是口头承诺）

固定 100% atwo / 固定 100% owta / 调度 三者在 holdout 族上比，调度不显著优于最好的固定策略（`minGain = 0.05`）= 过度设计，砍掉。`killCheck` 三态：`kept` / `over-designed` / `insufficient`（缺样本时**不猜结论**）。

## 验收

```
test/dispatch.test.mjs        → 23/23
atwo gate --no-tests --files  → 九步全绿 7142ms（closure 124 文件全在）
```

## 留下的洞（下一步的入口）

1. **atwo 侧 `verified` 恒为 0**：245 批产物没有一批的断言能核 —— 这是 `realbatch` 早就量出来的结论（可核率 5.6%），中间层只是把它变成了「算不出单位代价」这个后果。要动的是产物契约（FALSIFY 强制至少一条 `path:line`），不是中间层。
2. **owta 侧 token 没采**：跨工具比时对 owta 不利，如实记 0 并在降级里点名。
3. **Ground 外部真值仍是 0**：`verified` 现在用的是「产物自报且能被机械核对」的断言数，**不是** Ground。名字里写清楚了，别让人以为外部真值已经接上了。
---

# 追加：选择与整合（dsh-lead，2026-11-23 16:20）

用户在这份报告之后补了一条，它改变了这一层的性质：

> 「他在 atwo 和 owta 中间，这两者都要经过他，那么中间适配层就还需要有选择和整合的功能，
> 运用多种进制机器混合判断将 atwo 和 owta 产生的代码判断并且选择或是拼合」

原实现只有「配比」（给一类活定信谁多一点）。配比回答不了「这两份代码我采纳哪一份、能不能合」。补的就是这一截。

## 三条轴，别混

| 轴 | 输入 | 输出 | 会不会动产出 |
|---|---|---|---|
| 配比 `allocate` | 族级观测（成本 + 真值代理） | 权重 50/50 … 80/20 | 不动 |
| 择优 `rankCandidates` | 两份已产出的候选 + 四扇区读数 | 采纳哪一份 + 淘汰理由 | 不动，只挑 |
| 整合 `tryCompose` | 同上 | 能不能拼、拼哪种形状、要不要重跑扇区 | 只给结论，拼接由调用方做 |

## 四扇区（本来就是四台不同进制的机器）

- **mech 布尔 0/1** —— 编译 / 测试 / 外部判官。**只有它有一票否决权。**
- **tri 平衡三进制** —— `vm/judge.mjs` 的 `value`/`confidence`。它能说「判不了」，但**不许把「编译不过」救回来**。
- **meter 连续量** —— `verified` 条数、单位代价。负责排序，不负责放行。
- **attest 哈希** —— `vm/attest.mjs` 的摘要。事后不可改。

**不做票数平均**：异源不等于独立，平均会把相关错误放大成「共识」。所以是串联过滤，不是求和。

## 四条写死的规则（都有测试钉住）

1. **缺数据是 unknown，不是通过** —— `mech.compile` 缺失时不许被读成 `true`。
2. **外部判官的否决权是有条件的** —— 判官得先通过自检：参考实现满分（`ref ≥ 0.99`）且与空壳差距 ≥ `judgeMinGap`。今天正是判官自己坏过（扁平正则抓嵌套 JSON，全场判 0），所以否决权不能无条件发放。
3. **同一个单元的两份实现永远不许拼** —— `unit` 相同 = 竞争关系，只能选一个；哪怕文件路径写得不一样。不同单元才谈得上拼，且拼完必须重跑四扇区（`rescore: required`）。
4. **绝不缝合源码** —— 同题不同分就是选高者；同题同分就留更小的一份。没有任何判据能证明「A 的循环体 + B 的骨架」更好，那是把两个都对的拼成一个都错的。

阈值 `judgeMinGap = 0.5` 住在 `vm/oracle-contract.json` 的 `dispatch` 段，不在代码里。

## 真跑（读数来自今天真跑的 judge，不是编的）

候选集 `dispatch/candidates-20261123-undici-timers.json`（契约 `atwo-candidates/1`）：
`__ref.js` 14/14、`.arena/history/gen-3/g3p1.mjs` 6/14、`seed.mjs` 2/14。

```
atwo dispatch --candidates dispatch/candidates-20261123-undici-timers.json
[择优] 采纳 ground-ref · quarry/work/undici-timersA/__ref.js
  · ground-ref　真值 14 · 单位代价 0 · tri 1
  ✗ owta-gen3 被 mech 挡下（mech:ext）
  ✗ seed-stub 被 mech 挡下（mech:ext）
  四扇区分层过滤，不做票数平均；mech 是否决权，tri 只定方向
```

两条都被外部判官否掉，所以根本没有「可拼的对」——这正是应该发生的事：**先淘汰，再谈整合**。

## 验收

```
test/dispatch.test.mjs → 37/37（原 23 条 + 选择与整合 14 条）
```

## 留给下一步

`measure.mjs` 还没写：候选集现在是手写的（人可 diff，但不可自动生成）。要自动化，得先把「一次候选测量」固化成「跑判官 → 填四扇区 → 落 JSON」，而这一步跟 Ground 的登记表是同一件事。
