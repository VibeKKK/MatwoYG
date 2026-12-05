# 刀三：atwo build —— 一条命令从「要改什么」走到「能重放的补丁」

- 日期：2026-12-03
- 现状：**已上线并真跑通**（`atwo build`，四阶段 patch → merge → apply → gate）
- 前两刀：`docs/decisions/2026-12-03-rework-on-by-default.md`（刀一）、`docs/decisions/2026-12-03-merge-layer.md`（刀二）

## 为什么要有它

前三件各自能干活，但都要人串：patch 出补丁 → 人自己看撞不撞车 → 人自己敲 merge → 人自己 apply → 人自己跑 gate → 人自己记一笔。
串五次就漏三次，而且**漏掉的那几次不会被任何人发现**：产物看着都「成功了」。

## 它做什么

```bash
atwo build "给 lib/x.mjs 加一条判据" --parts 2 --apply --test "node test/x.test.mjs"
atwo build --resume .atw/builds/20261203-212010
```

四阶段，次序不能换：

1. `patch` —— 派活，子会话在 git worktree 一次性副本里改，产出补丁（`lib/writeback.mjs`）
2. `merge` —— 判撞不撞车，合不成就停（`lib/merge.mjs`）
3. `apply` —— 只有 `--apply` 才有；先 `git apply --check` 再打
4. `gate` —— `atwo gate --no-tests` 整体体检

为什么 merge 必须在 apply 之前：先打后判的话，撞车时工作区停在一个**谁也没定义过的中间态**（合上三份、两份冲突）。

每阶段先落盘再往下走：`.atw/builds/<stamp>/{state.json,BUILD.md,replay.sh}`。
`--resume <目录>` 从第一个没过完的阶段接着走，**已过的阶段一次都不重跑**（重跑等于再花一次钱）。

## 它明确不做的事

- **不挑「哪一份更好」**：冲突就停，选谁交人。挑是判断题，机械拼装解决不了。
- **不把「闸门绿」说成「功能对」**：gate 只跑 `--no-tests`，这里没有独立端到端验收。
- 不做部分合并（合一部分、留一部分会产出没人核过的叠加意图）。

## 真跑记录（2026-12-03 21:20–21:22）

| 次 | 命令 | 结果 |
|---|---|---|
| 1 | `build "新建 lib/demo_add.mjs …" --parts 1 --apply` | patch 45.4s → merge 79ms（1 份/1 文件/git apply --check 过）→ apply 148ms → gate **红**（新文件没进 git，closure 红）→ exit 4 |
| 2 | `build --resume .atw/builds/20261203-212010` | 只跑 gate → 绿 → **exit 0**，patch 阶段 ms 未变（证明确实没重派活） |
| 3 | `patch "新建 lib/demo_pair.mjs …" --parts 2 --merge` | 两路各出 7 行新文件（仅分号不同）→ 合并层判撞车 → **不打**，主仓库未改动 |

## 这一轮抓到的三个真缺陷（都是「机制看着在、其实没生效」）

### 1) 子会话按仓库规矩退回：授权原话没进子提示词

现象：`atwo build` 连跑三次全部 `✗ no-change: 子会话一个文件都没改`（38s / 96s / 52s）。

真因（从子会话回答原文扒出来的）：

> 没有创建文件：`mg patch` 在授权这一步就被拦下了，我按规矩退回，不自行绕过。
> 项目规定改代码一律走 `mg patch`，不许直接 Edit/Write。`mg grant show` 显示 codebuddy 可写到 2026-12-01（已过期）……

它没错：仓库的 `AGENTS.md` 规定改代码必须走 mg patch，而它**不知道它自己就是 mg patch 的那一层**，也不知道父进程刚核过授权。

修法：`lib/writeback.mjs` 的 `buildWritePrompt(task, index, total, grantText)` 新增「这次派活的授权」一段，
内容是 authorize 守卫刚给出的 allow 原话（例如「在授权内（codebuddy · 最多 4 路 · 今日 $5.35/$10）」），
并写清「你现在就是 mg patch 的那一层，这是一次性副本，改完只交 patch」。
`grantText` 从 `runPatch` 一路传到 `runOnePart`（`base.grantText`）。

注意：第一次写成了在 `const base = {...}` 里引用 `grantText`，而 `grantText` 在 base 之后才声明 → `Cannot access 'grantText' before initialization`（TDZ）。改成 base 建好后再补字段。

### 2) 授权守卫永远按 codebuddy 判（lane 没传下去）

`lib/patch-cli.mjs` 解析了 `--lane`，但调 `runPatch` 时**没把 lane 传进去**，
于是 `lib/writeback.mjs` 的守卫永远用默认 `codebuddy` 判：`--lane ollama` 等于没写。
修法：runPatch 调用补 `lane,`。

同时 `lib/grants.mjs` 的成本判据原来对所有通道生效：本地 ollama（真不花钱）也会被「今日已花 $5.01 > 上限 $5」拦住，
理由是 `est` 恒为 0（全仓库没人传 `estimateUsd`）。修法：新增 `FREE_COST_LANES`（真源是 `lib/lanes.mjs` 的 `cost:'free'`），
不花钱的通道不经过钱的闸门（`test/grant_free_lane.test.mjs` 6 条）。

### 3) `.gitignore` 吞掉了「新文件」→ 假 no-change

第三次 no-change 的真相不在代码：我用 `lib/probe_build.mjs` 当实验文件，而 `.gitignore` 第 67 行有 `lib/probe_*.mjs`。
`changedFiles()` 用 `git ls-files --others --exclude-standard` —— 被 ignore 的新文件**看不见**，于是「子会话一个文件都没改」。
子会话其实写成功了（它的回答里连 `node --check` 的输出都有）。

教训：验证「能不能改文件」时，实验文件名不能落在 `.gitignore` 里；`git check-ignore -v <路径>` 先探一次。

## 顺带修的两处

- `lib/patch-cli.mjs`：撞车时退出码从 0 改成 **4**（`conflictExit`）。补丁出来了但没合成一份可交付成果，属于「跑成了但结论是红」，
  和 gate 同一个约定。否则脚本只看退出码会把撞车当成「合好了」。
- `lib/merge.mjs`：两片都 **新建同一个文件** 时，冲突理由原来打印「都在第 0-0 行」（新建文件没有行号可讲），
  改成「两片都新建了同一个文件（内容不同）—— 选一份：part-1 / part-2」，`kind` 标成 `both-new`。
- `lib/patch-cli.mjs` 收尾闸门：`HERE` 里没有 `atwo.mjs`（测试夹具的临时仓库）时不再 spawn，避免吐 `MODULE_NOT_FOUND`。

## 测试

- `test/build.test.mjs` **10/10**：计划可复算（`planOf`）/ 状态机（`resumePoint`）/ 四阶段全过 exit 0 且落三份文件 /
  撞车 exit 4 且 gate 一次不跑 / 派活没产出停在 patch / 闸门红后 `--resume` 不重派活 / 通道不合法 exit 5 /
  cli-spec 护栏 / 源码守卫（merge 在 apply 之前、lane 真的传下去）/ 子提示词必须带授权段。
- `test/merge.test.mjs` **9/9**（新增 both-new 一条）、`test/patch_merge_wire.test.mjs` **7/7**（新增撞车 exit 4 断言）、
  `test/grant_free_lane.test.mjs` **6/6**。
- 闸门 `atwo gate --no-tests` → **11 绿 / 3 跳过 · 32277ms**（closure 175 文件 / syntax 226 / impact 改 146 文件断 0 处 / 新增导出 4 个）。

## 还没成立的部分（诚实记账）

- **多路成功合并没被真跑**：唯一一次真跑 2 路是「两片新建同一个文件」，结果必然是撞车。要证明「能合」得给 2 路**可分的**任务
  （例如两片各改不同文件），而任务文本是同一句，写手大概率都去改同一处 —— 这需要任务切分（`lib/split.mjs`）先接进来。
- **gate 只跑 `--no-tests`**：全量 `node test/all.mjs` 串行跑不完（ollama 下线时逐个撞 600s 超时），所以「交付证明」仍不含全量测试。
- **没有回滚**：apply 之后没有 `atwo build undo`，只能 `git checkout` 手工收拾。
- 成本：单路 codebuddy 一次 patch 约 45s / 11.4 万 input token（子会话要读整个仓库的 AGENTS.md 等说明文件）。
