# 通道「有额度但用不出去」的三处机制（2026-11-29）

## 现象

YG 原话（m01703）：「大部分通道没见你用过，我积分一大堆呢」。

账本 `memory/cost.jsonl` 3757 次调用复算：

```
codebuddy    3074   81.7%   $12.125
injected      493   13.1%   $1.622
ollama        152    4.0%   $0.167
trae           15    0.4%   $0.048
patch           9    0.2%
deepseek        8    0.2%
workbuddy       6    0.2%
qoder           3    0.1%
codex           1    0.0%
doubao          0
```

八条通道里，三条（trae 100/天、qoder 每轮 +100、doubao）的免费额度基本没被用过。

## 根因（三条，全部是机制问题，不是「没人想用」）

### 1. 授权名单把通道挡在外面（`authority/grants.json`）

改前 `defaults.lanes = ["ollama","codebuddy","workbuddy","trae"]`。qoder 一被点名就撞墙：

```
? 停下：超出授权，要人放一句 —— 通道 qoder 不在授权名单里（ollama/codebuddy/workbuddy/trae）
```

### 2. `planLanes` 无探测时「填满第一条」（`lib/lanes.mjs`）

```js
if (!probes) { for (const u of usable) { take = Math.min(left, u.parallel) } }
```

而 codebuddy 的 `parallel` 是 6 —— 它一个人吃满所有路。`lib/fanout-run.mjs:284` 只在
`--auto-lanes` 时才探活，且只探 `['codebuddy','codex','ollama']` 三条，所以 qoder / trae /
workbuddy / doubao 永远进不了 `probes`。

### 3. `laneReady` 把 HTTP 通道按角色一刀切（`lib/lanes.mjs`）

```js
if (def.kind === 'http') return false;   // 改前
```

注释写的理由是「父审要核对文件:行，HTTP 通道读不到源码」—— 这条理由**只对父审成立**。
写手不需要 Read，它只输出文字。一刀切的结果是：**deepseek 这条全通道最快的通道
（`atwo spot --all` 实测 5/5 活、中位 453ms，而 codebuddy 是 8.5s）连写手都当不了。**

## 改法

### 授权（grants v4 → v5）

- 加 `qoder`（v4）、加 `deepseek`（v5）
- `laneNotes` 记下每条为什么放 / 为什么不放，包括 codex（本机 `app-server 初始化被拒 os error 5`）、
  doubao（`DB_EXE` 未指向可执行文件）

### `laneReady(spec, role = 'review')`

默认按最严的角色（'review'）判，要放开必须显式说 `'writer'`：

```js
if (def.kind === 'http') return role === 'writer';
```

调用点同步：`planLanes` 里 `laneReady(u.lane, role)`，`reviewCandidates` 里 `laneReady(l, 'review')`。

### 填充规则（`planLanes`）

无探测时先 `laneReady` 排掉明知必挂的，再只保留最高 quality 档，然后在同档内
**免费通道先吃满**，同免费/同付费时才比剩余容量；`explicit`（用户显式 `--lanes`）回退到
按剩余容量均摊，尊重点名。

实测分配（改动后）：

| 路数 | 改前 | 改后 |
|---|---|---|
| 3 | codebuddy×3 | codebuddy×1 + qoder×1 + deepseek×1 |
| 6 | codebuddy×6 | codebuddy×2 + qoder×3 + deepseek×1 |
| 10 | codebuddy×6 | codebuddy×5 + qoder×3 + deepseek×2 |

## 顺带修掉的一个真缺陷

`--review-lane` 写错名字（`no-such-lane`）时，换人链会把**这个错名字原样当标签写进产物** ——
读的人会以为真有一条叫 `no-such-lane` 的通道审过。修法：`runReviewChunk` 的候选循环里，
名字解析不出来的先跳过并记 `tries`（`'injected'` 作为合法特殊值除外）。

同时给 `runFanout` 加了 `opts.reviewAsks`（按通道局部替换 ask）：换人链的测试从此不必真起
codebuddy/qoder 进程 —— 之前那两条测试的结果会随机器状态漂移。

## 真跑验收

- `--parts 2 --lanes qoder --review-lane codebuddy` → **ACCEPT（2 过 / 0 重做 / 0 没票）**，
  子会话 43.4s + 审查 14.7s，**exit 0**，引文落到 `lib/cite-check.mjs:66/:67/:72-78`
- `--parts 3 --lanes codebuddy,qoder --review-lane trae` → trae 父审返回界面占位文案，
  换人链自动切到 codebuddy 完成判定（`reviewWanted:"trae"`，`reviewFallbacks[{from:trae,to:codebuddy}]`）
- `atwo spot --all`（2026-11-29）：

```
codebuddy  86抽 60活  70%   中位 8.5s
deepseek    5抽  5活 100%   中位 453ms   ← 最快，且此前被 laneReady 判死
qoder       1抽  1活 100%   中位 3.0s
codex       1抽  0活   0%   5.1s   app-server 初始化被拒（os error 5）
trae        1抽  0活   0%   196.0s 界面占位文案
workbuddy   1抽  0活   0%   82.7s  只回过程状态（收到）
doubao      1抽  0活   0%   30.2s  只回过程状态（收到）
ollama      1抽  0活   0%   6ms    connect ECONNREFUSED 127.0.0.1:11434
```

## 回归

`lanes 17/0 · lanes_plan 15/0 · lane_role_error 4/0 · lane_model 13/0 · fanout_split_lanes 9/0 ·
fanout_hetero 10/0 · review_fallback 11/0 · fanout_review_tier 8/0 · fanout_vote_retry 3/0 ·
fanout_plan_guard 11/0 · cite_check 21/0 · verdict_program 18/0`

## 还没做

- **trae 抓不到回答**：额度 100/天签到正常，但派活 196s 后返回空占位文案。
  抓取逻辑在 `agents/trae.mjs` 的自定义 DOM walk（:194-211），未查。
- **workbuddy / doubao「只回了过程状态（收到）」**：输入通道问题（消息发出去但模型没真作答），未查。
- **ollama 服务未启动**：11434 端口没听。
- deepseek **只当写手**：原文可以用 `--inline-files` 递过去，但当父审它读不到仓库源码，
  给不出「文件:行」引文，仍会被机械闸门降级 —— 所以 `laneReady(deepseek,'review')` 保持 false 是对的。
