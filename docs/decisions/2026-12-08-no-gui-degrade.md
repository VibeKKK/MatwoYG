# 没有桌面客户端时怎么跑（ATWO_NO_GUI=1）

2026-12-08。起因：四条 GUI 通道（trae / workbuddy / doubao / qwen）不是 API，是开在桌面上的客户端
——靠 CDP 往聊天框打字再把回答抄回来。客户端没开、没登录、或者换一台机器，它们不是「慢」，是
「一定等不到」。而自动编队与父审换人链都会先把它们排进去，代价是一次 90 秒超时。

## 现象（改之前的真实行为）

- `pickReviewLaneDetail` 在没有台账时走 `staticReviewPick`，按 `REVIEW_ORDER` 取第一条**能起**的。
  codebuddy / codex / qoder / deepseek / ollama 全被 avoid 掉之后，它落到 **doubao（GUI）** ——
  一条没有客户端就一定超时的通道，而且这是「静态推测」而不是实测。
- 换人链（`reviewCandidates`）与 `review` 动词的候选表（`buildReviewCandidates`）同样按
  `REVIEW_ORDER` 排，GUI 混在里面。没有客户端时，等于先烧掉一次超时才换人 —— 拿等待伪装成重试。

## 改法（一个开关，三处过滤）

开关在 `lib/lanes.mjs`：

```js
export function noGuiWanted(opts = {}) {   // opts.noGui 显式优先，否则读 ATWO_NO_GUI==='1'
  if (opts.noGui === true) return true;
  if (opts.noGui === false) return false;
  return String(process.env.ATWO_NO_GUI || '') === '1';
}
export function isGuiLane(id) { const d = LANE_DEFS[id]; return !!(d && d.kind === 'gui'); }
```

名单只从 `LANE_DEFS.kind` 取，不手抄 —— 以后加通道不用改这里。

三处过滤：

1. `planFormation`：`ready()` 里 `if (killGui && def.kind === 'gui') return false;`；
   `reviewOf` 里 `if (killGui) return writers[0] || null;`（不落到 trae）。
2. `lib/fanout-run.mjs` 的 `reviewCandidates()`：`const guiOk = (l) => !killGui || !isGuiLane(l);`
   同时挡住首选与 `REVIEW_ORDER` 循环；`staticReviewPick` 的 order 也加同一条件。
3. `lib/review-cli.mjs` 的 `buildReviewCandidates`：依赖注入里加
   `isGuiLane = () => false, noGuiWanted = () => false`（默认值保持老行为），order 过滤 GUI。
   显式 `explicit` 列表仍然优先 —— 人点名要谁就谁，不因为降级被忽略。

CLI 不加开关：`ATWO_NO_GUI=1` 一个环境变量足够，少动 cli-spec 的契约表和 `--strict` 护栏。

## 验收

- `node test/no_gui.test.mjs` **33 通过 / 0 失败**：开关三级优先、GUI 名单来自 kind、
  编队无 GUI 写手且父审非 GUI、静态选父审跳过 GUI 赌注、换人链无 GUI、三处源码守卫。
- 真跑（纯 HTTP 跑完一次整棵树）：
  `ATWO_NO_GUI=1 node atwo.mjs tree "这一片里有没有会让加锁判断出错的缺陷" --split-file lib/dir-lock.mjs --lines-per-slice 70 --depth 3 --parts 2 --lane deepseek`
  → 2 层 / 4 个叶子 · 调用 5（叶子 4 + 父审 1）· 9196ms（叶子 7904 + 父审 1289）·
  产物 `.atw/fanout/20261208030600`，TREE.json 里 `lane: deepseek`、`reviewLane: deepseek`。
  全程没有一条 GUI 通道参与。
- 对照实测：同一台机器、同一空台账，`staticReviewPick` 不降级选 **doubao**，`ATWO_NO_GUI=1` 选 **codebuddy**。
- 回归全绿：lanes 17 / lane_guard 29 / review_no_read 32 / fanout_formation / fanout 21 /
  contract_freeze 16 / atwo_cli_spec 39 / dir_lock 37。

## 还没做

- `ATWO_NO_GUI` 只影响「自动编队与换人链」，显式 `--lane trae` 仍然照发 —— 这是有意的：
  开关是「别替我赌没开的东西」，不是「禁止我用它」。
- 四条 GUI 通道各自的探活（端口在不在、登录没登录）仍要等真派一次才知道；降级开关是绕开，不是修好。
