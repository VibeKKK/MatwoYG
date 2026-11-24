# lane 从「通道」扩成「通道:模型」（2026-11-24）

## 为什么要改

冷启动实测第 8 步不通的直接原因是：**没有一条通道同时具备「能读源码」和「能说出位置」**。
codebuddy 能读但当天配额 429；ollama 读不到，父子审都只能猜。GUI 三条（trae / workbuddy / doubao）
的 Read 只在自己的工作区，读不到我们的仓库。

能改的那一半是「异源」：同一台机器上多开 GUI 实例、各钉一个**不同的模型**，让互评不是自己跟自己说话。
但只按厂商名写 `trae` / `workbuddy` 不够 —— 国产模型的训练语料高度重叠，
「四个厂商」不等于「四种看法」。所以 lane 必须能落到具体模型：`workbuddy:GLM-5.3`。

## 改了什么

| 文件 | 改动 |
|---|---|
| `lib/lanes.mjs` | 新增 `parseLane` / `normalizeChannel` / `laneDef`；`laneReady` `resolveAsk` `laneCanRead` 全部改成认 `通道:模型`；`planLanes` 用 `specByChannel` 保留用户原样写法，输出 `{lane: 原样, channel: 裸通道}`；`resolveLaneId` 加大小写不敏感兜底 |
| `lib/fanout-run.mjs` | 子路 `ask` 从 `LANE_DEFS[pl.lane].ask` 改成 `resolveAsk(pl.lane)`，`model` 从对象里取 |
| `agents/workbuddy.mjs` | `WB_PROFILE` 支持独立 `--user-data-dir`；`killAll` 带 profile 时只杀占本端口的进程；`ask(prompt, {model})` 真去切模型；**真鼠标点击**打开模型菜单；消耗卡剥离 + 模型回执 |
| `agents/trae.mjs` | `askTrae` 认 `opts.model`，在面板就绪之后、开新对话之前切 |
| `lib/writeback.mjs` | 授权守卫的 `write` 改成 `!opts.readOnly`（只读跑 patch 不该先要写授权） |

## 三个只有真跑才会发现的缺陷

### 1. `el.click()` 打不开模型菜单（存在很久，从没真跑过）
`setModel` 里用 `document.querySelector('.cr-model-selector__trigger').click()`，然后轮询 `.cr-model-selector__item`。
实测：**item 永远是 0**，函数一直返回「点了 trigger 但菜单没弹出」。换成 CDP `Input.dispatchMouseEvent`
发真实鼠标事件后，**17 个 item 全部出现**。React 组件认的是原生 pointer 事件，合成 `isTrusted=false` 的 click 不算。

### 2. `c.call(...)` 根本不存在，Esc 从没发出去
`listModels` 里 `await c.call('Input.dispatchKeyEvent', ...)` 包在 `try { } catch { }` 里。
`connect()` 返回的是 `{ws, send, ev, close}` —— 没有 `call`。所以这行从写下来那天起就静默抛错、静默吞掉。
改成 `c.send` 才真关得上菜单。**空 catch 加一个写错的属性名 = 一段永远不执行的代码**。

### 3. 消耗卡既是污染源，也是唯一的模型回执
每条回答尾部都挂 `共消耗 / 1.6 / GLM-5.3 / 23:51`。它会被下游当成答案正文的一部分。
但它同时是页面上**唯一一处「这一轮实际用了谁」**的证据（别处只显示当前选择）。
所以处理方式是**剥掉但读出来**：`cleanReply` 剥、`parseFooter` 读，回执进 `r.model` 与 `r.usage.units`。
形状不稳定（模型名与时间戳不一定同时出现，实际见过三种），正则按「共消耗后最多两行、跳过纯时间戳行」处理。

## 真跑读数

```
listModels → ok:true current:Hy4  17 个模型
  快速 / 均衡 / 极致 / Hy4 / Hy4 flash / DeepSeek-V4.1-Flash / GLM-5.3 / GLM-5.3-Flash
  GLM-5.2 / Space-Bunny / MiniMax-M3.1-Flash / Kimi-K3.1-Pro / Kimi-K3 / Kimi-K2.8-Preview
  DeepSeek-V4-Pro / Step-5-Preview / Xiaomi MiMo-V2.6-Pro
setModel('GLM-5.3') → {ok:true, from:'Hy4', to:'GLM-5.3'}
setModel('Hy4')     → {ok:true, from:'GLM-5.3', to:'Hy4'}
ask(..., {model:'GLM-5.3'}) → 控制台「模型 Hy4 → GLM-5.3」，正文「收到」，model:'GLM-5.3'，units:1.6，18.9s
```

## 一个真 bug 被授权书当场照出来

`authority/grants.json` 是今天 14:08 建的（`allowWrite: false`）。落地后 `test/patch_readonly.test.mjs` 两条当场红：
`readOnly: true` 的 patch 一个字节都不写，却要先点「放开写权限」才能跑。
根因是 `runPatch` 的守卫调用写死了 `write: true`。改成 `write: !opts.readOnly`。
另一条测试（非降级、验 no-change 判定）显式 `process.env.ATWO_GRANT = '0'` 并在注释里说明理由 ——
授权门有自己的 `grants.test.mjs` / `grant_guard.test.mjs` 在验，不该让它替这条测试做决定。

## 验收

```
node test/all.mjs                     → 179 / 179 · 498.3s
node test/lane_model.test.mjs         → 13 / 13
node test/workbuddy_reply.test.mjs    → 7 / 7
node test/patch_readonly.test.mjs     → 3 / 3
node atwo.mjs gate --no-tests         → 九步全绿 8382ms（closure 143 文件）
```

## 诚实口径：lane:model 通了，但第 8 步仍然不通

钉模型解决的是「两路是不是真的不同的脑子」，不解决「父审能不能核对行号」。
`workbuddy` 的 `canRead` 是 `false` —— 它读不到我们的仓库，钉 GLM-5.3 还是钉 Kimi-K3 都说不出一句可核对的位置。
所以它当父审仍然会被降级成 `unrevd`。**这一条要等一条「能读 + 能说位置」的通道**（codebuddy 配额恢复，
或者给 GUI 通道接一个「只读仓库」的工具），不是靠换模型能补的。

另外独立 profile 那一半**没有验过**：新 `--user-data-dir` = 新登录态，要人扫码。
代码里已经把 `WB_PROFILE` 与启动参数接好，`killAll` 也不会再误杀其他实例，
但「两个实例同时在跑、各用一个模型」这件事需要有人登录后才能真验一次。