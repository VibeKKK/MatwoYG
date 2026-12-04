# 默认编队：N 路活摊到多条通道（2026-12-04）

用户原话：「你用的通道太少了，给我使劲使用就行，太过于拘束了那我给你这么多通道不就没什么用处」。

## 现象

八条通道接好、探活全绿，但台账里九成的活压在一条上：

| 通道 | 占比（memory/cost.jsonl 9954 条） | 角色 | kind | 地板 |
|---|---|---|---|---|
| codebuddy | **73.9%**（$31.1） | writer+review | cli | 7893ms |
| injected（父会话自审） | 16.6% | — | — | — |
| trae | 3.1% | review | gui | 14600ms |
| qoder | **2.1%**（$0.85） | writer+review | cli | 3000ms |
| ollama | 1.9% | writer+review | http | 200ms（本机） |
| deepseek | **1.4%**（$0.08） | writer+review | http | **361ms** |
| patch | 0.9%（$9.1，账目分类） | — | — | — |
| workbuddy | 0.1% | review | gui | 12000ms |
| codex | 1 次 | writer+review | cli | 6000ms |
| doubao | **0 次** | review | gui | 9300ms |

便宜的三条（qoder + deepseek + ollama）合计 **5.4%**。

## 根因

1. WRITER_ORDER 按 quality 排序，codebuddy 永远第一 —— 便宜够用的活也跟着落到 7.9 秒的地板上（这一条 2026-12-04 上午已被 pickWriterLane 修掉一半）。
2. **但只修了「派谁」，没修「派几条」**：默认仍是「一条通道 N 路」。N 路同源 = 同一台机器上同一类缺陷，异源性为零。
3. laneReady(ollama) 恒 false（sync 层不赌 HTTP 探活），所以自动编队永远不敢算上本机 8B —— 除非调用方显式告诉它「我刚才探过，它在」。

## 改法

### lib/lanes.mjs 新增 planFormation(parts, opts)

返回 { lanes, reviewLane, why }，lanes 直接喂 atwo fanout --lanes。

- **审计/答问类（policy=cheap）**：按路数逐条加入，异源优先 —— deepseek → （opts.ollamaAlive 且还有路要填）ollama → qoder → codebuddy。只加「路数还多于写手数」的那几条，**不给 1 路配 3 条通道**（多派的那条只会空转）。
- **改代码类（policy=write）**：仍然单通道，why 写明「多路改同一个文件会互相撞车」。
- **ollama 的放行**：ready() 里对 ollama 特判 opts.ollamaAlive === true，其余通道照旧走 laneReady（codex 还受 CODEX_LANE 门控）。
- **父审 reviewOf(writers)**：不按地板排，按实测重做率（越低越严）——qoder 22.2% → codebuddy 52.9% → deepseek 69%，兜底 trae，最后 writers[0]；且必须异源。
- GUI 三通道 roles 只有 review，add() 会自己拒掉 —— 不在写手位制造「多派了几路」的错觉。

### lib/fanout-cli.mjs

- ollamaUp()：300ms fetch http://127.0.0.1:11434/api/version，进程内缓存 60s。**死通道占一路不是「多用通道」，是把那路的活白扔**。
- auto 块从 const n = ... **之前**挪到**之后**（编排要知道路数才知道摊几条），改为调用 planFormation(n, { policy, ollamaAlive, allowGui: false })。
- 打印改成「自动编队  deepseek + ollama（…）；父审 qoder」与「编队      deepseek / ollama（自动编队：cheap）」—— 以前只印写手那一条，看不出用了几条。
- --no-auto 保留老规矩（回到「一条通道 N 路」）。

## 验收（真跑，2026-12-04 18:58）

    node atwo.mjs fanout "审 .atw/bench/r1/lib/a.mjs、b.mjs、c.mjs：各说一句它负责什么，并逐条给出问题的 文件:行 与一句话理由" --allow-paths --parts 3 --no-fix

- 自动编队：**deepseek + ollama + qoder**，父审 **codebuddy**（三条写手全是异源）。
- 成本账四条记录实证：fanout-child lane=deepseek deepseek-flash / lane=ollama qwen3:8b / lane=qoder / fanout-review lane=codebuddy。
- child-2（qoder）2.6s PASS、child-1（deepseek，24.4s 含内联读）PASS、child-3（ollama 18.0s）**REVISE** —— 8B 只复述了函数定义没按格式给行号，被父审当场点破并引原文对照。这就是「免费通道进编队 + 父审兜底」的设计预期：可以用，但结论要过闸。
- 汇总 REVISE（2 过 / 1 重做）· 子会话 24.5s + 审查 25.4s · 档位 verifiable · 产物 .atw/fanout/20261204-185824/FANOUT.md。
- 对照：同题默认（不加 --parts，S 档 2 路）→ deepseek + ollama，父审 qoder。

测试：test/fanout_formation.test.mjs **10/10**（1 路不铺开 / 2 路含 ollama / 探活失败换 qoder / 3 路三通道 / 6 路才用 codebuddy / write 不拆路 / 编队结果能喂 planLanes 且每条都分到活 / fanout-cli 接线源码守卫 / --no-auto 抠参数 / cli-spec 认 flag）。
回归全绿：lanes 17 / lane_guard 29 / fanout_auto_lane 11 / fanout_fast_lane 7 / fanout_inline_cap 21 / atwo_cli_spec 39 / fanout 21。
闸门 gate --no-tests **11 绿 / 3 跳过**（39810ms）。

## 还没做

- **GUI 三通道仍不进写手位**（roles 只有 review）：要真用起来得让它们当父审或内联后当写手，后者要解决「读不到仓库」。
- **编队不看历史成功率**：现在只按「路数够不够」加通道，没看「这条通道最近重做率多少」。ollama 87.5% 重做率仍会占用一路（靠父审兜），下一版可以按票账动态降权。
- **codex 仍被 CODEX_LANE=1 与本机 app-server 初始化失败挡住**（os error 5），编队里从没出现过。
- 长尾切分（--split）与编队的交互没测：切分后 n 变大，理论上会吃到更多通道。
