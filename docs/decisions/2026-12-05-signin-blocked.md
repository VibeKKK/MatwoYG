# 七个通道的签到：谁能签、谁签不了、缺什么（2026-12-05 晚更新）

**WorkBuddy 当天打通了。** 现在 7 个通道里 2 个真在签（TRAE 由客户端自己签，WorkBuddy 由我们点 UI 签），
3 个缺前置，1 个活动没开，2 个本来没有签到。

| 通道 | 状态 | 真因 / 现在的做法 |
|---|---|---|
| TRAE 国内版 | ✓ 已签 | 每日活动额度 100。`ok-claims` 恒 0 不是坏，是每次都已经是 ALREADY —— 客户端自己签的 |
| **WorkBuddy** | **✓ 已签（今天起可自动）** | 见下节：唯一的路是点 UI「立即领取」 |
| CodeBuddy（buddy） | ✗ 签不了 | 凭据 2026-11-23 15:34 过期；日签端点未证实（已知只有 /v2/chat/completions）。要人去客户端重登 |
| 豆包 | ✗ 签不了 | 不在通道表里（atwo lanes 无 doubao 凭据），没有可签的身份 |
| Qoder CN | · 活动没开 | 活动列表共 2 条，没有可领的每日 Credits（11-29~12-01 曾 503 RISK_DEPENDENCY_UNAVAILABLE） |
| DeepSeek / ollama | · 不适用 | 按 token 计费 / 本地推理，没有签到活动 |

## WorkBuddy：为什么只能点 UI，以及怎么判成功

主进程给请求挂的 token（日志实测 1262~1270 字符）不落盘、不进 DPAPI、也不是 cookie ——
渲染进程裸 `fetch('/v2/billing/meter/checkin-activity-status', {credentials:'include'})` 两个域名全 401
（页面 origin 是 `file://`）。凭据文件里的 accessToken 是 `$wbEncrypted suite-1`（AES-256-GCM），解不开。

所以签到只能让客户端自己发。做法（`signin/providers/workbuddy.mjs` 的 `cdpClaimUi`）：
1. 连 CDP 9224（`attachUrl(9224, 'app.asar')`）；
2. 读 `localStorage['pcfc.lastClaimBjDay']`，等于今天（北京日序数）就直接 ALREADY；
3. 否则深度遍历（含 shadow root）找文本恒等于「立即领取」的元素，12 秒内每秒重扫一次（那张卡是轮播的一屏）；
4. 真鼠标三连 `mouseMoved` / `mousePressed` / `mouseReleased`（DOM `.click()` 对这颗按钮实测无效）；
5. 每秒复查 claimDay，最多 6 秒；变成今天才算 OK，并读 `__ACTIVITY_DATA__.checkinDailyCredit` 报分数。

**判据只认 claimDay，不认按钮消失**：卡片是轮播的一屏，翻页也会让按钮消失。

### 今天的实测（真签上了）
- 点之前 `pcfc.lastClaimBjDay = "20782"`（2026-11-25），点之后 `"20792"`（2026-12-05）。
- 客户端日志随后出现 `check-in outgoing path=/v2/billing/meter/daily-checkin hasToken=true tokenLength=1262 hasError=false`。
- `atwo signin --only workbuddy --force` → `✓ WorkBuddy · 今天已签（客户端 claimDay=20792）`。

### 依赖与开关
- 客户端必须在跑且带 CDP：`C:/Users/kkk/.dsh/tools/workbuddy-debug.cmd`（`WORKBUDDY_REMOTE_DEBUGGING_PORT=9224`）。
- `ATWO_WB_AUTOSTART=1` 时 provider 会自己把它拉起来并等 40 秒；**默认关** —— 每天自动弹一次窗口该由人决定。

## 顺手修掉的（同日）
`memory/signin-day.json` + 整轮/单通道闸门 + `--force` / `--max-per-day`：12-03 一天问 97 次、12-04 75 次不再复现。
见 `docs/decisions/2026-12-05-signin-gate.md`。`test/signin.test.mjs` 现 26/26。
