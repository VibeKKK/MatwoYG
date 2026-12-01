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
