# signin —— 每日签到领额度

`atwo signin` / `owta signin` 共用这一份实现。

## 现状（2026-11-22 实测）

| 通道 | 状态 | 每天 | 说明 |
|---|---|---|---|
| TRAE 国内版 | OK | 200 | 凭据可解（AES-128-CBC + 自研 AES key 派生），接口活着 |
| WorkBuddy | BLOCKED | 100 | 凭据被客户端加密，密钥只在主进程内存 |

已注册计划任务 **AtwoSignin**，每天 09:05 跑 `C:\Users\kkk\.dsh\tools\atwo-signin.ps1`，日志 `~/.dsh/logs/signin.log`。

## 三条判据（改动前先读）

1. **先查后领**：status 说已签就绝不发 claim。接口不是我们的测试场。
2. **BLOCKED 与 ALREADY 必须分开**。ALREADY = 签过了；BLOCKED = 签不了。
   混成一个，就等于从客户端换版本那天起静默漏签，而日志永远正常。
3. **领完回查**：claim 回 0 不等于到账，必须再 status 一次确认 `checked_in: true`。

## 退出码

`0` 全绿 · `5` 有通道签不了（有 BLOCKED/FAIL/NO_AUTH） · `2` 用法错。
计划任务把 5 原样留在 LastTaskResult 里 —— 现在每天都是 5，因为 WorkBuddy 还没解开。

## Trae 的两个坑（重探会再撞）

- `x-device-id` 必须是**纯数字注册 ID**（`Trae CN/ahanet/tt_net_config.config` 里 `device_id&#*(\d+)`）。
  填 UUID → status 正常但 claim 恒 9074，表现为「状态正常永远领不到」。
- claim 的 body 必须 `{"req_source":1}`，空体会 9074。

## WorkBuddy 为什么解不开（结论，别重探）

- `%LOCALAPPDATA%/CodeBuddyExtension/Data/Public/auth/workbuddy-desktop.info` 里
  `accessToken` / `refreshToken` 都是 `{ $wbEncrypted: 1, envelope: '<base64>' }`，
  envelope = `{suite:1, keyId:'9127dea1b44020a7', nonce, authTag, ciphertext}`（AES-256-GCM）。
- 密钥在 `app.asar` 的 `credentialProtectionBootstrap`，只活在主进程内存，经 IPC 传给
  `daemon-app-server-entry.js --stdio` 子进程，**不落盘、不进 DPAPI、不进 Credential Manager**。
- daemon 是 **stdio 协议**（不是 HTTP）；18488 / 60183 / 60184 三个本地端口都不是 CDP。

### 两条能走的路

1. **带 CDP 重启**：跑 `signin/workbuddy-cdp.ps1`（会关掉当前 WorkBuddy 进程再带
   `WORKBUDDY_REMOTE_DEBUGGING_PORT=9224` 启动），之后 `atwo signin --only workbuddy`。
   命令行 flag 被丢弃，只认环境变量 —— 所以必须重启，不能 attach。
2. **管理员内存 dump**：从主进程堆里捞明文 token。一次性的，重启后要重来。

## 扩通道

在 `providers/` 加一个文件，导出 `meta = { name, label, daily }` 与 `checkin({statusOnly})`，
返回 `{ provider, label, state, report, points?, credits?, next?, ms }`，然后在 `index.mjs` 的
`PROVIDERS` 里登记。state 只用 `OK / OK_UNVERIFIED / ALREADY / READY / INACTIVE / NO_AUTH / FAIL / BLOCKED`。

## Qoder 的四条硬规矩（2026-11-23 真跑得出，别自己发明）

学自 `@ebony-vinyl/dsh-our-free-model` 2.8.0 的 `vendor/channel-pack/pack.js`（内含官方 TS 源码），再用本机实测校了一遍：

1. **请求头只许最小集。** `Accept` / `Authorization: Bearer` / `Cosy-ClientType: 10` / `Cosy-MachineToken` / `Cosy-MachineType` / `User-Agent: Qoder`，六个够了。
   **一旦加上 `Referer` 或 `Origin`，`/sash/api/v1/me/campaigns` 会走另一条分支返回 0 条活动**（HTTP 仍然 200，所以不报错、只是「看起来没活动」）—— 这一条让我白查了一整天，做了个「活动列表恒空」的误诊。
   `test/signin.test.mjs` 有守卫：剥掉注释后 headers 里出现 `Referer` / `Origin` 就红。
2. **刷新点不是自然日，是 UTC+8 10:00。** `refreshedToday()` 用 `(now + 8h).getUTCHours() >= 10`，在 10 点之前看到的活动是**昨天那一轮**，必须报「还没刷新」而不是「今天已领」—— 我 11-23 00:02 就是这么误报的。
3. **claim 报错 ≠ 没领到。** 服务端风控依赖挂掉时返回 `503 {"errorCode":"RISK_DEPENDENCY_UNAVAILABLE"}`，但那一笔其实已经入账（`claimedAt` 就是那次的时间）。所以非 200 之后必须**回查活动列表**：只要已经没得领且出现 `CLAIMED`，就算成功。代码里那个 `unconfirmed` 标志就是干这个的。
4. **机器身份优先跑真 exe，缓存只是兜底。** `~/.qoder-cn/.bin/umid-win32-x64-*/runtime-info.exe`，stdin 喂 `{"account":""}`，输出 `machineToken` / `machineType` / `machineCode`；读不到才退到 `%APPDATA%/com.qodercn.app.stable/cosy-cache.json`。
   实测 exe 输出与 iframe 抓到的三个值完全一致 —— 说明抓包只是校样，真源头是本机 exe。
## 问过的其它客户端（2026-11-22 夜，结论别重探）

| 客户端 | 有签到吗 | 依据 |
|---|---|---|
| Qwen work（千问） | 有接口，但**自动发放**，不用签 | 见下 |
| Qoder CN | **有，每天 100 Credits —— 已接入（✓ 真跑）** | 见 `providers/qoder.mjs`；接口 `GET/POST https://gateway.qoder.com.cn/sash/api/v1/me/campaigns[/{id}/claim]`，鉴权靠客户端 `dt-` token + 两个 `Cosy-Machine*` 头（**不要七件套，多了反而空**） |
| 豆包桌面端 | **有，每天 200 额度 —— 未接入（客户端专属）** | 本地标记 `agent_explore_checkin_bubble_shown_at` 的值里带活动 id `pc_incentive_task_mvp_v3`；Web 端 JS 里 `pc_incentive` **0 命中**，签到 host 走 DI 注入 `UserGrowth.SidebarPopup.Host` → 服务端下发，只能从客户端 WebView2 内部发请求。见下 |
| Codex / Codex Desktop | 没有 | `Codex/` 是 CLI（`codex-package.json`），订阅制，没有可签的东西 |

### 一条通用教训（2026-11-23）

**客户端静态 grep 搜不到 ≠ 没有功能。** 上面 Qoder 与豆包第一轮都判了「没有」，全是错的：
Qoder 的领取逻辑在登录后才下发的远端 iframe（`gateway.qoder.com.cn/growth-page/activity-iframe`），
豆包的签到弹窗是客户端专属 H5。**两家都在服务端渲染，必须抓网或进页面看，肉眼看静态字符串一定漏。**

### 豆包的取证链（做不下去的原因，别重走）

- `%LOCALAPPDATA%/Doubao/User Data/Default/Local Storage/leveldb/*.ldb` 里有键
  `agent_explore_checkin_bubble_shown_at`，值形如 `…:1385799229909469:pc_incentive_task_mvp_v3`
  （时间戳 + 活动 id）。这是唯一能证明「客户端有签到」的本地证据。
- Web 前端（`lf-flow-web-cdn.doubao.com/obj/flow-doubao/doubao/chat/static/js/chat.*.js`，1.98MB）
  里 `pc_incentive` **0 命中**，只有 `/credit/invite`、`/credit/assist`（邀请/助力页）。→ 签到不在 Web。
- 前端代码里能看到 DI 名字但没有地址：`UserGrowth.SidebarPopup.Host`（懒加载模块 `rnc` 的 `SidebarPopupHost`）、
  `UserGrowth.IncentiveTask.Reporting`、`UserGrowth.ActivityPopup.Service` —— **host 是运行时注入的，不在包里**。
- CDP 封死：带 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9225` 启动，
  40 秒后 9225 仍不 LISTEN（webview2 子进程起了一堆）→ 应用显式设了 `AdditionalBrowserArguments`，环境变量被覆盖。
  配置 `Cici.ini` / `Doubao.ini` 都是空壳（内容只有 `app`），没有可改的参数位。
- **cookie 反而是可解的**（35 条全部 `v10`，不是 Edge 那套 v20）：`Local State` 的 `os_crypt.encrypted_key`
  去 `DPAPI` 五字节 → `ProtectedData.Unprotect(..., CurrentUser)` → AES-256-GCM。
  `%LOCALAPPDATA%/Doubao/User Data/Default/Network/Cookies` 被进程独占，读前必须 `taskkill /IM Doubao.exe /F`
  （外加 `Doubao_browser_proxy.exe` / `Doubao_proxy.exe`）再复制。
  **注意**：解密出的明文前面有 16 字节乱码（很可能是 host_key 摘要），真实值要从第一个可打印 ASCII 段起截。
  key = `tLj7aKmBDJiTy3wBe5eNz0hqjX5HfgQU5HK13YJH7qk=`（本机，换机会变）。
  有了 cookie 也只能拿到 `https://www.doubao.com/chat/` 200；`/api/user/info` 实测 401 → 接口前缀不是 `/api/`，
  且签到 host 未知。**要继续只能做 MITM**（装根证书 + 让 WebView2 走代理），成本远高于 200 额度/天。
### 千问（Qwen work）的取证链（保留，因为下次还会问）

- 接口常量在 `Qwen work/QwenWorkCN/2.1.0-26111906/resources/app.asar`：
  `DAILY_CHECK_IN_STATUS_PATH="/sash/api/v1/me/daily-check-in/status"`、
  `DAILY_CHECK_IN_CLAIM_PATH="/sash/api/v1/me/daily-check-in/claim"`、
  `INVITATION_REWARDS_PATH="/sash/api/v1/me/invitationRewards"`；
  文案 `creditsGrowthCard.checkinFailed="签到失败，请稍后重试"`、
  `dailyCreditNotice.freeDescription="每日 0 点刷新，升级标准版会员每日 200…"`。
- 前置开关：`fetchCreditsGrowthCardRuntime` 里 `if(!n?.checkinEnabled) return i;` —— **签到由服务端下发开关控制**，没下发就完全没有这条链路。
- 凭据可解（本机实测通）：`%APPDATA%/QwenWorkCN/Local State` 的 `os_crypt.encrypted_key`
  去掉 `DPAPI` 五字节前缀 → `ProtectedData.Unprotect(..., CurrentUser)` 得 32 字节 AES key
  → `auth-v2.dat` 是 `v10` + nonce(12) + ciphertext + tag(16) 的 AES-GCM，解得明文 JSON，
  里面有 `token`（JWT, exp 2026-11-27）、`refreshToken`（`ory_rt_…`）、`endpoints`、`user`（tier=个人基础版）。
- **但拿这个 token 直连不通**：`https://daily.gateway.qwenwork.cn/api/v1/me/daily-check-in/status`
  返回 401 且 body 为空；加 `X-QwenWork-Version/Platform/Arch/Channel`、`Origin`、`Referer` 仍 401。
  说明还要应用内部会话（`webIdentitySession`）。真要打通只能走 CDP：
  `QwenWorkCN.exe --remote-debugging-port=9223` 起得来（Electron 38.8.6 / Chrome 140，`/json/list` 有 page），
  在 renderer 里发同源请求才有全部上下文。**但既然是自动发放，这条不做。**