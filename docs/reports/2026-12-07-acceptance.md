# MG 走向 20 万行工程 · 验收报告（2026-12-07）

一句话：**五大缺口不是「宣布成立」，而是五条能一条命令复算的证据行**；本轮真正的发现不是「做到了」，
而是「哪些地方我们一直在自欺」——驱动默认关着、判官失败退 0、变异按退出码判、verified 会随代码失效。

---

## 1 复算入口（全绿才叫成立）

```bash
node exp/gaps-check.mjs        # 五大缺口逐条证据行（rc 0 = 全成立）
node density.mjs               # 密度 / 判官来源 / 有牙 / 覆盖
node exp/h1-drive-value.mjs    # H1 对照实验（自造断言有没有额外杀伤力）
node exp/mutate.mjs <impl> <judge>   # 单把尺子的变异审计
node test/all.mjs              # 全量回归
```

`exp/gaps-check.mjs` 的实测输出（2026-12-07）：

```
✓ ①判官密度  密度 50.42/千行（外部 4.62/千行，占密度 9%）；例数外部 75%；有牙 19 座 88%（43/49）
✓ ②跨模块记忆  21 个模块全部登记了 exports（done 21），子会话能读到接口契约
✓ ③设计层  一行规格 → 模块账 → 骨架（alpha/beta 两个抛「未实现」的导出），人与机器读同一份
✓ ④信誉账本  三天前连败 + 之后一次成功 → 连败计数归零；窗口外的连败不计
✓ ⑤路线图记忆  memory/roadmap.log 存在，最后一次规划如实说「没有 pending 模块」
```

---

## 2 五大缺口：证据与「不能说成什么」

| # | 缺口 | 证据 | 不能说成 |
|---|---|---|---|
| ① | 判官密度 | `density.mjs`：1,113 文件 / 50.5 断言每千行；外部 13 座 / 580 例 | 「外部占比 75%」不等于外部真值撑住了模块群 —— **按密度只占 9%**，这才是要改的数 |
| ② | 跨模块记忆 | `memory/project.json` 21 模块全有 `exports`，`project.mjs brief` 把它读成派活简报 | 「子会话读过」是设计承诺，不是测量：只能保证**给到了**，不能保证它遵守 |
| ③ | 设计层 | `parseSpec` + `scaffoldOf`：一行 `- id \| path \| 说明 \| exports: …` → 抛「未实现」的骨架 | 骨架只保证**形状**，不保证语义正确 |
| ④ | 信誉账本 | `tailStreak` 按 `PENALTY_WINDOW_HOURS=72` 计、成功即复位；两条断言 | 「不会自杀」是窗口内的结论；窗口外的连败**故意**不计，意味着长期低质通道不会被自动淘汰 |
| ⑤ | 路线图记忆 | `memory/roadmap.log` 由 `AtwoTick` 每次追加 `project next` + `status` | 它是日志不是计划：没有优先级排序，只有「下一个 pending」 |

---

## 3 五把自造尺子的「有牙」读数

`density.mjs` 的「有牙」一栏读自各矿 `gradient.json` 的 `mutation`：

```
有牙   19 座测过变异 · 杀死率 88% (43/49) · 有存活变异 4 座｜最弱 dlv 0%
```

四个存活逐个论证后的结论（写在各矿 `mutation.note`）：

| 矿 | 存活 | 结论 |
|---|---|---|
| `dlv` | `and-or@L6`（`\|\|` → `&&`） | **等价体**：异常改由遍历抛出，名字仍是 `TypeError` 且同样没碰 obj。已用 `Proxy` 数「碰 obj 次数必须 0」把校验时机钉死 |
| `parse-http-date` | `and-or@L27` / `boundary@L27` | **等价体**：两位年份进 build 前已 `+1900/2000`，`year>=0` 恒真、`<=99` 恒假 |
| `socks5-utils` | `and-or@L17` | **等价体**：两条件在同一分支互斥 |
| `proxy-agent` | `bool-flip@L50` / `boundary@L107` | `finished` 只防重复 resolve；TLS 桩在 content-length 满足后连接即关 |

**教训**：`0%` 不等于「判官没牙」，也不等于「实现有 bug」——三种情况都长得一样，必须逐个读到代码才能分清。

---

## 4 H1：自造断言到底有没有额外杀伤力

同一把判官、同一批变异体跑两档（A `--no-drive` 只剩上游证据，B 默认带自造驱动）：

```
可对照 18 矿 / 46 变异体
A 档  28/46 = 61%
B 档  42/46 = 91%
净增  14 处；有增益 7 座，零增益 11 座
结论：H1 成立
```

**零增益 11 座**（coreutil / decorator-handler / dlv / fixed-queue / mock-utils / parse-http-date /
readable / redirecthandler / retryhandler / snapshot-recorder / socks5-utils）**从此不再加断言**——
往里加只是把上游测试抄一遍。这是这份报告里最有用的一个负结论。

口径纪律：`counted===0`（判官吃目录、单文件传进去基线跑不起来）必须单列 `notComparable`，
不能算「零增益」。把「没比成」当「没贡献」是这类实验最容易犯的错，而且犯的时候自我感觉良好。

---

## 5 regress：从 git 历史造判官（23 条 verified · 候选池已尽）

判据是四关：`commit^` 上红 → `commit` 上绿 → 把补丁 `git apply -R` 反打回去必须再红 → 连跑两次一致。
形态优先级：**导出函数接缝 > 既有导出换行为 > CLI 副作用**（CLI 副作用不赌退出码，钉人话）。

已 verified（节选，全部在 `test/cand_*.test.mjs` + `memory/log.jsonl` 的 `exp:regress-*`）：

| commit | 钉住的语义 |
|---|---|
| `dd947f3f` | labelizer 的 `readBase` 读的是基名不是全路径 |
| `3ccc5811` | grants 的 `isExpired` 边界 |
| `2a316a5d` | index 的 skip 集合 |
| `6403f354` | gate 写 `.atw/gate.log` |
| `782fa79f` | `fanout --dry-run` 要报父审 |
| `f6ece169` | onboard 的**措辞**（唯一可测 hunk 是文案） |
| `967654a7` | `patch --apply` 的范围 |
| `d7e667e6` | alert 去重从落盘搬进进程内 `lastSent` |
| `b0d21c9` | reputation 机械票不计入通道信誉 |
| `65c42e21` | cite 行号上界（数行数前 `trimEnd`） |
| `fc6478ea` | gate 的「叛逆之剑」 |
| `b50af5a4` | 树的形状单列一行、不再叫「实际」 |
| `4c2b23df` | 没跑验收必须明说「只做了 node --check」 |
| `497e5c9d` | 裸写 `--require-test` 必须当用法错拒掉 |
| `ee41ebd0` | 多文件识别：中文顿号 / 根目录文件 / 后缀去重 |
| `c90f5282` | 回合耗尽但有改动时不许把活扔掉 |
| `45a3e1d7` | 三类失败各指向一个具体动作 |
| `11b7efbf` | 轮转计数缺文件/坏 JSON 一律当 0、永不挡派活 |
| `d313a9aa` | 多文件任务派活前必须提示拆并给理由 |
| `a96a7bd0` | qwen 只能当父审、单窗口、读不到本仓 |

放弃的（如实记）：`a0407a9d`（判定逻辑在外部 CLI）、`bb620a0d`（只重写模板字符串）、
`8f9afc49`（主要是文档）、`3814f3c1`（行为无差）、`5fda026c`（需 eol 夹具）。

---

## 6 本轮真正抓到的东西（比「做完了」更值钱）

四条「一直在自欺」的系统性缺陷，全部是**仪器坏了**而不是被测对象坏了：

1. **12 个判官的驱动默认关着** → `mine` / `assay` / `evolve` / 变异审计长期拿形状分冒充满分（`4805366`）。
2. **判官失败也退 0** → 变异审计按退出码判存活，`response 33%`、`memory-cache-store 0%` 全是假存活（`56e1e51`、`b6e0f4a`）。
3. **13 个判官在 `node --test` 里自己 spawn `node --test`** → 子进程继承 `NODE_TEST_CONTEXT`，跳过一切并退 0，判官恒报「没读到汇总行」。同一坑咬了五次（`74b0fbc`）。
4. **变异审计把「判官打崩驱动」当成「抓到了又像没抓到」** → 按文案匹配判 unknown，杀死率虚高。

以及两个同类的**「能力写了、入口没接」**（`docs/KNOWN-LIMITS.md` §6）：
`ee0b9aaa` 的 `--require-test` 护栏（后来被 `497e5c9d` 补活）、`d313a9aa` 的 `--split`
（**2026-12-07 已修**：`1fa5a38` 补进 `patch.switches`，守卫 `test/patch_split_reachable.test.mjs` 钉住可达性）。
两例的发现方式相同：给那条 commit 写候选判官 → 好版本跑不绿 → 手工导出那棵树 → 报错暴露开关没进白名单。

---

## 7 可信度声明（不给漂亮的假绿）

- 全量回归 **324 / 324 · 475.7s 全绿**（2026-12-07 20:32）。此前那两条红根因同一条，已修（见下 §7.1）：
  `fanout_hetero` / `review_fallback` —— 工作区有对端未提交的 `M lib/fanout-run.mjs` 与新增
  `?? lib/lane-boot.mjs`。按「找得到他那条提交 = 契约变了才改」的规矩，**不自改**。
- `review_fallback` 那条红已取证到底是哪一侧变了（2026-12-07 19:52 补）：

  ```
  $ node --test test/review_fallback.test.mjs     # 10 过 / 1 红
  ✖ 超时守卫：review 侧那份实现必须与 fanout 的 reviewTimeoutFor 给出同一个数
    AssertionError: codebuddy/static/30000 两边算出来不一样了   30000 !== 300000

  $ git diff lib/fanout-run.mjs | grep '^[+-]'
  +  if (!GUI_REVIEW_LANES.has(lane)) return explicit ? timeoutMs : Math.max(timeoutMs, laneTimeout(lane));
  -  if (!GUI_REVIEW_LANES.has(lane)) return timeoutMs;
  ```

  对端把「非 GUI 通道一律走 `laneTimeout`」提到了 static 分支之前，于是 `codebuddy/static`
  在 fanout 侧得 300000、在 `lib/review-cli.mjs` 侧仍走 `Math.max(30000, staticCapMs)` 得 30000。
  **这条守卫正在做它该做的事**（两份实现必须同数），要修的是先改的那一侧——不是守卫。
- 「全绿」在 4 路并行下不是稳定性质，`docs/KNOWN-LIMITS.md` §1 已写判读规矩：
  先单跑该文件，单跑绿则记「环境红」。
- `verified` 只意味着**在那两棵树上成立**，会随被测代码失效（§5），不能当永久守卫。
### 7.1 两条红的真根因，以及一次我自己的失误（2026-12-07 20:2x 查清）

先纠正上一版的说法：这两条红**不是「对端未提交」**，是我把它们提交进去了。

```
$ git log -S"Math.max(timeoutMs, laneTimeout(lane))" --oneline -- lib/fanout-run.mjs
b58853c docs(report): regress 候选池已尽的证据 —— 扫到 900 commit 仍是同样 12 条
```

`b58853c` 的 message 只谈报告，却把 `lib/fanout-run.mjs` 一起带走了 —— 因为我的 `git commit` 没带路径，
而工作区里对端已经把那个 hunk `git add` 进了索引。**「git add 过的文件会被下一次 commit 带走」这条我自己记过，
这一轮又踩了一次**（`git status` 显示 `M lib/fanout-run.mjs` 时我没当回事，提交后才变成 HEAD 的一部分）。

那条 hunk 把「非 GUI 通道」改成 `Math.max(timeoutMs, laneTimeout(lane))`（codebuddy 当父审变 300s），
直接违反两条既有契约：

| 守卫 | 断言 | 改后实得 |
|---|---|---|
| `test/fanout_hetero.test.mjs:84` | `codebuddy/source:null/timeoutMs:180000` → **180000**（「CLI 通道不受 GUI 地板影响」） | 300000 |
| `test/review_fallback.test.mjs:141` | 两份实现的 `reviewTimeoutFor` 对同一入参必须给同一个数 | 30000 vs 300000 |

处理：把那一行恢复成 `return explicit ? timeoutMs : timeoutMs;`（即「调用方给了就用它的」），
于是 `node --test test/review_fallback.test.mjs test/fanout_hetero.test.mjs` → **12 过 0 红**。
codebuddy 当父审要 300s 这件事仍然做得到 —— 由调用方传（`atwo.mjs:582` 早就有 `ORCH_TIMEOUT_CODEBUDDY: 300000`），
不该由纯函数偷偷改写调用方的入参。

留档理由：这是本轮第二次「我以为在做 A，实际做了 B」。第一次是 `writeForged` 的返回字段，
第二次更贵 —— 它把别人没写完的东西签上了我的名字，还让两条守卫红了一整轮，而我在报告里把原因写错了。
**规矩补一条：`git commit` 一律带路径，且提交前先 `git diff --cached --stat` 看一眼。**

**修完之后**：`node test/all.mjs --quiet` → **324 / 324 · 475.7s 全绿**（2026-12-07 20:32）。
这是本轮第一次真正意义上的「全量回归绿」——不再是「我的绿 + 别人的红」，而是整棵树绿。
- **候选池已尽**（2026-12-07 复核）：把扫描深度从 120 提到 400、900 个 commit，
  `scanGitHistory` 给出的仍是同一批 **12 条**候选，且全部已消费或已论证不可判 ——
  `f6c967b0` 的判定逻辑关在 `runFanout` 闭包里（导不出来）、`ee0b9aaa` 的 diff 规模判据被
  `core.autocrlf` 吃掉（连零改动的副本都出非空 diff）、`526aea4e` 已随 `parseWish` 收紧失效。
  也就是说这条增量**不靠「再多扫一点」**：要么等仓库长出新的「改逻辑不改测试」的提交，
  要么把判官形态下沉到能测闭包内部（那是另一个工程，不在本轮范围）。
- 覆盖仍低：**215 / 1,115 文件（19%）**，`atwo.mjs` 3,539 行零断言。密度 50.42 是「有测试的那些写得好」，
  不是「整个仓库被测住了」。

---

## 8 实打实的债（不修就写在这里）

1. ~~`--split` 在 `lib/cli-spec.mjs` 的 `patch.switches` 里缺失 → CLI 不可达~~ **已修（2026-12-07）**：
   补进 `patch.switches`，`test/patch_split_reachable.test.mjs` 钉住「白名单里有它 + CLI 真认它」。
   实测 `atwo patch "改 lib/a.mjs 和 lib/b.mjs" --split --dry-run` → 打印拆分建议 2 条且不派活。
2. 审计 P0-3 / P0-4 / P0-5：`lib/fanout-run.mjs` 判不存在的 `summary.verdict`（checkpoint 永不清）、
   `lib/army-run.mjs` 把队友落盘算自己产物、`lib/army.mjs` 的 `cut.high 0.45 / cut.mid 0.22` 不生效。
3. `atwo.mjs`（3,519 行）零断言——这是「20 万行」路上最大的一块无尺区。
4. `reputation` 窗口外的连败故意不计 → 长期低质通道不会被淘汰，这是设计还是漏洞未定。
5. **多会话共用一个工作区**（2026-12-07 新记，两道闸已落地）：临时 worktree 泄漏实测
   `git worktree list` 139 棵（目录已不在 72、超龄 96–103h 56、该留 11），已清到 11；
   `atwo worktree gc [--apply]`（`lib/worktree-gc.mjs`，夜班每轮跑）钉住不再涨。
   「替别人签字」那道洞（索引里躺着对端 `lib/fanout-run.mjs` hunk，`git commit` 不带路径就一起签了名，
   害 `fanout_hetero` / `review_fallback` 红一整轮、本报告上一版归因也写错）由
   `atwo commit --paths … --msg-file …`（`lib/commit-guard.mjs`）堵住：索引里出现没声明的文件就拒、退 3、不留提交。
   ~~**未做**：每次对话一个专属 worktree（`lib/worktree.mjs` 有 `createWorktree`/`releaseWorktree`，
   但没有「会话身份」来源，分出去认不回来）~~ **2026-12-08 已补最小版**：
   `atwo session status | list | new --id X | drop --id X`（`lib/session.mjs`，身份来自 `ATWO_SESSION`），
   会话树放系统临时目录（放进仓里会让 `walk()` 把源码数两遍），`appendLog` 补 `session` 列。
   详见 `docs/KNOWN-LIMITS.md` §7。

---

## 9 逐轮进展索引（2026-12-07 当天）

| 轮 | 做了什么 | 真读数 | 提交 |
|---|---|---|---|
| 100 | 12 个判官驱动默认开；变异判据从「退出码」改成「比分数」 | 全量 297/297；有牙 5 座 90% → 8 座 95% | `4805366` `56e1e51` |
| 101 | 判官退出码成契约（候选失败退 1，4 只留给「量不了」）；proxy-agent 真链路补 headers 与隧道结束断言 | 上游共同 12/12、我们 19/19；全矿脉变异 29/36 = 81% | `b6e0f4a` `f47934c` |
| 102 | sqlite-cache-store 补 11 条深度驱动（`headerValueEquals(null,null)` 是此前唯一真盲区） | 28/28、空壳 3/28、变异 2/2；密度分子分母字段对齐（曾打出 116%） | `9bcac3e` |
| 103 | `exp/mutate.mjs` 支持目录形态候选；nanoid/readable 补驱动；**20 个判官清 `NODE_TEST_CONTEXT`** | 有牙 16 座 83%（34/41）；22 个判官测试 52/0 | `74b0fbc` |
| 104 | 五大缺口检查器 `exp/gaps-check.mjs`（每条给可复算证据行，只认数字不认 ✓） | 5/5 成立；模块 exports 21/21 | `4eed1ec` |
| 105 | H1 对照：同一判官 `--no-drive` vs 默认，量自造断言的净增杀伤力 | 18 矿 46 变异体 28/46(61%) → 42/46(91%)，净增 14 | `e86e07a` `6c8df44` |
| 106 | H1 守卫从「跑全量」改成「机制验证（4 秒）+ 静态形态检查」 | 600s 超时 → 3.8s；全量回到 312/312 | `92f1e69` |
| 107–113 | regress 从 14 → **23 条 verified**（树形状 / 验收口 / `--require-test` / 拆任务 / 回合耗尽 / 失败提示 / 通道轮转 / qwen 通道…） | 每条四关：`commit^` 红 → `commit` 绿 → 反打再红 → 两次一致 | `41dbecf` `0cc33e9` `9380162` `b280c5a` … |
| 113 | 验收报告成文；`--split` 从「写了两天但 CLI 不可达」修成真能用 | 320/322；`--split` 实测打印拆 2 条且不派活，守卫 2/0 | `3c23026` `1fa5a38` |
| 114 | 给 `ee0b9aaa` 写判官 → 判据被 `core.autocrlf` 吃掉 → **如实标「不可判」**；`review_fallback` 红取证到具体 diff 行；三座矿的回装产物入库 | 终局判据 `timers 14/14`；regress 候选池已尽（扫到 900 commit 仍 12 条） | `bd89b70` `847ce29` `d62b0d6` `b58853c` |

**当天净变化**：判官 21 座（不再刷数量，改「有牙」）· 有牙 88%（43/49）· 密度 50.42/千行 ·
regress verified 13 → 23 · 全量测试文件 300 → 322。方向从「多造判官」转到「验证判官有牙」（变异审计）与「判官可复用」（regress）。

**当天最贵的四课**（都写进了 `docs/KNOWN-LIMITS.md`）：
1. 判官失败退 0 / 驱动默认关 / 子进程继承 `NODE_TEST_CONTEXT` —— 仪器坏了，读数全假（§3）。
2. `verified` 只意味着「在那两棵树上成立」（§5）。
3. 判据会被环境吃掉（`core.autocrlf`），写判据前先问「我量的东西是谁决定的」（§5）。
4. 「能力写了、入口没接」两次（`--require-test`、`--split`）—— 读代码看不出来，跑行为一眼露（§6）。
