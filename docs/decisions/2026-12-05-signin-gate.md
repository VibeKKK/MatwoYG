# 签到闸门：每天最多问 N 次（2026-12-05）

## 现象
`AtwoTick` 每 5 分钟跑一次 `atwo signin`。实测 `memory/signin.jsonl` 一天写进去 **97 条（12-03）/ 75 条（12-04）**，
而且每条长得一模一样。当初设计的「每天 3 次重试」并不存在 —— `memory/.signin-tries` 与 `memory/.signin-day`
停在 2026-12-02，`grep -rn signin-tries lib tools atwo.mjs` 只命中无关的 `CLAIM_TRIES` / `TRAE_MENU_TRIES`。

代价不是钱（签到免费），是两件更贵的事：
1. 把端点问烦 —— 一天 97 次同一发 POST，风控眼里就是脚本；
2. 日志失去信息量 —— 同一个结论重复 97 次之后，人不再看，真新坏的那个通道也一起被忽略。

## 改法（signin/index.mjs + atwo.mjs + lib/cli-spec.mjs）
- 新账本 `memory/signin-day.json`：`{ day, runs, byProvider, lastAt }`，写 .tmp 再 rename。
- `PER_DAY_DEFAULT = 3`；`opts.maxPerDay` > `ATWO_SIGNIN_PER_DAY` > 3。
- **整轮闸门**：`runs >= perDay` 且非 `--force` → 直接返回 `{skipped:true, exit:0}`，不打任何端点。
- **单通道闸门**：某通道今天问满 perDay 次 → 该条记 `ALREADY`（不记 FAIL，否则被算成新坏）并跳过。
- CLI：`--max-per-day N` / `--force`，都进了 `lib/cli-spec.mjs`（strict 模式下不写进去会被拒）。
- `formatSignin` 对 `skipped` 单独出一行 —— 否则闸门生效时终端一片空白，看起来像坏了。

## 验收（真跑，2026-12-05T06:35Z）
```
node atwo.mjs signin --max-per-day 1   → 7 个通道真打端点，rc=5（新坏 3 个），落 memory/signin-day.json runs=1
node atwo.mjs signin --max-per-day 1   → 签到 · 跳过（今天已问 1 次 · 上限 1），rc=0
```
`test/signin.test.mjs` **24/24**（新增 4 组：问满被拒 / --force 能过 / 单通道超限只跳它 / 跨天重置）。

## 为什么跳过是 exit 0
跳过不是失败。任务计划把 exit 0 当正常，人只在 `rc=5`（有新坏）时才该被叫醒 ——
闸门的目的是「少问」，不是「换一种方式天天报红」。

## 还没做
- 闸门只管「问几次」，不管「问得对不对」：buddy / doubao 两个通道仍然签不了（WorkBuddy 已于当晚打通，见 2026-12-05-signin-blocked.md），
  原因各自不同（见 docs/decisions/2026-12-05-signin-blocked.md）。
