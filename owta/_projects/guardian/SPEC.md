# 任务：写一个「通道守护者」的纯逻辑模块

背景：atwo 有 4 条 GUI 通道（trae / workbuddy / codebuddy / doubao）。它们靠本机客户端活着，
客户端挂了就只有 CDP 端口消失这一个信号。无人值守时没人看日志，所以要一个**只做判断、不做副作用**的模块：
探测结果进、该不该重启出。真去重启是调用方的事。

只写一个文件，导出三个函数（签名不能改，大小写不能改）：

## 1. `summarizeProbe(probes)`

`probes` 是数组，每项 `{ lane, open, checkedAt }`：
- `lane` 字符串（通道名）
- `open` 布尔或 `null`（`null` = 探不到，不代表死）
- `checkedAt` 数字（毫秒时间戳）

返回 `{ alive: [...lane], dead: [...lane], unknown: [...lane], allDown: bool }`：
- `open === false` 进 `dead`；`open === true` 进 `alive`；其余（`null`/缺失/非布尔）进 `unknown`
- 三个数组都**保持输入顺序**，且互不重叠
- `allDown` 只有在「至少一个 probe 且 dead 数量等于 probes 长度」时为 `true`；空数组必须是 `false`

## 2. `decideRestart({ now, lastAliveAt, lastRestartAt, graceMs, backoffMs })`

判断这一轮该干什么。参数可能缺省，缺省时：`graceMs = 60000`、`backoffMs = 300000`。
返回 `{ action, waitMs, reason }`：

- `action` 只能是 `'idle'`、`'restart'`、`'wait'` 三者之一
- `lastAliveAt` 缺省或为 0 → **`'idle'`**（还没见过它活，不能算它死），`reason` 里要出现「还没见过」
- `now - lastAliveAt < graceMs` → `'idle'`（刚还活着，可能在忙），`waitMs` 为 0
- 超过 grace 且 `lastRestartAt` 缺省/为 0 → `'restart'`，`waitMs` 为 0
- 超过 grace 但 `now - lastRestartAt < backoffMs` → `'wait'`，`waitMs` = `backoffMs - (now - lastRestartAt)`（正数）
- 超过 grace 且距上次重启已过 backoff → `'restart'`
- `reason` 必须是一句人话，不能是空串

## 3. `formatGuardReport({ alive, dead, unknown, allDown })`

返回一行字符串：包含 `alive` 数量、`dead` 数量、`unknown` 数量；`allDown === true` 时这一行里必须出现「全挂」两个字。
传空对象也要能返回字符串，不许抛。

## 硬要求

- 纯函数：不读文件、不联网、不 spawn、不看环境变量、不依赖当前时间（`now` 只能由参数来）
- 只用 ES module 语法导出，不要 `require`
- 不要写测试代码，不要写 `console.log`
