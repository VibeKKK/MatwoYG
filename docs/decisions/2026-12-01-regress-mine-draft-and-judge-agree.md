# 批量造判官、草稿转化率、判官互相打架（2026-12-01 夜）

三个小时的四块活里，前三块是同一件事的三层：**能不能自动量出「这条修复有尺子」**。
写完的结论比预想的难看，但都是真跑的：

| 层 | 问的问题 | 实测答案 |
|---|---|---|
| mine | 历史修复能配上现成测试吗 | 20 条候选，**立起 0 条**；10 条尺子太钝、9 条根本没有测试碰过 |
| fill | 机器出骨架 + 通道填断言，能立起来吗 | 8 次 → **3 条 verified**（37.5%）、1 条判不出来（诚实）、4 条断言写错了事实 |
| agree | 同一份证据两个判官会一致吗 | 5 样本 **一致 4 / 打架 1**，12 张票全带「文件:行」 |

## 一、atwo regress mine（lib/regress-mine.mjs）

`judge` 一次只判一条、每条新建两棵树；要回答「历史上多少修复能配上一把尺子」，必须批量。

- **传感器怎么挑**：测试文件名含源文件 basename 记 +3；`git grep -l -F -e <base>.mjs <sha> -- test` 命中记 +2；取前 `--sensors` 个。
- **一条候选只建一次树**：`exportTree(sha^)` + `exportTree(sha)`，对每个传感器调 `judgeCandidate`；no-gradient 换下一把，verified 立即停。
- **收工必拆**：`worktree remove --force` ×2 + 按 destRoot 删（`exportTree` 会在 destRoot 下再套一层 rev 目录，只删 dirname 会留半截）+ `worktree prune`。

实测（`--limit 200 --max 20 --sensors 3 --timeout 90000`）：**20 条 · verified 0 · no-gradient 10 · no-sensor 9 · good-also-red 1 · 75s**。
看板落 `.atw/regress/board.json`（contract `atwo-regress-board/1`）。

抽一条对账：`judge 6403f354 --cmd "node test/atwo_doctor.test.mjs"` 与 mine 的结论一致（都是 no-gradient）—— 批量没有偷工。

## 二、草稿器（lib/sensor-draft.mjs + `regress draft|fill`）

既然现成测试盯不住，那么量下一件：**机器出骨架 + 通道填断言，能把多少条变成 verified**。

- `symbolsFromDiff` 只认 diff 里新增的导出（`export function` / `export async function` / `export const`），同名去重。
- `draftFor` 生成的骨架**自带「未填写就必红」护栏**（`throw new Error('草稿未填写：把 TODO 换成真断言')`）—— 否则空壳测试在坏树上也绿，会把 no-gradient 冒充成功。
- `fillPrompt` 七条硬约束，其中第 5–7 条是踩坑后补的：
  1. import 只能相对路径 —— 绝对路径在 Windows 上直接 `ERR_UNSUPPORTED_ESM_URL_SCHEME`（第一次 fill 就栽在这）；
  2. 不许假设 node_modules / 不许调 atwo 命令行 / 不许读 .atw；
  3. 先在「修复后」的代码上把断言过一遍（它必须绿）。
- `judgeDraft` 把 sensor.mjs 写进两棵树根，再走 `judgeCandidate` 三条判据（坏红 / 好绿 / 反变异再红）。

实测 8 次 fill（lane deepseek）：

| 结果 | 条数 | 样本 |
|---|---|---|
| verified | 3 | a175f5b、3814f3c1、6403f354 |
| UNJUDGEABLE（理由准确） | 1 | f6ece169：可观察改动全是 console.log 措辞 |
| good-also-red（断言写错事实） | 4 | 5ad512eb ×2、dd947f3f、d7e667e6 |

good-also-red 的成因值得记住：**通道会把「它以为的 API」写进断言**。例如断言 `adapter.engines()` 必须返回 Map，实际是 `{ list, get, names }` 普通对象；又如断言日志里必须出现 `new Date(now).toISOString()`，而实现用的是真实时钟、根本不接注入的 now。
第一次 5ad512eb 是格式错（绝对路径），补完提示词后变成语义错 —— **瓶颈在断言语义，不在格式**。

## 三、判官对照（lib/judge-agree.mjs + `regress agree`）

「判定质量 = 判官质量」这句话以前没有数字。这里做的不是判定，是**判官之间的对照实验**：同一份 diff + 同一份测试，两条通道各判一次，记结论与引文。

- 回话只认四行：`VERDICT/CITE/WHY/BROKE`；没有 VERDICT 行一律 `NO-VERDICT`（不猜）；`CITE: none` 不算引文。
- `agree()` 三态：`incomplete`（有效票 < 2）/ `agree` / `conflict` —— 一张票既不算一致也不算打架。
- 账本是 append-only 但**合并时以最后一份为准**（`sha|lane` 为键），所以三方对照可以分次跑出来。

实测一（deepseek + qoder，5 样本）：**一致 5 / 打架 0 / 带引文 10 张票**。
实测二（再加 codebuddy 判 2 样本）：**5 样本 · 一致 4 · 打架 1 · 带引文 12 张票**。
冲突样本 a175f5b：deepseek 与 qoder 判 ACCEPT，codebuddy 判 REVISE，理由是「量到的是辅助函数 downgradedNote，不是这条 bug 的 409 行插桩」。

### 这一块最值钱的发现

机器判 verified 的 `6403f354` 与 `d7e667e6`，三个判官全判 REVISE：

- 6403f354 的传感器读真实共享的 `.atw/gate.log`，qoder 实测该文件 580876 字节 / 371910 个码元，`slice(before)` 是空串 → **干净树里第一次能过、第二次起必红**；
- d7e667e6 断言里用了注入的 `now`，而实现用真实时钟 → 修复后照样挂。

也就是说：`judgeCandidate` 只证明「这一次、在干净树里成立」，**判官能抓到「一次性成立」的脆弱传感器**。两者不是冗余，是互补。
诚实附注：判官读的是 HEAD 版本代码，与被判 commit 的树可能有时间差 —— 这条差异本身也值得后面量。

## 四、接线期踩到的两个坑（都是「看不见的错」）

1. `lib/cli-spec.mjs` 的 `strict: true` 会让 CLI 直接把没声明的 flag 挡掉（`不认识的参数：--only`）—— 新子命令必须先补 spec。
2. `test/score_rubric.test.mjs` 要求每条判据有 `claim` 字段（不是 `note`），且 `grep` kind 读的是 `c.file` 不是 `c.path`；写错时表现为 `path.join(undefined)` 崩在 score.mjs:36。

## 五、验收

```
node test/regress_mine.test.mjs   32 通过 / 0 失败   （合成 git 仓库真起 worktree）
node test/judge_agree.test.mjs    22 通过 / 0 失败
node test/all.mjs --quiet        226 / 226 · 146.6s
node atwo.mjs gate --no-tests    10 绿 / 3 跳过（tests/accept/e2e） · 25.7s
node tools/score.mjs             95.3 / 100（45 条判据，唯一红 J10e 人工复核）
```

## 六、还没做

- 判官读 HEAD 而非判 commit 的树 —— 这是对照实验的系统误差，下一轮要把「判官看到的是哪棵树」钉死。
- mine 的 no-sensor 9 条（patch / adapters / store 这类）说明这些模块**从来没人写过测试**，不是判官不够聪明。
- 草稿器的 62.5% 失败率还没归因到「提示词 / 模型 / 任务本身判不出来」三者的比例。

## 七、第二轮：把两个系统误差真量了一遍（2026-12-02 00:0x）

### 7.1 传感器盲区：no-sensor 9 → 5

第一轮 9 条 no-sensor 里，patch / dispatch / mailbox 这类「命令层」模块几乎不会被测试 `import`——测试是 spawn 一个 CLI 动词去碰它们。
于是 `pickSensors` 补两档弱信号：

- 文件名 stem 去掉 `-cli/-server/-worker/-adapter` 后缀后再按名字撞（+2）；
- `git grep -l -E 'atwo <stem>\b' <sha> -- test` 命中（+1，最弱）；

重跑 `mine --limit 200 --max 20 --sensors 3`：**no-sensor 9 → 5、no-gradient 10 → 14、verified 仍 0**。
新增的 5 条里有一条 `967654a7 (patch --apply)` 现在能配上 `test/patch.test.mjs`——它照样是 no-gradient，但至少这句话现在是量出来的，不是猜的。

### 7.2 假梯度防线：坏树里不存在的传感器必须跳过

如果传感器文件是这次 commit 才加的，坏树上 `node test/x.test.mjs` 会得到 ENOENT —— **那是「文件不存在」不是「抓到了 bug」**，直接判会伪造 verified。
现在 `mineCandidates` 先 `fs.existsSync(bad.dir + sensor)`，缺了就记 `sensor-absent-in-bad-tree` 并换下一把。测试里专门钉了这条（合成仓库 c3 提交同时加文件与测试 → 必须不许 verified）。

### 7.3 判官读的是 HEAD，不是被判 commit 的树

`agree` 现在把改到的文件正文（`git show <sha>:<path>`，最多 3 个文件 × 140 行）塞进提示词，并明说「这是判据的真相来源，不要用别处的代码推断」。

效果是**部分有效**：

- 重跑 5 样本（deepseek + qoder）：**一致 4 · 打架 1 · 带引文 11 张票**，与补上下文前基本同构；
- deepseek（HTTP，读不到仓库）明显更贴 diff；**qoder（CLI，能读仓库）仍旧回去看 HEAD** —— 它的理由里直接写「当前 HEAD 写成 `[ISO] [level] title :: body`，我实跑 HEAD 得 exit=1」。

结论（比「修好了」诚实）：**能在仓库里读的判官会自己挑真相来源，喂材料不能禁止它去别处看。**要把这条误差真正钉死，得让判官在「那个 commit 的 checkout」里跑（换人链要能指定工作目录），这是下一轮的事。

### 7.4 这一轮的验收

```
node test/regress_mine.test.mjs   35 通过 / 0 失败（+3：弱信号命中 / 坏树缺传感器不许 verified）
node test/judge_agree.test.mjs    26 通过 / 0 失败（+4：提示词必须带文件正文并写明真相来源）
```
## 八、第三轮：判官准确率（拿机器当金标准）+ 两个自己的 bug

### 8.1 判官「一致」不等于「对」

前一轮量的是两位判官一不一致。一致率高只说明它们脾气像，不说明它们判对。
这一轮换个问法：**机器那三条判据（坏树红 / 好树绿 / 反变异再红）当金标准，判官票对不对？**

新 `lib/judge-audit.mjs`：`classify(machineVerdict, votes)` 五分类，`auditSamples` 汇总，落 `.atw/regress/audit.json`；
CLI `atwo regress audit [--limit N]`（对每个 `filled-*.mjs` 重算 `judgeDraft` 得机器判定，再读 `.atw/judge-agree.jsonl` 的票做分类；`judgeTooLenient > 0` 才 exit 4）。

首跑 7 个样本：

| 类别 | 数量 | 含义 |
|---|---|---|
| both-accept | 2 | 机器与判官都说行 |
| both-reject | 2 | 机器与判官都说不行 |
| judge-catches-fragile | 1 | **机器说立起来了，判官说这把尺子有毛病** |
| judge-too-lenient | 0 | 坏树也绿却判行（一个都没有，说明判官不是只会点头） |
| unvoted | 2 | 没问过判官 |

`judge-catches-fragile` 那条是 `6403f354`（闸门自记账）：三个判官一致 REVISE，理由全都指向同一件事——
断言的 `before` 来自真实 `.atw/gate.log`，而那个文件还有计划任务 `AtwoGate` 在写，`slice(before)` 第二次起会空；
qoder 还给了字节数（580876 字节 / 371910 码元，中文 3 字节 1 码元）。机器判 verified 是因为它只在干净树上跑了一次。

结论：机器的三判据证「这一次成立」，判官证「换一次环境还成不成立」。两者不是同一把尺子，互补，谁也不能顶替谁。

### 8.2 bug 一：传感器选型永远认不出「只靠 import 认亲」的测试

`pickSensors` 里 `git grep -l <pat> <sha> -- test` 的输出是 `sha:path`，我直接 `new Set(out.split('\n'))` 当路径用，
于是 `importers.has('test/x.test.mjs')` 永远 false —— 只有文件名撞上（`outcome.mjs` → `outcome.test.mjs`）的测试被选中，
「名字不撞、只 import」的测试永远选不中，报告里却写着「仓库里没有测试碰过这些文件」。

实测：`32881499` 改 `lib/subagent.mjs`，`test/self_patch.mjs` 里确实 import 了它，看板却记 no-sensor。
修法：`const bare = (s) => String(s).trim().replace(/^[0-9a-f]{7,40}:/, '')`，两处 grep 结果都过一遍。

修后重跑 `atwo regress mine --limit 60 --max 20 --sensors 3`：**no-sensor 5 → 0**（13 条候选全部配上尺子），
no-gradient 12 / good-also-red 1 / verified 仍 0。前一轮「no-sensor 5」里其实混着这个 bug，不能算仓库缺口。

回归测试钉死：合成仓库里加一对「名字撞不上、只靠 import」的模块与测试，`pickSensors` 必须认出来（`regress_mine.test.mjs` 36 通过 / 0 失败）。

### 8.3 bug 二：`git grep` 的动词弱信号同样被前缀污染

同一处（`verbTests.has(t)`）也是拿带前缀的字符串比对，所以「命令层模块靠动词名认亲」那一路其实从来没生效过——
前一轮把 no-sensor 从 9 压到 5，压下去的全是文件名撞上的那一路，弱信号一路是零。这个修正后两条路才是真的都在工作。

### 8.4 验收

```
node test/judge_audit.test.mjs    16 通过 / 0 失败（五分类 + 汇总 + 落盘）
node test/regress_mine.test.mjs   36 通过 / 0 失败（+1：只靠 import 认亲）
atwo regress audit --limit 8      7 样本 · 有票 5 · 判官抓到脆弱尺子 1 · 判官太松 0
score/rubric.json                 v10（48 条）：+J23 判官准确率测试 / +J23e audit.json 落盘 / +J24 剥前缀
```

### 8.5 还没做

- 判官在「那个 commit 的 checkout」里跑：qoder 会自己回读 HEAD，喂正文禁止不住它去别处看；要钉死得给换人链一个工作目录参数。
- `judge-too-lenient` 目前是 0，但样本只有 5 条有票；要等到几十条才能说「判官不松」。
- `unvoted` 两条（`dd947f3f` / `f6ece169`）该补问一次，现在只是没问。
## 九、第四轮（02:12 → 03:00）：样本放大后，结论变得更难看

### 9.1 现成测试的覆盖率（16 条候选）

`atwo regress mine --limit 120 --max 60 --sensors 2`：

```
candidates 16 · verified 0 · no-gradient 15 · good-also-red 1 · no-sensor 0
```

上一轮 0/12/1 只有 13 条，这一轮扩到 16 条仍然是 0。**历史上那些「改了源码没补测试」的修复，仓库里现成测试一把都量不到。**
这不是判官不行，是没有人写过那条断言。

### 9.2 草稿器在放大样本上的转化率（6 条 fill）

| commit | 机器判定 | 说明 |
|---|---|---|
| `8f9afc49` | **verified** | 红 → 绿 → 变异再红 |
| `55a80a3f` | **verified** | 同上 |
| `967654a7` | **verified** | 同上 |
| `2a316a5d` | good-also-red | 断言 assumed 路径归一化行为 |
| `bb620a0d` | good-also-red | 断言的副作用前提没建起来 |
| `782fa79f` | good-also-red | 调用签名猜错 |

转化率 3/6（累计 6/14 ≈ 43%）。比上一轮 3/8 略高，但样本太小，只能说「能立起来，不稳定」。

### 9.3 三类失败，不是一类

把三份失败草稿放进好树里真跑，报错原文（不再靠猜）：

```
2a316a5d  AssertionError: should.mjs 应命中 <root>/lib/should.mjs，实际命中 lib/should.mjs
bb620a0d  AssertionError: save 应写出文件
782fa79f  TypeError: Cannot set properties of undefined (setting 'data')
```

对应三种毛病：

1. **把期望当事实**：通道照着 diff 的意图写「应该返回绝对路径」，实现返回相对路径——它写的是自己以为的规矩，不是代码的规矩。
2. **环境前提没建**：断言依赖某个目录/文件已经存在，草稿里没先造。
3. **调用签名猜错**：以为动词对象上已经有 `result.data`，实际调用方式不同。

这三类对应三种修法（给出入参契约 / 先造夹具 / 先跑一遍修复后代码再写断言），第三类 `fillPrompt` 里已经写了却仍会犯——说明提示词约束只能降概率，不能保证。

### 9.4 判官准确率（12 样本 / 8 有票）

```
双方都说行 3 · 双方都说不行 3 · 判官抓到脆弱尺子 2 · 判官太松 0 · 无票 4
```

两条 `judge-catches-fragile` 都是机器判 verified、判官一致 REVISE：

- `6403f354`（上一轮已知）：断言读的是还有定时任务在写的真实日志。
- `8f9afc49`（本轮新增）：**断言是对源码做正则匹配**，把那段调用删掉换成注释照样绿。
  deepseek 原话「断言的是文本里存在这段调用，而不是真的跑了一次 gate」；
  qoder 原话「这组断言只能证明某段字符串存在」。

这条很重要，它是**机器判据的一个真盲区**：坏树/好树/反变异三判据都看「退出码变化」，而「正则匹配源码文本」在坏树上会因为字符串消失而红，看起来像抓到了 bug，实际上量的是文本不是行为。
判官能看见，机器看不见。这就是为什么两套尺子都要留。

`judge-too-lenient` 仍是 0（8 条有票），只能说「目前没抓到判官瞎点头」，不能说判官不松——样本还太小。

### 9.5 验收

```
atwo regress mine --limit 120 --max 60   16 候选 · verified 0
atwo regress fill ×6                     3 verified / 3 good-also-red
atwo regress agree --lanes deepseek,qoder 12 样本 · 8 有票
atwo regress audit --limit 12            抓到脆弱尺子 2 · 太松 0
```

### 9.6 还没做

- 对「正则匹配源码」这种假传感器加一道机器判据：断言文件里出现 `readFileSync` + 正则匹配模块源码时，标记 `text-only-sensor` 并要求人工确认。
- 4 条 unvoted（`2a316a5d` / `967654a7` / `bb620a0d` / `dd947f3f`）还没问。
- 样本要上百条才能对 `judge-too-lenient` 下结论。
### 9.7 收尾补丁：`text-only-sensor` 拦截（同日 02:55）

9.4 里那条判官抓到的假传感器（`8f9afc49`）不该等判官来抓——机器自己能先拦。
`lib/sensor-draft.mjs` 新增 `textOnlySensor(code)`，三条判据：**读了文件 + 对文本做 `assert.match` + 没有 import 任何相对模块**。
命中时 `judgeDraft` 在建树之前直接返回 `verdict: 'text-only-sensor'`（`opts.skipTextOnlyGuard === true` 可跳过）。

实测（13 份历史草稿逐份扫）：**只有 `8f9afc49` 被标记，其余 12 份零误判**。

改判后的准确率表（同一批样本、判官票没变）：

```
12 样本 · 8 有票 · 双方都说行 3 · 双方都说不行 4 · 判官抓到脆弱尺子 1 · 判官太松 0 · 无票 4
8f9afc49  机器:text-only-sensor  deepseek:REVISE qoder:REVISE   [both-reject]
6403f354  机器:verified        deepseek/qoder/codebuddy 全 REVISE   [judge-catches-fragile]
```

`judge-catches-fragile` 2 → 1 不是判官变差，是**机器补上了那块盲区**：原先机器看不出来、判官能看见的那类，现在两边一致。剩下的 1 条（真实日志被别的进程写）机器仍然判不了——它只在干净树上跑一次。

回归测试：`regress_mine.test.mjs` 40 通过 / 0 失败（+4：text-only 认得出 / 行为断言不误判 / judgeDraft 建树前就拒 / 理由写清原因）。
### 9.8 最终验收（03:03）

```
node test/all.mjs --quiet     227 文件 · 226 通过 · 假红 1（复跑已绿）· 248.2s
atwo gate --no-tests          全绿（tests/accept/e2e 三步没验）
node tools/score.mjs          95.6 / 100（权重 173/181，50 条），唯一红 J10e（人工复核账本空）
regress_mine 40 / judge_agree 26 / judge_audit 16   全 0 失败
```

那条假红是并发跑测期间 peer 会话在写同一仓库导致的，复跑即绿 —— 不是代码问题，但记在这里，免得下次以为全绿。





