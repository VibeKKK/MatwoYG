# 通道自测：配置好才能使用（2026-12-05）

用户原话（m07912）：**「把这些东西写成软件的自测，配置好才能使用」**。

## 现象（为什么要做这道闸）

这一天里同一个坑踩了三次，每次都是「派出去才发现不对」，代价是几分钟到几分钟半的墙钟，而失败在派活之前就能看出来：

| 事故 | 表现 | 真因 |
|---|---|---|
| 豆包写不出文件 | 回「完成」但 `.mailbox/probe*.txt` 不存在 | 停在「对话」模式，工具被禁用（不是权限、不是登录） |
| trae 被判 0 字符 | lane-warmup 记 `failed` | 我读了 `out.text`，而 trae 的正文在 `out.addedText` |
| fanout 白等 300s | 父审超时 ×2 轮 | 挑了一条当时不可用的通道，且此前没有任何「它现在能用吗」的判据 |

共同点：**判据缺失**。旧流程里「通道能用」只存在于账本的历史里（上次跑通了），不反映当下。

## 做法

新文件 `lib/lane-selftest.mjs`（只读探活、不改配置、缓存 120 秒）：

- `selftestLane(lane, opts)` → `{lane, ok, checks:[{name, ok, detail}], fix}`
- `selftestAll(lanes, opts)` / `formatSelftest(r)` / `gateLanes(lanes, opts)`
- `gateLanes` → `{ready, dropped:[{lane, why, fix}], bypassed}`

判据按通道类型分两套：

**GUI 通道**（trae / workbuddy / doubao / qwen）—— 硬判据三条：CDP 端口在听、页面必须是那一份（`solo-lite` / `app.asar` / `doubao-chat` / `renderer/index.html`）、豆包必须处于「工作」模式（`body.innerText` 含「新工作任务」）。输入框找不到只降级成提示 —— 界面改版不该让整条通道判死，那是误伤。

**CLI / HTTP 通道** —— codebuddy 判适配层真正 spawn 的三件实物：`CODEBUDDY_NODE` 默认 `C:\\Users\\kkk\\.dsh\\dsh-runtimes\\dsh-primary-runtime\\dependencies\\node\\bin\\node.exe`、`CODEBUDDY_CLI` 默认 `C:\\Users\\kkk\\Tools\\codebuddy-cli\\package\\bin\\codebuddy`、`~/.codebuddy/app` 凭据；codex 用 `probeCodex()` 且必须 `CODEX_LANE=1`；qoder / ollama / deepseek 用各自探测器。

每条不通过都带 `fix`（人话修法），因为「不可用」三个字帮不了任何人。

## 一个把可用判成不可用的 bug（本轮抓到的）

适配层的探测器有**两套返回形状**：`{ok}` 与 `{available}`。第一版统一读 `p.ok`，结果 `probeDeepSeek()` 返回 `{available:true}` 被判成没配好 —— deepseek 明明刚跑完 fanout。

修法：`export function probeOk(p)`（先 `ok` 后 `available`，两个都在以 `ok` 为准）与 `probeWhy(p)`。测试里钉了一条：「两个都在时以 ok 为准」。

## 接线

- `atwo selftest [--lane X] [--only X] [--refresh] [--json]` —— 全过 `EXIT.ok`，有没配好的 `EXIT.precondition`（=3）。
- `lib/fanout-cli.mjs`：在 `res = await runFanout({` 之前过 `gateLanes`（源码守卫测试钉死「闸门必须在派活之前」）。显式编队全灭 → 打印每条 why / fix 后 `die(..., EXIT.precondition)`；部分可用 → 只派通过的那几条并说明；父审没过 → 交给换人链挑，留痕在 `reviewFallbacks`。
- 旁路：`--allow-unverified`。留旁路的理由不是「怕麻烦」，而是界面改版时自测可能误报 —— 那时得有一条能派出去的路。
- `lib/cli-spec.mjs` 加 `selftest` 条目（`atwo spec` 与 `test/atwo_cli_spec.test.mjs` 都要看得见它）。

## 验收（真跑）

```
$ node atwo.mjs selftest
✓ codebuddy / workbuddy / doubao / qwen / qoder / deepseek
✗ trae（CDP 9222 连不上：客户端没开调试端口）
✗ codex（CODEX_LANE=1 未开启）
✗ ollama（127.0.0.1:11434 没起）
✗ 3 条通道没配好：trae / codex / ollama    → exit 3
```

闸门真拦：

```
$ node atwo.mjs fanout "…" --lanes ollama --force-should
  未配置好 ollama：HTTP 127.0.0.1:11434：ollama 服务没跑…
            → 按需启动 ollama（ask.ps1 内置拉起，或 ollama serve）
fanout：编队里没有一条通道通过自测，不能派。     → exit 3
```

闸门不拦好通道：

```
$ node atwo.mjs fanout "…" --lanes qoder --review-lane deepseek --parts 1
child-1 PASS 32.1s … 汇总 ACCEPT · 档位 verifiable     → exit 0
```

测试：`test/lane_selftest.test.mjs` 6/6（形状归一 / unknown 通道给 fix / gateLanes 摘掉与直通 / formatSelftest / 闸门在 runFanout 之前 / 豆包判据看工作模式）。

## 还没做

- `atwo doctor` 还没把自测摘要并进去（现在要单独跑 `atwo selftest`）。
- trae 没启动时报的是「CDP 9222 连不上（客户端没开调试模式或没启动）」—— 措辞还分不清「没开」与「配错」，用户看不出该点哪个图标。
- 只测「能连上、界面在」，不测「发一句话能拿回答案」。后者要真花钱/真占 GUI，属于 warmup（`tools/lane-warmup.mjs`）的范围，两者互补。
- 豆包的执行目标（本地电脑 vs 云电脑）仍未校验。
