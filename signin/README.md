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