# 首次公开 CI 三红：不是逻辑错，是「本机有、CI 没有」

日期：2026-12-08
触发：MatwoYG 第一次 push（main + v1.0.0），Actions run [47990644077](https://github.com/VibeKKK/MatwoYG/actions/runs/47990644077)
结论：结构闸门全绿（Node 20 / 22 / 24 都过），行为测试三个版本同红 —— 6 个文件，两类原因。

## 现象

```
test (20) / test (22) / test (24)  →  Behavior tests: failure
通过 290 / 296 · 没验 34（缺语料）· 用时 30.6s
```

红名单：`fanout_hetero` · `fanout_review_lane` · `regress_auto` · `regress_live` · `regress_mine` · `regress_todo`

## 根因一：spawn 不存在的 exe 会杀掉整个进程（真 bug，已修）

CI 日志原文：

```
Emitted 'error' event on ChildProcess instance at:
errno: -2, code: 'ENOENT', syscall: 'spawn D:\\code app\\ai code\\Trae CN\\Trae CN.exe',
spawnargs: [ '--remote-debugging-port=9222' ]
```

spawn 一个不存在的 exe **不会同步抛错**，而是异步 emit `'error'`；没有监听器时 Node 直接退进程。
本机十年没露，是因为 Trae 真装着。受影响的四个 GUI 入口：`agents/trae.mjs`（ensureTrae / restartTrae）、
`agents/doubao.mjs`、`agents/qwen.mjs`、`agents/workbuddy.mjs`；另有 `spawn('taskkill', ...)` 在非 Windows 上同样会 ENOENT。

改法：每个 spawn 挂 `on('error')` 收进变量，循环里检查后抛可读错误；taskkill 的挂 `() => null`。
`ensureTrae` 现在报的是「Trae 拉不起来：ENOENT（exe=... 打不开，本机可能没装 Trae 或路径不对）」。

守卫：新增 `test/trae_spawn_error.test.mjs`（3 条：exe 缺失时 rejects /ensureTrae 有 error 监听 / 其余三个 GUI 通道也不许裸奔）。

## 根因二：浅克隆看不到历史（CI 配置，已修）

`regress_live` 报 `fatal: ambiguous argument 'f6ece169': unknown revision`，
`regress_mine` 报 `git show 失败`，`regress_todo` 报「扫到了历史 commit 0」，
`regress_auto` 预测全落 `skip`、`验成 1 条 = 0`。
这些测试要 checkout 真 commit 才能复算（它们验的是「历史结论能不能重放」），
而 `actions/checkout@v4` 默认 `fetch-depth: 1`。

改法：`.github/workflows/ci.yml` 的 Checkout 加 `fetch-depth: 0`。

## 验收（本地）

- `node test/trae_spawn_error.test.mjs` → 3 通过 0 失败
- `TRAE_EXE="C:/nope/Trae CN.exe" TRAE_CDP_PORT=9998 node test/fanout_hetero.test.mjs` → 10/0（不再崩进程）
- 同条件下 `fanout_review_lane` → 5/0
- `node atwo.mjs gate --no-tests` → 绿（4 步没验：tests / accept / e2e / rebellion）

## 还没做

- CI 没真绿过第二轮（这次修完要再推一次看结果）。
- `没验 34（缺语料）`：19 个测试要 `_external/` 第三方源码语料，CI 上永远缺；这是已知边界，没做成 skip 语义的话它会一直算「没验」而不是「过」。
- `regress_*` 依赖本机 `memory/` 与 git 历史的程度还没量过：这次只证明了「全历史就绿」，没证明「在别人机器上也绿」。

## 附：并发改动的归属

`agents/doubao.mjs` / `qwen.mjs` / `workbuddy.mjs` 里，2026-12-07 还有另一条会话做的
`ELECTRON_RUN_AS_NODE` 剥离（`cleanEnv`），与本次 spawn 修复落在同一处代码，一并提交；
那几行不是我写的，我只对 `on('error')` 那几行负责。
