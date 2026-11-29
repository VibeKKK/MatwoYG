# MatwoYG 人层三件：证词链 / 真值登记 / 一屏日报 / 撤销

2026-11-24 · rank2 dsh-work-replace

## 为什么做这一轮

上一轮给授权接上了牙（`lib/grant-guard.mjs` 真拦 fanout / patch）。之后自评列的「用户层缺三件」还剩两件没做：一屏日报、撤销入口。加上更根本的一件 —— **Ground 有函数、有链、有哈希，但没有第二个提供者**：owta 的 `.ground/chain.jsonl` 每条都是它自己算的（自己写测试、自己核引文、自己算 sha256），闭环自证测得出「自洽」，测不出「对」。

## 四件交付

### 1. `lib/witness.mjs` —— 证词链（跟着仓库走的那条）

| 项 | 值 |
|---|---|
| 契约 | `atwo-witness/1` |
| 落盘 | `<root>/.ground/witness.jsonl`（append-only） |
| 三种来源 | `human` / `ai` / `external` |
| 签名 | `sha256([seq,prev,at,by,t,JSON.stringify(v)].join('|')).slice(0,32)` |
| 校验 | 从 genesis 重算；断链报 `brokenAt` + 三种 why（不是合法 JSON / prev 断链 / 内容被改过） |

**为什么 atwo 侧自己一条**：owta 的 `owta/lib/ground.mjs` 同构，但根是世界目录，且整个 `owta/` 在 `.gitignore` 第 109–110 行不进 git。atwo 需要一条跟着仓库走、谁 clone 都能自己验的链。

### 2. `lib/truth.mjs` + `truth-cli.mjs` + `truth-verb.mjs` —— Ground 的第一个外部真值

硬判据写在 `validateTruth` 里：

```
if (by !== 'human') return { ok: false, reason: '真值只能由人立（--by human）—— AI 立的「标准」是它自己的偏好，不是真值' };
```

跑的时候：

```
judgeRun 三条：
  timedOut            → 失败（超时）
  exitCode !== 0      → 「命令自己失败了 exit N」
  expect 为空         → 命令成功即通过
  否则                → stdout 必须包含 expect，不含时报「实际第一行是「…」」
```

`runAll` 先 `W.verify` 验链，**断了就不写**。结果以 `by:'external'` 追加 —— **这是整条链第一次出现「不是自己说的」证据**。

探针实测：AI 立标被拒；人立 math（`node -e "console.log(4950)"` expect 4950）通过；wrong（expect 999，实际 1）不过；链 4 条，来源 `{human:2, external:2}`。

### 3. `lib/brief.mjs` + `brief-cli.mjs` —— 一屏日报（用户层）

真跑输出：

```
atwo 简报 · 2026-11-23 22:15

花销    $0.8659 / 234 次调用 · token 真测 6%
派活    252 批（最近 20261123-214100 · 20261123 21:41）
真值    证词链是空的 —— 还没有一条外部真值进来

要你出手（4 件）：
  · 拍板 6 条（最早等 2 小时）→ atwo inbox
  · 授权书还没签（现在用保守默认）→ atwo grant
  · 还没有人立真值 → atwo truth add --key K --claim "结论" --check "命令" --by human
  · 未提交 43 项 → git status
```

纪律：只报需要人做决定的与有代价的；**每条都带下一步命令**（没有命令的提醒等于把活推回给人）；空的部分明说空。

两个坑：
- `openqOf` 故意不调 `OQ.load()` —— 它会在过期结算时 `appendEvents` 写盘，而简报必须只读 → 改用 `Q.replay(OQ.readEvents(cwd))`。
- 第一版用 `new Date().toISOString()` → 印出 UTC 14:15（本地 22:15）。改成手拼本地时间。

### 4. `atwo inbox reopen Q3 --by human` —— 撤销入口

纪律：**AI 能撤自己（含超期按 fallback 自动结的），不能撤人答过的。**

```
1 对 open 撤:      { ok:false, reason:'这条还开着，没什么可撤的' }
2 answer:          { ok:true, choice:'调' }
3 AI 撤人答的:      { ok:false, reason:'这一条是人答的（调）—— 要撤得人来撤：--by human' }
4 人撤:            { ok:true, prev:'调', prevStatus:'answered', by:'human' }
5 状态:            open | prevDecided: 调 | reopenCount: 1
6 事件条数:        3（不删历史，只追加）
```

## 验收

```
atwo gate --no-tests --files ...    九步全绿 9144ms（closure 140 文件全在）
test/openq.test.mjs                 全部通过（含 7 条 reopen 断言）
test/truth.test.mjs                 全部通过（含「改过就验不过」与「链断了不许再写」）
test/brief.test.mjs                 全部通过
test/grant_guard.test.mjs           全部通过
```

## 还差什么

1. **Truth 的提供者仍然是人手一条条立** —— `atwo truth add` 会了，但没有「自动从外部仓库取真值」的路子。这是 Ground 唯一没解的问题。
2. **`buy` 仍 0 次**（openq Q3 在等人拍板）。
3. **日报只读自己那一份账**：`.atw/fanout` 的批次数与 `memory/cost.jsonl` 的批次数仍对不齐（army / patch 走的不是同一条路径）。
