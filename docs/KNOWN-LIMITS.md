# 已知限制（KNOWN-LIMITS）

记录「我们知道它不稳 / 不完美，并有证据」的地方。写进来的目的是**不让下一次误把环境问题当成逻辑红**。

## 1. 全量回归在本机 4 路并行下不是稳定绿

实测记录（2026-12-05）：

| 跑法 | 结果 | 判读 |
|---|---|---|
| `node test/all.mjs --quiet`（默认 4 路） | 271 文件里 `regress_live.test.mjs` 偶发红，形态有 `code=143`（SIGTERM）与 `code=3221225794`（0xC0000142 DLL 初始化失败） | 环境性：并行火力下进程起不来 / 被硬超时打断，不是判据红 |
| `node test/regress_live.test.mjs` 单跑 | **65 通过 / 0 失败**（连续三次） | 逻辑是绿的 |
| `node test/contract_freeze.test.mjs` 单跑 | **16 通过 / 0 失败** | 逻辑是绿的 |
| `TEST_PARALLEL=2 node test/all.mjs --quiet` | **1500s 未跑完，超时** | 降并行不是解法：单文件慢下来后总时长爆炸 |

已做的缓解（不掩盖真实失败）：

- `exp/regress/run.mjs` 的 `runAt` 外层超时 120s → **300s**（必须大于候选内层 180s，否则 `code=143` 是假红）。
- `runAt` 只对 **0xC0000142** 重试一次，其它退出码照红。
- `regress_live` 已在 `test/all.mjs` 的独占队列里串行跑。

仍存在的风险：**并行火力足够大时，`59e2f2d` / `fc6478ea` 会有一次环境性红**。判读规矩：
先单跑该文件；单跑绿 → 记环境红，不算回归；单跑红 → 才是真的。

## 2. 判官层面的已知盲区

- ~~`dispatch/mines/proxy-agent` 的 https 目标：我们的实现没有接 CONNECT 隧道~~ —— **已消除**（2026-12-05）：CONNECT→TLS 真隧道打通，本地假代理把 CONNECT 接到 openssl 现签的 TLS 源站，验证到「拿到源站正文 tls-ok」。共同 8 条两端都满分；另有 4 条隧道专属断言只在 `PA_OURS_ONLY=1` 计入 —— **上游 undici 的 https 分支走 `this[kClient].connect` 路径，在本沙箱下不可测**（报 `this[kClient].connect is not a function`），所以不许拿那 4 条给它判红。
- `undici` 的 CJS 模块族：**已打通**（`memory-cache-store` 20 例 + 17 条驱动 = 37/37、`sqlite-cache-store` 17/17，实现都在 `exp/cache/*.cjs`）。自动 carve 也在 2026-12-05 接通 —— 卡点不是 carve 不支持 CJS（它一直支持，会造 `module.exports` 桩），而是 `quarry/lib/seam.mjs` 的 `cjsExportsOf` **抓不到对象字面量里的最后一个名字**：`module.exports = { CacheStorage }` 解析出 0 个导出 → carve 报「这个单元没有导出，切不出题」，整条支线看起来像不支持。修法见 `test/seam_cjs_exports.test.mjs`（另修：`{ B: c }` 的值 `c` 曾被当成导出名）。
- **外部可绑定矿已尽**（2026-12-05 实测，不是估计）：
  - `undici`：196 个测试文件，`mine-screen` 判「8 个 strict、4 个同名可绑定」——那 4 个全都已经在 `dispatch/mines/` 里；其余测试要么 `require('..')` 打整包、要么要真服务器（`retry-handler.js` 1916 行 / 24 用例，但 `require('..')` + tspl + fake-timers + 真 http server）。
  - 其余 `_external` 仓：`dlv`/`esre`/`mitt`/`ms`/`plimit` 判「换仓」（框架不可跑或不同名）；`is` 有 1 个 strict，但 `test/test.ts` 依赖 jsdom / rxjs / tempy / expect-type 且要 `--experimental-transform-types`，实跑 `✖ test/test.ts` → 不可用。
  - 结论：**再靠「搬别人的测试」涨密度已经没油了**；要继续涨只能自造判官（必须记 `by:'ai'`，不进 external 占比）或从 git 历史造（`regress`，已 13 条）。
- `dispatch/mines/cachestorage`（第三个 CJS 单元）：能 carve，但判官是 WPT runner（`test/web-platform-tests/runner/test-runner.mjs`），assay 报「判官不可吐 JSON」→ `mine` 如实记「判官不可信（assay 没过）」并跳过整座矿，**没有把失败判成成功**。这类「能切但判官吐不出机器可读结果」的矿应当直接不建。

## 3. 超时口径必须分层

一次 143 的教训：**外层超时必须大于内层**。

| 层 | 位置 | 值 |
|---|---|---|
| 候选判官内部起 `atwo gate` | `exp/regress/cand_*.test.mjs` | 180s |
| 驱动跑候选测试 | `exp/regress/run.mjs` 的 `runAt` | 300s（本轮从 120s 提上来） |
| 测试文件整体 | `test/regress_live.test.mjs` 的 spawn | 300s |
| 全量运行器的单文件上限 | `test/all.mjs` 的 `SLOW_MS` | 300000（`regress_live` 已登记） |

任何一层小于上一层需求，都会得到「看起来像判据出错」的假红。

## 4. 「可收割」与「可绑定」之间的落差（2026-12-06 起由机器判，不再靠人眼看）

`_external` 侧 **558 个测试文件 / 8,603 条断言**至今零收割。原因不是「没看见」，是三层过滤每层都要砍掉很多：

| 层 | 判据 | 实测（`node exp/mine-screen.mjs`） |
|---|---|---|
| 可收割 | 测试文件能被 `node --test` 跑起来 | `undici` 抽 60 个 → 53 green / 3 red / 4 broken（88%） |
| 可绑定 | 只引 1 个 lib 模块、不打 `require('..')` 整包 | 53 个 green 里 **4 个**（7.5%） |
| 可运行 | 无 server / ts / fake-timers / fixtures / env 依赖，且**没挖过** | 4 个全部已有矿脉 → **净增 0** |

`exp/mine-screen.mjs` 现在把后三层做成静态判定（`blockers` / `mined` / `bindable`），并给出一条下限：**至少 3 条断言、模块名不是 `scripts/` 或隐藏目录**——否则候选表会被 `core/symbols`、`scripts/release`、`.url-alphabet` 这类形状噪声灌满（第一版就是这样，前五条里四条是噪声）。

现状读数：**可直接当尺子 1 个（`undici` 的 `core/symbols`，约 18 条断言）**，绑得上但跑不起来的按原因分布：`ts 1 · server 2`。

结论写在工具里也写在这里：**靠搬别人的测试涨密度已经见底**。要涨只剩两条路，都必须如实标来源：

1. **自造判官**（`source:'self'`，记 `by:'ai'`，不进 external 占比）——已 13 座 / 167 例，占例数 22%
2. **从 git 历史造**（`regress`，红→绿→反向变异再红，已 21 条 verified / 89 条断言）

**不许做的事**：把自造尺子混进 external 计数。`lib/oracle-density.mjs` 的 `scanJudgeSources()` 已按结构判（有 `upstream/` 才算外部证据，只有 `drive.cjs` 算自造，两者都有记 `mixed` 并两条轴各自计数）。

## 5. regress 候选判官会随被测代码失效（2026-12-07）

`verified` 的含义是「在这两棵树上成立」，**不是永久守卫**：

- `526aea4e`（vow forge 的 walkAt 跳过隐藏目录）当初四关 verified，后来 `lib/vow.mjs` 的 `parseWish` 收紧，同一条 wish 铸不出条目 → 在今天的树上恒红。已移到 `exp/regress/cand/` 留档。
- 判据：候选判官若在**当前树**上跑不绿，就不能留在 `test/` 里当守卫——那会变成一条永久噪声，训练人「红是正常的」。要长期守这个行为，得另写一条不依赖具体文案解析的断言。
- **第二条：判据本身会被环境吃掉。** `ee0b9aaa`（删掉 `alignEolToMain`）看起来最好写——「只改一行就只该出一行 diff」。实测 2 条断言 2 红，原因是 Windows 上 `core.autocrlf` 先把 EOL 归一，连**一个字节都没改**的副本都出非空 diff。这条不是代码不对，是判据量在了 git 的配置上。归档在 `exp/regress/cand/cand_no_align_eol.test.mjs`。教训：写判据前先问「我量的这个东西，是谁决定的」——如果答案里有 git 配置、编辑器设置、区域设置，那就先造一个不依赖它们的量法，否则就诚实地标「不可判」。

## 6. 两个「能力写了、入口没接」的实例（同类缺陷，值得当模式记住）

| commit | 写了什么 | 为什么不可达 |
|---|---|---|
| `ee0b9aaa` | `--require-test` 的护栏（缺 `--test` 就报用法错） | 开关没进 `lib/cli-spec.mjs` 的 `patch.switches` → `atwo.mjs` 的未知参数护栏先拒了它。后来 `497e5c9d` 补进白名单才接通 |
| `d313a9aa` | `--split` 真拆串行跑 | 同上：`lib/patch-cli.mjs` 自己的过滤器认它，但 `patch.switches` 里没有 `--split` → CLI 直接「不认识的参数」。**2026-12-07 已修**（补进 `patch.switches`），并由 `test/patch_split_reachable.test.mjs` 钉住 |

发现方式都是同一个：给那条 commit 写候选判官时，好版本上跑不绿 → 手工导出那棵树跑 → 看清报错。这类缺陷用「读代码」很难发现，因为代码看上去是对的；用「跑行为」一眼就露。

## 7. 多个会话同时改这一个仓（2026-12-07 实测，已有两道闸）

同一个工作区被多个对话一起改时，有两种会真正咬人的事故，都不是「代码写错」而是「作业面没分开」：

| 事故 | 实测 | 现在的闸 |
|---|---|---|
| 临时 worktree 泄漏 | `git worktree list` **139 棵**，其中目录已不在 72、超龄 96–103h 56，只有 11 棵该留。regress/probe/patch 每跑一次建几棵、从没人收 | `atwo worktree gc [--apply] [--age-hours 24]`（`lib/worktree-gc.mjs`）：只认临时前缀、主工作区与当前 cwd 永不动、`--apply` 才删。已清 128 棵、剩 11；夜班 `AtwoTick` 每轮跑一次 |
| 替别人签字 | 2026-12-07 我提交一份报告，索引里躺着对端 `git add` 的 `lib/fanout-run.mjs` hunk；`git commit` 不带路径，把那半截一起签了名 → 两条契约红一整轮，报告归因也写错 | `atwo commit --paths a,b --msg-file f.txt`（`lib/commit-guard.mjs`）：只要索引里出现没声明的文件就拒（退 3，不留提交），并指出三种处置。路径先归一（反斜杠 / `./` / Windows 大小写），否则同一个文件换写法会天天误报 |

两条纪律（比工具更重要）：

1. **`git commit` 永远带路径，或者干脆走 `atwo commit`。** 提交前 `git diff --cached --name-only` 看一眼有哪些别人的东西。
2. **别人的红不认领、也不替他改。** 判断「契约变了还是他还在飞」只有一个办法：`git log --grep=<关键词>` 找得到那条提交 → 契约变了，我改我的守卫；找不到 → 他在飞，写信等他。

未做 ~~（写在这里而不是假装有）：每次对话一个专属 worktree 的分流仍是手动的~~ **已于 2026-12-08 补上最小版**：`atwo session status | list | new --id <名字> | drop --id <名字>`（`lib/session.mjs`），身份来自环境变量 `ATWO_SESSION`。

三个设计决定值得记住：

1. **会话树放系统临时目录，不放 `<repo>/.atw/sessions/`。** 放仓里会让 `walk()` 把同一份源码数第二遍（密度 / seam / grep 全部重复计数），而这类污染是静默的。代价是目录名必须自带仓库指纹（`atwo-session-<repo sha1 前 8>-<id>`），否则不同仓的同名会话会撞。
2. **不认识身份就诚实地说「未隔离」。** `atwo session status` 在没设 `ATWO_SESSION` 时明确打印「你和别人改的是同一个目录」，并且这句话是**机器可判的**（退出码 3）。假装隔离的后果是两个人以为各改各的，实际还在同一个目录里互相覆盖。
3. **「有一条会话树」≠「在树里干活」。** status 会区分 `exists`（树建了没）与 `cwdInside`（当前进程是不是真在里面），只建不 cd 的话它会直说「只建不 cd 等于没隔离」——这正是最容易骗过自己的那一步。

同时账本按会话切开：`appendLog` 从 `ATWO_SESSION` 补 `session` 列（没设就不写，不编假值），`memory/log.jsonl` 因此能回答「这行是谁改的」。



probe
