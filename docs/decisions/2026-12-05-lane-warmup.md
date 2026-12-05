# 为什么「千问办公 / qoder 通道从来没用过」—— 鸡生蛋，以及拆法（2026-12-05）

## 先纠正一处口径
- **qoder 不是 GUI 通道**：`lib/lanes.mjs` 里它 `kind: 'cli'`，能读仓库（canRead=true），免费。
  台账 `memory/cost.jsonl` 里它已经被派过 **211 次**（fanout-child 13 / fanout-review 197）。它一直在干活。
- **qwen（千问办公）才是 GUI 通道**（`kind: 'gui'`，canRead=false，免费，roles 只有 review）。
  在 `REVIEW_ORDER` 里排第 6（`['codebuddy','codex','qoder','deepseek','doubao','qwen','workbuddy','trae','ollama']`）。

## 真因：默认父审不看 REVIEW_ORDER，看台账
`lib/fanout-run.mjs:75 pickReviewLaneDetail()` 的挑选顺序：
1. 读 `memory/reviewer-ledger.jsonl` 最近 400 行、24 小时内；
2. 只留 `verdict === 'usable'`（最近 5 次里至少 3 次成、失败不连续超 2 次）；
3. 排除主力通道（异源优先），按中位耗时升序；
4. `recommendReviewers` 再按「真跑验过 > 只探活过 > 真跑失败过」三档排。

于是任何一条**从没被派过活**的通道，台账里没有成功记录 → 永远是 `unknown` → 永远进不了池 → 永远不被派活。
这就是鸡生蛋：不是它不能干，是没人给它第一次机会。

`ATWO_LANE_ROTATE=1` 能轮转，但默认关，且只在 `planLanes` 里生效，管不到这条池子逻辑。

## 拆法：`tools/lane-warmup.mjs`
给「近 24 小时没有成功记录」的 review 通道各发一次**最小的真审查**：一段五行样本
（`SAMPLE` 第 3 行是 `if (n < hi)`，正确应为 `<=`），要求严格两行回答且第一行必须是「文件:行」。
拿到引文才算成功；失败也**必须**记一行（`verdict: 'failed'`），不许只记成功的。

```bash
node tools/lane-warmup.mjs                      # 所有近 24h 没成过的 review 通道
node tools/lane-warmup.mjs qwen trae --timeout 70000
```

### 2026-12-05 15:20 实测（四条 GUI 一起过一遍）
| 通道 | 结果 | 耗时 | 事实 |
|---|---|---|---|
| qwen | ✓ | 16.8s | 给了 `sample.mjs:3`，指出 `n < hi` 应为 `<=` |
| workbuddy | ✓ | 13.0s | 给了 `sample.mjs:4` |
| trae | ✓ | 16.0s | 给了 `sample.mjs:3`（**首次判「0 字符」是我读错字段**，见下） |
| doubao | ✗ | 70.0s / 150s | 超时。客户端自己回「工具被禁用」，`probe1.txt`/`probe2.txt` 都没落盘 |

### 更正：trae 的「0 字符」是读字段的错，不是通道的错
第一版 `judgeAnswer` 只读 `out.text`，而 trae / doubao / deepseek 返回的正文在 `addedText` 里
（`agents/trae.mjs` 的 result 只有 `addedText / source / outputChars`）。
于是「回答了但字段读错」被判成「通道干不了活」—— 正是 MG 最反对的那种错：拿错尺子给结论。
修法：`out.addedText || out.text || out.content || out.answer`，依次降级。
修完 trae 一次过（16.0 秒，引文 `sample.mjs:3`）。

### 豆包为什么真的不行（2026-12-05 16:0x 实测）
- 直接问它「调用文件写入工具写 probe2.txt，并贴出工具返回的真实结果」→ 它回 **「工具被禁用」**。
- `probe1.txt` / `probe2.txt` 都不存在；`.mailbox` 里 14:14 之后 7 个 `*.task.md` **一个 `.result.md` 都没有**，
  最后一次真结果文件是 **11:56** 的 `tmx9vrfi2rovk.result.md`。
- 也就是说：客户端会回「完成」「写了一行」，但工具根本没执行 —— 这是**声明成功**，不是通道慢。
- 客户端设置里翻过 `插件·技能·连接器` / `工作模式设置` / `隐私与权限`，没找到能复活的开关；
  它需要人在客户端里把「工具/电脑使用」权限重新打开（或者在会话里给的授权弹窗上点允许）。

预热后 `pickReviewLane({avoid:['codebuddy']})` 选的是 **qoder**（usable，中位 13.6s）；
qwen 已从 unknown 变成 usable —— 它现在有机会被自动选中了。

## 还没做
- trae / doubao 今天真坏了（`agents/trae.mjs` 的换模型链、`agents/doubao.mjs` 的回合等待），这是下一件活。
- 预热只在手动跑；要不要挂进 `AtwoTick`（每天一次，只测没成过的）待定 —— 那会每天多花 4×十几秒到一分钟的 GUI 调用。
- `test/lane_warmup.test.mjs` 3/3 只守了判据与「失败也记账」，没守真跑。
