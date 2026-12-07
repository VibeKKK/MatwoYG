# 机器清单 + 错误码枚举：把「下一步该干什么」变成机器可判

日期：2026-12-07 · 起因：用户指出「MG 的核心不是给人用的，是给 AI 用的」

## 现象

同一批失败里，退出码一样的三件事被混成同一个答案：

- `atwo fanout … --parts 9` → 超出授权，只能等一个人放一句 → 退出码 5
- 父审回了空文本 → 同一条通道再问一次常常就好 → 退出码 5
- app-server 初始化被拒 → 这一条通道今天别用了，换人 → 退出码 5

人读中文分得清，AI 读完还得再猜一次。等于把解析工作推回给模型 —— 而它手里只有 9 把工具、6 个退出码。

## 根因（两条）

1. 没有一份给机器读的清单：每个动词的摘要、参数、是否写盘、是否阻塞、幂等与否，全散在 help 散文里；44 个 bench 动词连包装都没暴露。
2. 失败只有退出码：`EXIT = { ok:0, usage:2, precondition:3, accept:4, channel:5, budget:6 }`，粒度不够决定「重试 / 换人 / 问人 / 停」。

## 改法

- 新增 `lib/error-codes.mjs`（契约 `atwo-error/1`）：`codeOf(exitCode, text)` → `{ code, action, retryable, askHuman, why }`。规则按「越具体越靠前」排：`usage → grant-denied → budget-exceeded → lane-empty → lane-down → no-task`，认不出来按退出码兜底。
  - 只有 `retry` 与 `switch-lane` 算可重试；`accept-failed`（结论没过）与 `grant-denied`（要人放行）永远不可自动重试。
  - **不改任何既有文案**：`lib/writeback.mjs:385`、`lib/bg.mjs:399` 是按中文文案分流的，改文案会连带改掉它们。
- 新增 `lib/manifest.mjs`（契约 `atwo-manifest/1`）+ 动词 `atwo manifest`：直接从 `lib/cli-spec.mjs` 的 `VERBS` 生成，不复制文案；`blocking` / `idempotent` 是人工判断，拿不准写 `null`。
- `atwo.mjs` 的 JSON 出口在序列化前塞四个字段：`code / action / retryable / askHuman`（成功也带，`code:"ok"`）。

## 验收（都是真跑）

```
atwo manifest                 → 动词 72 个 · 会写盘 38 · 会阻塞 20 · 幂等未知 34
atwo manifest --json          → contract=atwo-manifest/1, version=0.3.2, verbs=72
atwo fanout … --parts 9 --json → exit 3, code=grant-denied, action=ask-human, retryable=false
atwo 不认识的动词 --json       → exit 2, code=usage, action=fix-args
```

测试：`test/error_codes.test.mjs` 18 通过、`test/manifest.test.mjs` 16 通过；`atwo_cli_spec` 39、`contract_freeze` 16 全过；`gate --no-tests` 绿。

## 踩到的坑

码表第一版把 `grant` / `budget` 当裸关键字匹配 —— 而「不认识的动词」会把整张动词表打出来，里面就含 `grant` 与 `budget`，于是用法错被误判成「超出授权／预算」。修法两条：用法错排到规则最前，且关键字必须是短语（`grant denied`、`预算闸门`）而不是裸词。这条写进测试 5a。

## 还没做

- manifest 里没有每个参数的 JSON Schema（只有 `flags` 的值形态说明），做到能给 AI 自动拼命令还差一步。
- 44 个 bench 动词仍只经 `atwo dev` 转发，`manifest` 里虽然列全了 72 个，但工具层只暴露 9 把 —— 这是下一件（第 3、4 件：无 GUI 降级路径、`.atw` 目录锁）。
- 错误码只在 `--json` 信封里有；人读模式仍只有中文句子（故意的：人不需要码）。
