# 2026-12-03 · 可编程入口、零通道入口、账本报表（m05118 三件事）

用户批准的三件（原话「可以，按照你的来」）：
1. 一个能被 import 的库；
2. 一条不需要装客户端的入口；
3. 把账本做成对外可见的报表。

三件都落完并真跑验过。这份文档记「为什么这么做」和「它现在还不成立的地方」。

## 一、可编程入口：`lib/public-api.mjs`

**问题**：在这之前想用判定能力，只有两条路 —— 敲 CLI，或者去读 `lib/*.mjs` 猜哪个函数是入口。框架用户（CrewAI / LangGraph / 自己的脚本）要的是 `import`，不是命令行。

**接口面**（`API_VERSION = 'atwo-api/1'`）：

| 函数 | 回答什么 | 不回答什么 |
|---|---|---|
| `auditText({text,cwd,files})` | 这段输出里的「文件:行」是不是真的 | 这段话讲得对不对 |
| `readCitations(text)` | 文本里有哪些「文件:行」 | — |
| `inspectVerdict(dir)` | 已落盘的判定产物写了什么 | 不重判、不改票 |
| `verdictOfConfidence(z,opts)` | 这组读数够不够下结论（high/mid/low） | 结论本身对不对 |
| `formatAudit(a)` | 把审计结果排成人能读的几行 | — |

三条纪律写进文件头：不调 LLM、不发网络请求、判不了就说判不了。

**两个刻意的命名决定**：
- `GRADE` 只有 `pass/unsure/fail`，**没有 `ok`** —— `ok` 会被读成「通过了」。
- `verdictOfConfidence` 的档位叫 `high/mid/low`，不叫 pass/fail —— 它判的是「够不够下结论」，不是事实对错。第一版写成 pass/unknown/fail，读起来像在断言内容正确性，改掉了。

**一个必须记住的适配 bug**：`verdictVotes()` 吃的是 EngineResult 的 `verdictCounts`，而 `VERDICT.json` 里的字段叫 `counts`。不映射就是永远 0 票。`inspectVerdict` 里做了这层转换。

**引用路径按「仓库相对」解释**：正则不吃冒号，`C:\repo\lib\a.mjs:7` 只会剩 `/repo/lib/a.mjs`，所以开头的 `/` 要剥掉 —— 否则一条 Windows 风格引用会被误判成「文件不存在」。这是 test 第 2 组抓出来的真 bug（第一版没剥 `/`）。

## 二、零通道入口：`atwo audit`

```bash
atwo audit "我改了 lib/lanes.mjs:32，那处判据会误杀"
atwo audit --file answer.md --dir /path/to/repo
cat answer.md | atwo audit
```

退出码三值：`0` 全落地 / `4` 有编造 / `3` 判不了（没引用、或只给文件名）。

**为什么选它当零通道入口**：整套东西最贵的一半（派活）必须要有通道；但判真伪那一半不需要。让陌生人第一条命令就能出结论，比让他先配四条通道现实得多。doctor 里现在把两件事分开列：「判定能力（不需要任何 AI 客户端）」与「派活」。

**它不能做的事**（写在输出末尾，不靠文档提醒）：只核「文件在不在、行号超没超」，不判内容对不对。

## 三、账本报表：`atwo cost --report`

```bash
atwo cost --report --days 30
node tools/ledger-report.mjs --json     # 同一份聚合，给程序读
```

报表第一段永远是「这份账可信到什么程度」，因为**只有好数字的报表比没有报表更危险**。30 天窗口的实测：

- 9560 条记录，未采集 usd/token 的 309 条（3%）→ 成本列可参考；
- **43% 的记录耗时是 0（起止同一毫秒）** → 平均耗时那一列被这些零耗时拉低，看单条最慢才可靠；
- source 为 unknown 的 294 条。

修掉的一个 bug：`byDay` 少了 `avgMs`，打印成「均 undefinedms」。test 第 3 组专门盯这一条（断言报表正文里不出现 `undefined`）。

## 验收（都是真跑，不是推演）

- `node test/public_api.test.mjs` → 6 组通过
- `node test/ledger_report.test.mjs` → 5 组通过
- `node test/atwo_cli_spec.test.mjs` → 39 通过 / 0 失败
- `node atwo.mjs gate --no-tests` → 全绿（syntax 223 文件 / exports / 契约 v3 / vm-smoke 16 组 / impact 132 文件断 0 处 / uncommitted 39 项）
- 陌生人模拟（临时目录 + 三行 fixture 仓库）：命令行 / 管道 / `--json` / `import` 四种用法都对，`fail` 与 `pass` 分得开

## 还没成立的地方（别当成已经解决）

1. **npm 没发**。`package.json` 加了 `"./api": "./lib/public-api.mjs"`、`files` 补了 `vm/ tools/ score/ atwo.mjs`（原来漏了 `vm/`，发出去 `public-api` 会 import 不到 `../vm/judge.mjs`），但一次 `npm publish` 都没跑过 —— 所以「包能被 `import 'orchestra/api'`」目前只是配置正确，不是实测。
2. **零外部使用者**。API 到现在唯一的调用方是我们自己的 CLI 和测试。陌生人用它判自己的活，次数仍是 0。
3. **`audit` 只判机械事实**。它能让「编造行号」这件事当场暴露，但一段引用全真、结论全错的回答，它给的是 `pass`。要判内容得走 fanout/父审，那就需要通道。
4. **报表的零耗时问题没修**。43% 的记录起止同一毫秒，说明有些记账点在耗时被算出来之前就落盘了。报表只是把它报出来，没去查根因。
