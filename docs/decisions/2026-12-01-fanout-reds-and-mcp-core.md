# 2026-12-01 · fanout 三个红 + 全量测试第一次跑通（219 文件 / 4 路并行）

## 现象

`node test/fanout_follow.test.mjs` 5/1失败、`fanout_observability` 9/2、`fanout_hetero` 9/1；
`node test/all.mjs`（重写后第一次真跑）219 个文件里 8 个红，跨 130–259 秒。

## 根因（四条，逐条可复算）

1. **补票把「分片」的契约撞了**。2026-11-28 加的 `fillMissingVotes` 会在父审没给票时再问一次。
   - `fanout_follow` 数 ask 次数（3 → 4）；
   - `fanout_observability` 数分片数（2 → 3）并把「空片理由」覆盖成补票结论。
   修法：这两条用例只测分片/逐路回调，显式 `voteRetry: false`；另加一条新用例
   （`fanout_observability` 第 4 组）正面钉住补票契约：多问一次、补到的票记在产物上、
   `voteRetry.got > 0`、且不许把原来的空片理由抹掉。

2. **空片理由被通道错误文案顶掉**。`assembleReviews` 原来 `o.err` 优先，于是「父审回了 0 字」
   被写成「父审这一片调用失败：…」——读者看不出它压根没回东西。改成先判空：
   `父审这一片返回了空内容（<通道自己的错误>`）。这是事后唯一能区分「该重跑」与「该修解析」的线索。

3. **机器挑的坏通道名把整批活打穿**。`lib/fanout-run.mjs` 里 `resolveAsk` 抛错时，
   `if (!laneDef(reviewLane)) throw e` 一律抛 —— 但名字来自台账（历史遗留/拼错）时，
   这不是用户的排版错误，该由换人链救回来。
   现在：**只有 `opts.reviewLane`（用户亲手写的名字）才抛**；台账挑的坏名字 → 留 reviewWanted +
   记 reviewFallback → 换人链继续。测试侧同时把 codebuddy 的 ask 换成桩，避免真起 CLI
   让用例按机器状态漂。

4. **可照抄的示例行号 vs 不许出现该字串**：`lib/fanout.mjs` 的引用契约原来举
   `lib/fanout.mjs:104` 当真例（8B 会照抄），改成 `lib/your-file.mjs:104`（只给形状）；
   同时把「路径:行号」这个可被原样抄进答案的字面词改成「文件路径 + 冒号 + 行号」。
   两条守卫测试（`falsify_anchor` 不许出现真实路径行号、`inline_files` 不许出现该字面词）
   与 `citation_mandatory`（要求点名形状）现在说的是同一件事，不再互相打脸。

## 连带修（都是真红，不是为了让测试变绿）

- `test/mcp_server.test.mjs` 重写：默认剖面（core）5 个工具、体积 < 6 KB；
  全量剖面（`--full`）工具数 === 动词数且都写清成本。原来只测全量，MCP 瘦身之后必然红。
- `lib/mcp-server.mjs`：`shortSummary` 补回「成本：」锚词；`atwo_call` 说明写清它是转发器
  与「成本按被调动词算」。
- `test/score_rubric.test.mjs`：白名单补 `ledger-ok`（`tools/score.mjs` 早就实现了它，
  尺子自己的测试却不认，于是 rubric 一升 v4 就红）。
- `test/contract_freeze.test.mjs`：补登 7 个我加的动词（proof/impact/map/scope/dod/lane/external）
  与 2 个**另一个会话加的**（jobs/job）。这张表的规矩就是「加动词必须留名」。
- `lib/fanout-run.mjs` 的 `penalty`：只有真削了才落出来 → 改成「账本插手过就落」，
  `dropped: []` 明确表示没削，note 写清为什么照派（原来这条只走 stderr，产物里一个字都没有）。
- `test/dispatch.test.mjs`：断言锚点写死到不存在的行号 —— 原来指 `lib/dispatch.mjs:60`，
  dispatch.mjs 一改行号就对上了，「核不动」变成「核得动」，用例悄悄失效。
- `test/all.mjs`：每条结果行改回「✓/✗ 文件名 用时」（原来只打用时，并行时看不出谁跑完了）。

## 验收（真跑）

- `node test/all.mjs` 219 个文件：见 `.atw/all-tests3.log`（并行 4 路，90s 单测上限，红的串行复跑）。
- `node atwo.mjs gate --no-tests`：9 绿 / 4 跳过。
- `node tools/mcp-size.mjs`：core 剖面 5 个工具 / 3,293 字节 ≈ 915 token（上限 6,000）。

## 还没做

- 污染 `regress.mjs`：`lib/regress.mjs`（另一个会话新加的）会把文件写到 cwd 根目录，
  跑测期间就在仓库根留下一个 `regress.mjs`。不是本批改动，留给它自己收。
- `fanout_hetero` 整跑 100 秒以上（含一次真实的 90s 静态墙），仍是测试套里最慢的一条。
