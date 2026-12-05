# 七个通道的签到：谁能签、谁签不了、缺什么（2026-12-05 实测）

一句话：**闸门修好了（每天最多问 3 次），但「都签上」还没做到 —— 7 个通道里只有 1 个真在签，
3 个缺前置条件，1 个活动本身没开，2 个本来就没有签到这回事。**

| 通道 | 状态 | 真因（今天验到的） |
|---|---|---|
| TRAE 国内版 | ✓ 已签 | 每日活动额度 100（不是总余额）。12-02 起 `ok-claims` 恒 0，是因为**每次都已经是 ALREADY** —— 客户端自己在签，不是我们签上了 |
| WorkBuddy | ✗ 签不了 | 见下节 |
| CodeBuddy（buddy） | ✗ 签不了 | 凭据 **2026-11-23 15:34 过期**；日签端点未证实（已知只有 /v2/chat/completions）。要人去客户端重登一次 |
| 豆包 | ✗ 签不了 | 不在通道表里（`atwo lanes` 无 doubao 凭据），没有可签的身份 |
| Qoder CN | · 活动没开 | 活动列表共 2 条，没有可领的每日 Credits（11-29~12-01 曾 503 RISK_DEPENDENCY_UNAVAILABLE） |
| DeepSeek / ollama | · 不适用 | 按 token 计费 / 本地推理，没有签到活动 |

## WorkBuddy：卡在「token 只在主进程」

今天把客户端带 CDP 起来了（`WORKBUDDY_REMOTE_DEBUGGING_PORT=9224`，5.12.3 / Chrome 138），
拿到四条硬证据：

1. **客户端自己能带 token**：`/d/WorkBuddyData/.workbuddy/logs/2026-12-05/*.log` 里有一行
   `[TuringSdk] check-in outgoing path=/v2/billing/meter/checkin-activity-status hasToken=true tokenLength=1270 hasError=false`
   —— 主进程给请求挂了一个 1270 字符的 token。
2. **渲染进程里裸 fetch 拿不到它**：在 renderer 里 `fetch('/v2/billing/meter/checkin-activity-status', {credentials:'include'})`
   → **401**（www.workbuddy.cn 与 www.codebuddy.cn 都是 401，`/v2/user/info` 404）。
   原因：页面 origin 是 `file://`，cookie 带不过去；token 是主进程加的 header，不是 cookie。
3. **凭据文件解不出来**：`workbuddy-desktop.info` 的 accessToken 是 `{$wbEncrypted:1, envelope}`（AES-256-GCM），
   密钥只在主进程内存，不落盘、不进 DPAPI。
4. **10 天没领**：`localStorage['pcfc.lastClaimBjDay'] = "20782"`（= 2026-11-25），
   且最近日志里**没有任何一次 `/v2/billing/meter/daily-checkin` POST** —— 说明「每日可领 100」那张卡
   （主页轮播里的「Buddy加油站」）这些天根本没人点。

### 结论
签到接口是真的存在（`/v2/billing/meter/daily-checkin`，asar 里有），但**只有客户端主进程能发**。
所以可行路线只剩两条：
- **点 UI**：主页轮播「Buddy加油站 → 立即领取」（实测卡片会轮换，抓到过一次 221,859 的按钮，
  下一次扫描就消失了；要做得稳，得像 trae/workbuddy 通道那样做元素轮询 + 真鼠标点击）；
- **走 IPC**：`window.workbuddyDesktop.invoke(<channel>, ...)`，需要先从 asar 里挖出 claim 的 channel 名。

两条都还没落地。今天的临时探针留在 `.atw/_wb_*.mjs`。

## 顺手修掉的（本轮已交付）
`memory/signin-day.json` + 整轮/单通道闸门 + `--force` / `--max-per-day`：
12-03 一天问 97 次、12-04 75 次的问题不再复现。见 `docs/decisions/2026-12-05-signin-gate.md`。
