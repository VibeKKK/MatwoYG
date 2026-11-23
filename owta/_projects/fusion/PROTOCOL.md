# 融合实验 · PROTOCOL（预注册）

写这份文档的目的只有一个：**判据先写死，再跑**。跑完再定判据，等于给自己找台阶。

## 要回答的问题

1. 把 Quarry 从真实仓库切出来的题当成世界的「外部真值」，会让进化变强吗？
2. 让 `expbank`（经验库）真的被用上，会让进化变强吗？
3. 两者是互相放大，还是各管各的？

## 设计：2×2 因子，同 seed、同预算

| | expbank 关 | expbank 开 |
|---|---|---|
| 玩具题 | `toy-off`（①今天的基线） | `toy-on`（②只有经验迁移） |
| Quarry 真题 | `real-off`（③只有外部真值） | `real-on`（④两者都有） |

- 题源：`toy` = `demo/demand.json`（1 道）；`real` = `../quarry/work/{durfmt,ledger}/demand.json`（2 道，判据是仓库自己的测试）
- 预算：`--gens 2 --pop 2 --lane deepseek`，`--seeds 1,2`
- 经验库按格隔离（`OWTA_BANK_DIR=.arena/expbank-<cond>`）：on 臂在**同格内跨题累积**（这正是「迁移」假设），off 臂完全不给看（`--no-bank`）

## 三条预注册判据（与 `lib/fusion.mjs` 的 `judgeFusion` 一一对应）

1. **外部真值有效** = `real-off` 的平均 `ascend` > `toy-off`，且 `real-off` 至少 1 次 `beat true`
2. **经验迁移有效** = `toy-on` 的 `ascend` > `toy-off`，**或** `real-on` 的调用次数 < `real-off` 而末代 `best` 不降（省下来的调用就是价值）
3. **两者有交互** = `real-on` 的 `ascend` > max(`real-off`, `toy-on`)

任一条方向不一致（分数与 beat 只有一条成立）→ 判 `inconclusive`，不许写「趋势向好」。数据不足（格子没跑满）→ `inconclusive`。

## 不在本轮的东西（说清楚，免得事后被认为漏了）

- **A2/S5 债役**：改的是世界物理（欠账记 `.swarm`、死后地归债主优先于子代），会把这 4 格变 8 格，而且效果要「死后」才显现 → 放第二轮。
- **B1 `mind` 押注**：不单开实验，跑的时候顺手记命中率与 Brier；只有拿到真实押注数据才谈得上「优于随机」。
- **B2 规则级 A/B**（地力上限开关）：也是第二轮，理由同上。
- **全灭也是结果**：如果四格都没 ascend，结论就是「这两个因子都不管用」，照写。

## 复现

```bash
cd owta
node owta.mjs fusion --gens 2 --pop 2 --lane deepseek --seeds 1,2
```

产物：`out/fusion-<ts>.json`（每行 = 格子/题/seed → ascend、末代 best、diverge、调用数、耗时），随时可被独立复核，不必重跑。
