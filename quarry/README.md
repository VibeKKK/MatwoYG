# Quarry（采石场）

把真实仓库切成 owta 吃得下的题，再把产物装回去，并证明没弄坏别的。

## 为什么要有它
owta 的进化能力挂在「题目 + 判官」上，而它自带的题目是玩具、判官也是玩具
（`demo/fib` 卡 9/12 就是 0.75 分，20 次尝试全停在同一份 115 字节实现）。
**owta 缺的不是功能，是矿。**

## 五器官
| 器官 | 做什么 | 判据 |
|---|---|---|
| `seam` | 找脉：有测试覆盖、且两侧都不依赖别的本地文件的单文件单元 | 测试真跑绿 |
| `carve` | 切题：生成 `demand.json` + `cases.mjs` + `judge.mjs` + 种子 | 判官在现实现上给满分 |
| `assay` | 标定：四道闸门 | 见下 |
| `smelt` | 回装：取最高分产物写回真仓库并跑全量 | 不许出现**新增**红 |
| `ledger` | 矿账：成本/产出率/死法 | `mergeRate` |

## 四道闸门（`assay`）
1. **impl**：现实现必须满分 —— 否则用例本身是坏的。
2. **mutant**：至少 N 条改法要掉分（≥20 例时要求 2 条）—— 否则用例测不到真东西。
3. **shell**：空壳必须 0 分 —— 否则白送分。
4. **hole / grad**：必须存在「掉一部分但不掉光」的中间态（掏洞，或某条改法给部分分）。
   全掉光（崩成 0）或全不动都算**没有梯度** —— 没梯度的题，进化器收不到
   「这次好一点」的信号，给多少代都是 0。单导出函数单元自动豁免（掏空唯一函数 = 空壳档）。

## 三个必须记住的坑
- **除 `seam` 外所有动词都要 `--repo <仓库绝对路径>`**：默认是 `process.cwd()`，在 `quarry/` 里跑会扫到自己。
- **`--gens` 必须 ≥2**：`owta/lib/evolve.mjs` 的第 0 代是 `demand.seed` 本身，不调 `mutate`，`--gens 1` 永远 0 分。
- **改 `seam.mjs` 这类文件要整文件落盘或 `String.fromCharCode(92)` 拼反斜杠**：模板字符串里写 `\1` 会 `SyntaxError: Octal escape sequences are not allowed in template strings`。

## 当前实绩（2026-11-20）
- `durfmt`（1 函数/14 例）：`--gens 2 --pop 2` **21.3s 到满分**，独立核验 14/14，已回装，仓库自测 14 通过 / 0 失败。
- `blindspots`（5 函数/13 例）：`--gens 4 --pop 2` **350.2s**，`gen1 best=1 diverge=0.576` → `gen2 diverge=0.093`（收敛），产物 8032B 独立核验 13/13，已回装，仓库自测 13 通过 / 0 失败。
- `divergence`（4 函数/30 例）：**退出矿脉** —— 它的用例是线性脚本且断言整份输出，任何扰动只有「不动」或「崩」两种结果（mutant 三条：30/30、0/1、0/1），
  没有部分得分；虽然 `mergeDecisions` 那处一行委托已解耦（30/0 仍全绿），但解耦不是病根，**病根是测试没有部分得分能力**。

## 更正（2026-11-21 晚）：上面两个「实绩」是计分 bug 造成的假象

挖了两天的「空心题 / 不可达基线」，追到底是**我自己的打点器错了**，不是题坏了：

1. **`casemarks` 按位置猜 `ok()` 的参数顺序**。仓里同时存在 `function ok(cond, name, extra)`
   和 `function ok(name, cond)` 两种写法；旧代码固定把 `names[1]` 当条件，于是 durfmt 生成出
   `(name ? 'CASE_PASS' : 'CASE_FAIL') + String(cond)` —— `name` 永远为真，**空壳也报 14/14**。
   已改成按参数名认（`COND_NAMES` / `LABEL_NAMES`），认不出才退回位置。
2. **`root` 锚点少退一层**。原测试住在仓库 `test/`，`const root = path.join(here, '..')` 正好是
   仓库根；搬进题库后 `cases-*.mjs` 躺在题目根目录，`..` 跑到 `work/` 去 —— ledger 有一例去读
   `work/lib/fanout-run.mjs`（不存在）当场 ENOENT，refScore 被压到 0.982，于是被判「满分不可达」。
   已在 `lib/paths.mjs` 加 `liftRootAnchor()`。

**修好后的真实梯度（重切八张矿）：**

| 矿 | 空壳 | 参考 | 判决 |
|---|---|---|---|
| durfmt | 0.000 | 1.000 | gradient（差 1.00） |
| alert | 0.000 | 1.000 | gradient |
| blindspots | 0.000 | 1.000 | gradient |
| lanesnap | 0.000 | 1.000 | gradient |
| apispec | 0.000 | 1.000 | gradient |
| circuit | 0.000 | 1.000 | gradient |
| outcome | 0.050 | 1.000 | gradient（差 0.95） |
| ledger | **0.980** | 1.000 | **flat-pass —— 退矿**（65 例里 64 例测的是别的模块，被测单元自己只占总分 2%） |

**之前所有进化跑分的数字全部作废**：计分坏了，`best=1` 与「P0 闭环」都是打点器给的，不是实现给的。
用修好的计分重跑 durfmt（`--gens 2 --pop 2 --lane deepseek --no-bank`）：
`gen0 best=0 → gen1 best=1`、`ascend 1`、`gradient gradient`、4.5s、出厂 2 过 0 不过 —— 这一次才是真的。

两条**必须记住的坑**（都已成代码级修复，别再手工绕）：
- 造「写代码的代码」时，任何按位置推断参数语义的地方都要按名字认，并对两种顺序各跑一遍单测。
- 题库里的相对路径锚点必须重算：`here` 从 `test/` 变成题目根，`..` 的层数就少了一层。

## 题面保真：三条手工规矩已固化成规则（2026-11-22）

挖矿两天最贵的三次返工，都不是「模型不行」，而是**题面缺规格**。现在这三条落在
`lib/fidelity.mjs`（纯函数，32 条断言在 `test/fidelity.test.mjs`），`carve` 自动生成，不再靠人记。

| 规矩 | 什么时候发现的 | 不做的后果 | 现在怎么做 |
|---|---|---|---|
| **契约常量必须写进题面** | `outcome` 58 例卡 1 例 | 测试只做相对比较（「比 `STALL_MS` 多 500ms」），字面值无处可推 | `extractContractConstants()` 抽 `export const [A-Z]+ = 字面值`，进 `## 契约常量` |
| **隐式容差/换算也是规格** | 进化版把 `sinceMs - 2000` 的 floor 丢了 → 5 次里 1 次假阴性 | 差这一点就是 flake，而题面里根本没有 2000 这个数 | `detectImplicitTolerance()` 抽未导出阈值、比较里的偏移、`Math.abs(...)<eps`、`/1000`、`toFixed`，进 `## 隐式容差与换算`（带原实现行号） |
| **判据原文必须进提示词** | 只给测试文件名 → 模型盲猜，0 分 | 实测：无反馈 0 → 只给失败用例名 0.607 → 给判据原文 1.0 | `context` 放全部用例文件；`checkFidelity()` 检查它为空中或 <200 字 |

**体检判词**（`carve` 结束打一行，也写进 `demand.json.fidelity`）：

- `ok` 题面完整 / `warn` 有缺口（缺判据原文、空壳判官、多处隐式约定却无锚点）/ `bad` 不可用（零例数、context 为空）/ `unknown` 判不了
- **`warn` 不拦人**：判题的是判官，这段静态检查只负责让缺口可见，不抢判官的活。

实测一行（`node quarry.mjs carve outcome --repo "D:/ai project/ai team work"`）：

```
题面体检：题面完整（常量 4 · 隐式 3 · 用例文件 4 · 判据原文 4 · 例数 58）
```

生成的题面现在长这样：

```
## 契约常量（被别的模块直接 import 的对外约定，值必须一模一样）
- MIN_BYTES = 8
- STALL_MS = 20000
- TTFB_MS = 15000
- TTFB_BY_AGENT = { codebuddy: 45000 }

## 隐式容差与换算（这些没导出，但测试依赖它们）
- -2000 —— 偏移量：参与比较/换算，差一点结果就不同（原实现第 49 行）
- /1000 —— 换算：单位换算系数（原实现第 229 行）
- Math.round —— 舍入：输出精度，别用别的精度（原实现第 229 行）
```

注意第一行那条 `-2000`：它就是 11-21 那次 flake 的正主，此前题面里一个字都没有。

## 第 4 条：满分 ≠ 能用（2026-11-22 实测，代价是一次差点回装）

题面写清楚并不够。用上面三条规矩做出的全自动题面真挖一代：

```
gen 0 best=0.05  gen 1 best=1  ascend 0.95  gradient gradient  beat true  21.9s
出厂 1 过 / 0 不过        ← 58/58 满分
```

可这份产物把 `st.mtimeMs < sinceMs - 2000` 里的 **2000ms floor 丢了**（写成 `st.mtimeMs < sinceMs`）。
后果：刚写完 1 秒内的文件会被判成「不存在」。

为什么测试没抓到：仓库那条测试是「先取 `t0`，再写文件」，mtime 天然晚于 `t0`，
所以正确实现和丢掉 floor 的实现在这条用例上**几乎都绿** —— 单跑十次也未必翻车。

确定性探针（把文件 mtime 摆到 `sinceMs - 1000`，正好落在容差窗口内）：

| 实现 | landed | 结论 |
|---|---|---|
| 仓库现版 `lib/outcome.mjs` | 1 | 保住 floor |
| 进化候选 `.arena/best.mjs` | 0 | 把 1 秒前的文件漏掉 |

### 两道闸（都已落地）

1. **语义哨兵**（`lib/guard.mjs`，自动生成、随题一起判）
   - `detectGuards(unitSrc)` 认出 `mtimeMs < X - N` 这种模式（认不出就不生成，绝不猜）
   - `buildGuardCase()` 生成 `cases-guard.mjs`：建临时文件、`fs.utimesSync` 把 mtime 摆到 `t0 - N/2`、调入口、断言 `landed > 0`
   - `carve` 把它写进题目目录并列入 `cases.json`，由 `judge.mjs` 一起跑
   - 实测：现版 `59/59`，候选 `58/59`（`✗ mtime floor 2000ms：刚写完（-1000ms）的文件不能被判成不存在`）
2. **`smelt` 连跑闸**（`smelt(..., { runs = 10 })`）：每个单元测试连跑 N 次，任何一次红即判死。
   连跑只能抓「偏概率」的缺陷，抓不到这种「语义一致地丢了」的缺陷 —— 所以哨兵不是可选项。

### 一条判断规则

> 1 代满分 + 基线被打平 = **先怀疑语义丢失，再怀疑运气**。
> 回装前至少要有一样东西是「照着原始实现写出来的行为断言」，而不是「被重新实现的同一批用例」。

## 第 5 条：外部判据（用别人的测试当判官，2026-11-23）

自家测试能写到什么程度，取决于你有多懂这套代码；要量「别人认不认」，得拿别人的仓库。

`lib/external.mjs` 的用法（以 undici 为例）：

```bash
# 1. 选一个单元 + 它自己的测试
#    _external/undici/lib/util/timers.js  ← 被 _external/undici/test/timers.js 判
# 2. 造题（把单元、测试、仓库内闭包、package.json、node_modules 一起搬进隔离目录）
node quarry.mjs external --repo "D:/ai project/ai team work/_external/undici" \
  --unit lib/util/timers.js --test test/timers.js --dir work/undici-timers
# 3. 用 owta 进化
node ../owta/evolve.mjs --demand "work/undici-timers/demand.json" --gens 4 --pop 2 \
  --lane deepseek --no-bank
```

### 四个坑（每一个都会让分数静默变成 0）

1. **judge 必须吐失败用例名**。`owta/lib/evolve.mjs` 从 `j.fail` 取病例拼进 prompt；只给
   `{"passed","total"}` 的话模型只能看到「6/14」这一个数字，四代不会再涨。
2. **judge 的输出必须是「尾部一行干净 JSON」**。`evolve` 早先用 `/\{[^{}]*"passed"[^{}]*\}/`
   抓，一旦输出里带 `fail` 数组或 `detail` 对象（有嵌套大括号）就抓不到 → 所有候选记 0 分，
   而且跑得飞快（31 秒）——「跑得异常快 + 全 0」就是这个 bug 的指纹。
3. **种子必须由 `require()` 取真实导出名**。用正则解析 `module.exports = { … }` 时，只要那段
   夹了 JSDoc 注释或空行就会抓成空集，种子变成 `module.exports = {  }`（64 B）；模型不知道
   要导出什么，自己发明 API，判官直接 `TypeError: timers.setTimeout is not a function` → 0/14。
4. **分母是固定的**（`demand.json` 的 `judge.cases`），不是 `pass+fail`。后者在「套件中途崩」
   时会算成 `3/9 = 0.33`，比真实的 `3/14 = 0.21` 虚高。

### 真实水平（undici `test/timers.js`，14 条断言）

| 对象 | 分数 |
|---|---|
| 原版实现 | 14/14 |
| 空壳种子 | 0/14 |
| 第 0 代（首次变异产物） | 2/14 = 0.143 |
| 第 1 代 | 6/14 = 0.429 |
| 最好产物（4 代内） | **7/14 = 0.5**，之后三代不动 |

失分全在 `FastTimer` 语义簇：`_idleStart` 的建立与清空、`clear`/`refresh`、`TICK_MS` 增量、
超长延时（>1e3 ms）走 tick 链。**形状对了、语义没对**——这正是「自己写判据看不出来」的那类缺陷。

还有一条隐藏契约值得一提：`test/timers.js` 先 `FakeTimers.install()`（第 7 行）再
`require('../lib/util/timers')`（第 9 行），所以被测单元**必须用全局 `setTimeout`**；
一旦在模块顶层捕获 `require('perf_hooks').performance`，就永远走不到 fake clock，长延时用例全挂。
这类「运行环境契约」现在要人读测试才知道，还没自动化。
