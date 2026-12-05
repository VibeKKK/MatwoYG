# 合并层（刀二）· 2026-12-03

## 为什么要有这一层

并行派活早就会了（12 路 6.5×），但「几份改动怎么变成一件成品」这一环从来不存在：
`lib/split.mjs` 的 `mergeParts` 只把几段**文字**按片序贴起来，一旦每份都产出对真文件的改动
（`.atw/patches/*.patch`），就没有任何东西知道两片是不是改了同一个文件。
于是并行的收益只能在报告层面兑现，落不到代码上。

## 做法（`lib/merge.mjs` + `atwo merge`）

- `parsePatch(text)`：按 `diff --git` 切段，记下每个文件碰到的旧文件行号区间（`@@ -a,b +c,d @@`）。
- `planMerge(parts, {allowDisjoint})`：纯函数，不读盘、不调模型。规则三条：
  1. 只被一片碰过的文件 → 直接合。
  2. 被多片碰过但**字节完全一样** → 只留一份（记 `identical`），不算冲突。
  3. 被多片碰过且不一样 → 默认**判冲突不合**；`--disjoint` 只在「行号区间互不重叠」时放行。
- `renderMerge(plan)`：人读的一段话，点名哪个文件、被谁碰、为什么卡。
- `atwo merge <patch...> [--disjoint] [--write] [--check]`：`--write` 落 `.atw/merges/<ts>.patch`，
  `--check` 用 `git apply --check` 证明它真能打上；退出码 0 可合 / 4 有冲突或打不上。
- `lib/cli-spec.mjs` 登记 merge（cost none、writes true、strict），`.gitignore` 忽略 `.atw/merges/`。

## 验收（真跑，不是构造用例）

- **能合并且真能打上**：从当前工作树临时改两个干净文件（`lib/cite-check.mjs` / `lib/truth-authority.mjs`）
  各出一份补丁 → `atwo merge a.patch b.patch --write --check` → 输出「合并 2 份 · 文件 2 个 · 可直接合 2 个」+
  「git apply --check 通过」，退出 0；跑完两个文件已还原，`git status --porcelain` 计数 0。
- **同一文件的两片被拦住**：`.atw/patches/20261203-143534-14824` 与 `20261203-142036-39004` 都重写了
  `owta/lib/world.mjs` → 报「两片改到同一段行（…都在第 1-929 行）」，可直接合 0 个，退出 4；
  加 `--disjoint` 仍然拒（区间重叠），这正是想要的行为。
- **旧补丁打不上时说人话**：拿两份针对旧树生成的补丁（`20261203-192755-18600` + `20261203-175136-37800`）合并，
  结构上判「可合 3 个文件」，但 `git apply --check` 报 `patch does not apply`，退出 4 并把 git 原文打出来 ——
  「能合」与「能打上」是两件事，这一层不合并这两个结论。
- 测试 `test/merge.test.mjs` 8/8，其中一条在临时 `git init` 仓库里真跑 `git apply --check` 与 `git apply`，
  再读回文件字节确认改对了（注意本机 `core.autocrlf` 会写出 CRLF，断言里要归一化）。
- 闸门 `atwo gate --no-tests` 全绿（syntax / exports / 契约 v3 / vm-smoke / impact / pollution / closure）。

## 还没成立（别当成「合并层做完了」）

- **不判哪份更好**。两片都改同一文件时它只报冲突，不替人挑；「按父审票挑」还没接（票在 reviews 里，接起来是下一步）。
- **没有跨文件语义冲突检测**。A 片改了函数签名、B 片还按旧签名调用，这一层看不见（`atwo impact` 有那部分能力，还没连过来）。
- **不做部分合并**。同一个文件里两片各改了不相干的行，默认仍然整体卡住交人 —— 只想自动合这种情况得显式 `--disjoint`，且结果里留痕。
- 真实派活还没接进 fanout：现在要人手动把 `.atw/patches/*.patch` 喂给 `atwo merge`。
  接线点是 `lib/fanout-run.mjs` 的重做之后 —— 但前提是 fanout 的子会话真能产出补丁（现在多数只回文本）。

## 补记（2026-12-03 20:55）：接进 `atwo patch --merge`

上面那条「真实派活还没接」里的第二个接线点先做了 —— 不是接进 fanout，而是接进 `atwo patch`：
它本来就一次派 1–3 路写入、每路各产一份 `.atw/patches/*.patch`，是现成的「多份产物」。

- `lib/patch-cli.mjs` 新增 `--merge`：拿到 `r.patchPaths` 后先 `mergePatchFiles({write:true, check:true})`，
  合成了就把 `r.patchPaths` 换成合并层写的那**一份**（不再逐份打），合不上就 `apply = false` 并说明
  「撞车的文件先交人来挑」——**不合绝不落半份、也绝不照打原来那几份**（否则工作区会停在一个谁也没定义过的中间态）。
- `lib/cli-spec.mjs` 的 patch 条目补 `--merge`（strict 护栏不认就会报「不认识的参数」并 exit 2，`--no-fix` 踩过同一个坑）。
- `lib/patch-cli.mjs` 加了注入点 `ctx.runPatch`（缺省用真的 `runPatch`）：让命令行的**后半段**
  （合并 / 打补丁 / 收尾）能被离线驱动 —— 派活要花真配额，而「合并判得对不对」不该取决于今天还有没有钱。
- 测试 `test/patch_merge_wire.test.mjs` 7/7：
  ① 两份真补丁（临时 `git init` 仓库里改文件→`git diff`→还原造出来的）合起来 → 落盘 → `git apply --check` 过后真打上；
  ② 两份撞同一文件 → 判冲突、不建 `.atw/merges`、不给 apply；
  ③ 补丁文件不存在 → 报错，不当空补丁合过去；
  ④ cli-spec 必须认 `--merge`（`checkFlags` 的 `unknown` 为空）；
  ⑤ 源码守卫（真 import、真调用、真解析、撞车真把 apply 关掉）；
  ⑥ 走完整命令行后半段：`--merge --apply` 只打合并那一份（`apply.applied.length === 1` 且路径在 `.atw/merges/`）；
  ⑦ 撞车时命令行拦住 apply，工作区字节不变。

### 没验成的一条（诚实记账）

想真跑一次 `atwo patch ... --parts 2 --merge`（真写手），被授权闸门挡下：
`今天已花 $5.0192，超过上限 $5`（连 `--lane ollama` 的 $0 预估也挡，因为它按「今天已经超了」判）。
这需要人来挪边界（`atwo grant set` 或 `atwo ask`），所以我没代签。
**因此「真派活出的两份补丁能被合并层合上」只有离线驱动与合成补丁的证据，没有今天的真跑证据。**

