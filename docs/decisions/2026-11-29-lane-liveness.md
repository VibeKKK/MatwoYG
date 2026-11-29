# 通道「像活着其实没干活」的三处修（2026-11-29）

## 现象

`atwo spot --all` 连续几天给出同一张表：三个通道 0% 活率，而它们其实**都能连上**。
「连不上」和「连上了但拿不到答案」是两种完全不同的故障，以前被合成一个词叫「坏了」，
于是修的时候一直往网络/凭据方向查，查不到东西。

| 通道 | spot 旧读数 | 真实情况 |
|---|---|---|
| trae | 1 抽 0 活 · 196.0s | 通道返回的是界面占位文案（），不是答案 |
| workbuddy | 2 抽 0 活 · 82.7s | 通道只回了过程状态（收到） |
| doubao | 1 抽 0 活 · 30.2s | 通道只回了过程状态（收到） |

三条各自独立，没有共同根因 —— 这是同一张表里的三个不同 bug。

## 修一：trae 的 target 标题匹配（196s → 14.6s）

Trae 3.x 把 Agent 面板页面的标题从 `Agent` 改成了 `我的助理`。`/json/list` 现在只有两条：

```
floatingButton.html   file:///.../iCubeFloatingChat/electron-main/media/floatingButton.html
我的助理               vscode-file://vscode-app/.../solo-lite.html
```

`waitForTarget(port, 'Agent', 90000)` 白等 90 秒抛错，上层自愈再来一轮 → 凑出 196 秒，
最后交回空占位。DOM 本身没问题（`attachUrl(9223,'solo-lite')` 一次就通，body 1559 字）。

改法（`agents/trae.mjs`）：
- 新增 `AGENT_URL_PART = 'solo-lite'` 与 `AGENT_TITLE_PARTS = ['Agent','我的助理','TRAE','Trae']`；
- `waitForTarget` 先按标题，再按 URL 片段兜底；报错信息带上每个 target 的 title 与 url 尾部；
- 新增 `attachAgent(port)`：`attach(port,'Agent')` 失败就 `attachUrl(port, AGENT_URL_PART)`；
- 6 处 `attach(opts.port ?? PORT, 'Agent')` 统一换成 `attachAgent(...)`。

实测：**196s → 14.6s**（同一句问话）。

## 修二：trae 把界面状态当答案交出去

target 修好后，14.6 秒就「收工」，`ok:true`，内容是 `正在推进中` 五个字。

两个缺口：
1. `looksChrome` 词表里没有「正在推进 / 推进中 / 正在处理 / 处理中」；
2. **收工有两条路径，只有一条查了 `looksChrome`** —— 结构信号分支（idle && active）查了，
   「文本稳定到 settleMs」那条没查。而「正在推进中」正是稳定 800ms 后走后者出去的。

改法：
- 词表补齐，并先把省略号等装饰抹掉再判（`正在推进中…` / `正在处理。` 是同一类）；
- 加兜底 `t.length <= 10 && /^正在/.test(t)` 且不含中文逗号/冒号 —— 只收「很短、以正在开头、无标点」；
  真答案常带标点（`正在处理，风险有三点`），那种不能判成界面词；
- 稳定分支补 `looksChrome` 检查（两条路径用同一把尺）；
- 终检循环从 `looksEcho(added)` 扩成 `looksEcho(added) || looksChrome(added)`。

### 修二之后 trae 的真实状态（诚实记录）

改完之后连跑三轮，得到一个更可信、但也更难看的结果：

```
第 1 轮（问仓库）      26.6s  ok:true  「上次只在 Documents 下找过，这次我把范围放大再找一遍，找到就给你一句话结论。」(43 字)
第 2 轮（问仓库）      25.3s  ok:true  「上一轮查找还没回结果，我先确认一下进度，然后给你一句话结论。」(30 字)
第 3 轮（问 HTTP 404） 191.2s 超时（150s）· 日志只有一行：「已有 11 条回合（阈值 10）→ 开新会话续写」
```

两件事分开看：

1. **占位文案不再被当答案** —— 前两轮的返回是「过程叙述」而不是「正在推进中」。
   这是进步（它真的在说自己在干什么），但仍是**没给答案**，因为问的是仓库问题而 trae 是
   GUI 通道 `canRead: false`，它读不到本仓库。所以那两轮测的是「读不到代码时会不会撒谎」。
2. **第三轮暴露了更根本的状态问题**：Trae 客户端已经攒到 11 条回合（虚拟化阈值 10），
   自动开新会话之后**什么都没生成**，一路等到超时。以前这种状态会返回 196s 的「空占位 + ok:true」，
   现在至少是明确的超时错误 —— **假成功变成真失败**，这本身是这次修改想要的。
   但通道本身仍然不可用，得人工在 Trae 里开一个新对话（或重启客户端）。

所以：target 匹配与占位拦截**已修好并实测**（196s → 14.6s，占位不再外泄）；
「过程叙述宽限能不能换来真答案」**没能验证**，因为通道现在答不出东西。

## 修三：workbuddy / doubao 被判据误杀（「对听话的模型罚款」第 2 例）

spot 的问句是 `lib/spotcheck.mjs:17` 的 `SPOT_PROMPT = '只回两个字：收到'`。
两个通道**照办了**，回了「收到」两个字。而 `looksStatusOnly` 的判据是：

```js
const rest = lines.filter(l => !STATUS_LINE_RE.test(l) && !/^\d+(\.\d+)?$/.test(l));
return rest.join('').length < 12;      // 「收到」= 2 字 < 12 → 判「只回了过程状态」
```

于是它们永远 0% 活率，而它们其实答得好好的。这和 `assay` 的引用判据（写「第 67 行」被判没有锚）
是同一类错误：**判据把「奖励正确行为」误读成「识别故障」**。

改法（`lib/lanes.mjs`）：判据锚在「有没有界面状态行」上，而不是「长度够不够」。

```js
const isStatusLine = (l) => STATUS_LINE_RE.test(l);
const isNumLine = (l) => /^\d+(\.\d+)?$/.test(l);
if (!lines.some(isStatusLine)) return false;          // 一条状态行都没有 → 只是短回答
const rest = lines.filter(l => !isStatusLine(l) && !isNumLine(l));
return rest.join('').length < 12;
```

纯数字行不能单独当证据：问「1+1」答「2」是正确答案，判成过程状态就是第三次罚款。

实测（`atwo spot --agent workbuddy,doubao`）：**workbuddy ✓ 12.0s / doubao ✓ 9.3s**。
耗时也降了（workbuddy 50.5s → 12.0s，doubao 30.2s → 9.3s）—— 因为不再白等 15 秒重试。

## 修四：签到退出码分档（0 / 5 / 6）

计划任务 `AtwoSignin` 每天 `LastTaskResult = 5`。不是任务坏了 —— `signin/index.mjs` 原来只有两档：
`exit = bad.length === 0 ? 0 : 5`。而「用户没登录 WorkBuddy」这种**已知签不了**每天都算 bad。

一个每天都红的任务计划 = 没人看的任务计划。真新坏的那天，它和「早就知道坏」长得一模一样。

改法：
- 新增 `memory/signin-known.json`（`signin/index.mjs` 的 `readKnown` / `acceptKnown` / `fpOf`），
  指纹 = `provider|state`（状态变了就算新坏 —— `NO_AUTH` 变 `FAIL` 是换了故障形态，得重看）；
- 三档：`0` 全绿 / `5` 有新问题 / `6` 只有已知问题；
- 接管必须显式：`atwo signin --accept-known`。**不自动学习** —— 自动学等于「第一次坏就闭嘴」，
  恰好丢掉最该看见的那一次。

实测 `atwo signin --status`：`EXIT=5`，输出末尾多一行 `新坏 3 个（要人看，退出码 5）`。
当前三个坏都是真问题（WorkBuddy 登录态过期 / CodeBuddy 凭据 11-23 到期 / 豆包不在通道表），
所以**没有**接管，让它继续报 5。

## 回归

```
lanes 17/0 · lanes_plan 15/0 · lane_role_error 4/0 · looks_status_only 7/0 ·
signin_tier 7/0 · signin 20/20 · assay_anchor_forms 5/0
atwo gate --no-tests ✓ 11 绿 / 3 跳过 · 19141ms（closure 154 / syntax 206 / uncommitted 38）
```

## 还没做

1. **trae 现在答不出东西**（回合数 11 > 阈值 10，自动开新会话后无输出，191s 超时）。
   过程叙述宽限（`ORCH_TRAE_GRACE_MS` 默认 14000）只有判据与语法验证，**没有真答案验证**。
   下一步：人工在 Trae 里开一个新对话，再跑 `node _dbg9.mjs`（通用问句）看宽限是否换来真答案。
2. **`atwo spot` 位置参数会被忽略**：必须写 `--agent trae`，写 `atwo spot trae` 等于没给参数。这条没记进 `--help`。
3. trae 会话回合数超过 10 时自动开新会话续写，但新会话能否拿到答案没单独验证过。
