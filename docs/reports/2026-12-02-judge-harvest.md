# 判官收割实测：别人的测试不是白拿的尺子（2026-12-02）

## 为什么要量这个

缺口①的目标是「外部真值从 1 条涨到能支撑模块群」。直觉答案是「去别人的仓库拿测试」——
undici 有 **210 个测试文件**（`ls _external/undici/test | wc -l`），看着像一座金矿。

实测结论：**不是。绝大多数当不了尺子。**

## 工具

```bash
node exp/harvest.mjs --repo _external/undici --limit 30
node exp/harvest.mjs --repo _external/nanoid --json
node exp/harvest.mjs --repo . --write exp/judges-mg.json
```

它把候选测试逐个真跑，分四类：

| 类 | 含义 | 能不能当尺子 |
|---|---|---|
| `green` | 能跑且全绿 | **能**——它判别人时红=候选错，不是判官错 |
| `red` | 能跑但自己就红 | 不能，只能当"待修判官" |
| `needs-env` | 缺服务/网络/模块 | 不能，本机没有那个环境 |
| `broken` | 自己崩或超时 | 不能，且必须记下来，别装作不存在 |

## 实测读数

| 仓库 | 抽样 | green | red | needs-env | broken |
|---|---|---|---|---|---|
| `_external/undici` | 12 | **0** | 6（全是 `jest is not defined` / `describe is not defined`） | 0 | 1（fuzzing 超时） |
| `_external/nanoid` | 3 | **2** | 0 | 1 | 0 |
| 本仓 MG | 8 | **8** | 0 | 0 | 0 |

undici 那 210 个测试里，能直接当尺子的**只有 `test/timers.js` 这一类纯单元测试**；
其余是集成测试（要起服务器/网络）或 jest 风格（本机没有 jest，也没有 npm 装）。

## 三个真实教训

1. **有测试 ≠ 有判官。** 判官要过三关：能跑、本身绿、不依赖环境。undici 的 210 个文件里过三关的是少数。
2. **工具会骗人。** 收割工具第一版在 walk() 里多写了一个 `/\.js$/` 条件，把 MG 自己的
   `.test.mjs` 全部过滤掉 → 「MG 有 234 个绿测试」被报成 `scanned 0`。
   如果我没顺手拿本仓对拍，这个 bug 会让整份清单看起来"外部判官为零"，从而误判路线。
3. **用例数 ≠ 断言数。** `node --test` 只报 pass/fail 的用例计数；断言条数要从源码数
   （`lib/oracle-density.mjs` 的 `countAsserts`）。两个数混用会把「1 个用例里 20 条断言」
   报成 1，密度严重低估。

## 对路线的修正

- 「收割别人的测试」这条路**只在单元测试密集的仓库有效**（nanoid 2/3 可用，undici 0/12）。
- 所以主力不能只靠收割，必须靠**造判官**：`lib/regress.mjs`（从 git 历史造：commit^ 红 / commit 绿 / 反向变异必须再红）
  与 `lib/vow.mjs`（从愿望造可判条目）。
- 收割工具的定位因此下调为：**发现 + 分类**，不是主力供给。

## 目前外部判官的真实供给

| 判官来源 | 数量 | 状态 |
|---|---|---|
| undici `test/timers.js` | 14 用例 | 已用满（参考 14/14、空壳 0/14、我们的复刻 14/14） |
| undici `lib/util/date.js` 的 6 条断言 | 6 | 我之前手写，**算内部**，不能充外部 |
| regress 从 git 历史造的判官 | 1 条 verified（`f6ece169`，文案级） | 待升到行为级 |
| VOW 合成判官 | 0（只有解析层） | 未开工 |

**诚实结论：外部真值目前仍然是 1 条（timers 那 14 个用例算一个矿脉）。离"支撑模块群"还差一个数量级。**
