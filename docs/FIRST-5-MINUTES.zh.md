# 第一次来：五分钟内自己验一遍 MG

> 这份文档是给「不想听介绍、只想自己跑一遍看真假」的人准备的。四条命令，全部在本仓库干净克隆上实测过，
> 每条都写了**预期输出**和**会崩的地方**。跑完你就知道它是真能判，还是只会说漂亮话。

## 0. 拿到代码

```bash
git clone https://github.com/VibeKKK/MatwoYG.git
cd MatwoYG
```

**会崩的地方**：中国大陆/校园网里 `github.com` 经常直接失败（实测 `schannel: failed to receive handshake`）。
三种走法，按成功率排序：

```bash
# A. 换 openssl 后端 + 本机代理（实测可用）
git -c http.proxy=http://127.0.0.1:7890 -c http.sslBackend=openssl clone --depth 1 https://github.com/VibeKKK/MatwoYG.git

# B. 直接下 zip（实测 200，但这台网络花了 119 秒，3.9MB）
curl -L -o mg.zip https://codeload.github.com/VibeKKK/MatwoYG/zip/refs/heads/main

# C. gh-proxy 前缀 —— 实测对本仓库失败（fatal: invalid index-pack output），别浪费时间
```

需要 **Node ≥ 20**。有两项能力（依赖图波及面 / 只跑受影响的测试）要 **Node ≥ 22.5**，低版本自动降级，不会崩。

## 1. 45 毫秒：先看它不花钱、不联网能干什么

```bash
node atwo.mjs try
```

实测输出（45ms）：

```
自检三连（零依赖、不花钱、不联网）：
  ok    运行闭包    197 个文件，缺失 0
  ok    三值判定    9 个同值输入 → -1（别判，置信度 0.000）
  ok    并发上限    clampParts(99) = 8（上限 8）
```

这三行不是「我功能很多」，是三个**当场可核**的事实。

## 2. 0.4 秒：把 AI 给你的那段回答贴进来，看它敢不敢判

```bash
node atwo.mjs audit "我改了 lib/lanes.mjs:32，那处判据现在会误杀"   # Windows: mg.cmd audit "..."
node atwo.mjs audit "我改了 lib/nonexist.mjs:9999，已经修好了"
```

实测（各 0.4 秒）：

```
✓ 过 · 1 处引用全部落地（文件在、行号在范围内）
✗ 不过 · 1 处文件不存在、0 处行号超出文件长度
说明：这里只核「文件在不在、行号超没超」这类机械事实，不判内容对不对。
```

退出码只有三种：`0` 过 / `4` 不过 / `3` 判不了（它没给「文件:行」，那就明说判不了，不猜）。

## 3. 0.4 秒：看它打算怎么派活 —— 不花一分钱、不需要任何通道

```bash
node atwo.mjs fanout "把 lib/gate.mjs 写一句它负责什么" --dry-run --parts 2
```

实测会直接打出编队、父审是谁、每路超时、机械闸门开没开、能否自愈，一行不落。
注意它自己会提醒：

```
[fanout] 提醒：子会话可能去读而不是写。要它改就在任务里写「改 X，不要只读 X」；要硬拦加 --strict-paths。
```

**没有通道时**真跑会 `exit 5` 并且明说「没有可用通道」——它不会假装派成功。要真派活才需要通道：
DeepSeek/Qoder/CodeBuddy 要 key 或登录态，Trae/WorkBuddy/豆包/Qwen 要桌面上开着客户端，ollama 要本地 11434。

## 4. 半分钟：让整套验收闸门自己说话

```bash
node atwo.mjs gate --no-tests   # 实测 24.5s
node tools/score.mjs --no-write # 实测 17s
```

`gate` 会把闭包完整性、语法、导出、契约版本、vm-smoke、污染检查、未提交量逐条打勾。
`score` 是这个项目给自己打分的尺子 —— 它会当着你的面说**哪几条它判不了自己**：

```
不计分的（判不了，不许冒充总分）：
  · 设计与取舍是否合理 —— 需要人判断
  · 输出的可读性/体验 —— 同上
  · 与同类产品的相对强弱 —— 没有同题跑分，任何比较都是自己出题自己判卷
  · 这套判据本身够不够严 —— 判据也是我们自己写的
```

## 会崩的四处（先知道，别以为坏了）

| 现象 | 真因 | 怎么办 |
| --- | --- | --- |
| `git clone` 失败 | 墙 / TLS 握手被掐 | 见上面 A/B 两种走法 |
| `fanout` / `patch` / `go` 退 5 | 本机没有任何可用通道 | 这是设计：不假装派成功；`--dry-run` 照样能看计划 |
| 全量测试有红 | 32 个用例要 `_external/` 第三方语料（刻意不入库） | 它们报「没验」，不报通过也不报失败 |
| 图事实返回空 | Node < 22.5 没有 `node:sqlite` | 升级 Node，或接受这两项降级 |

## 想继续往里走

- 边界（这套东西**做不到**什么）：[KNOWN-LIMITS.md](../KNOWN-LIMITS.md)
- 决策记录（每一步为什么这么改、错在哪）：[docs/decisions/](decisions/)
- 接一个 AI 客户端：[MCP.md](../MCP.md) / [SETUP.md](../SETUP.md)
- 它给自己打的分、以及哪些判据被自己判红过：[docs/decisions/2026-12-08-ci-red-round3.md](decisions/2026-12-08-ci-red-round3.md)