# fanout 连出 exit 5 的真因：不是父审偷懒，是派活结构本身产不出引文

2026-11-28 · dsh-work-replace（rank2）· 起因：用户「接下来做什么」

## 一 · 现象

`atwo job` 的历史里连着 5 条 fanout 都是 `exit 5`。最典型一条 `.atw/jobs/20261126-180934-woxs.log`：

```
结果：summary.value=0 · state=unreviewed · counts {PASS 0, REVISE 0, unreviewed 2}
两个 child 的 why 一字不差：父审判了 REVISE 但理由里没有可核对的「文件:行」，降级为没结论
                        （原话：这一行没人替我读过，无法核对）
耗时：子会话 25.3s + 审查 2.0s = 27.3s
```

同一份产物，`atwo check` 当时报的是 **「✓ 可核 · 档位 verifiable · 有裁定」、退出码 0**。

## 二 · 根因：一个自相矛盾的契约

那次派活的编队是 `--lanes ollama --review-lane ollama`，**没有给 `--inline-files`**。

| 角色 | 通道 | 能不能读本仓库 | 后果 |
| --- | --- | --- | --- |
| 写手 | ollama | 不能（HTTP 通道，无工具） | 只能凭常识答，引不出任何「文件:行」 |
| 父审 | ollama | 不能 | 没有任何原文可比对 |

而 `lib/fanout.mjs` 的父审提示词在 `canRead=false` 且没有内联原文时，明确要求它：

> 引的行没出现在原文里 → 判 REVISE，理由写「这一行没人替我读过，无法核对」，不要猜它是对的

**它照做了。** 接着 `requireCitation()` 因为理由里没有「文件:行」把这张票降级成 `unreviewed`。
于是：提示词教它给一个必被降级的理由，闸门按设计降级它。派多少次都是 27s + 0 张票。

## 三 · 三处修改（都已验）

### 1. 派活前预检 `planGuard()`（lib/fanout-run.mjs）

纯函数，只看结构，不发请求、不读 `process.env`：

```js
planGuard({ writerLanes, reviewLane, inlineCount })
// → { stop, warn, blindWriters, reviewBlind, grounded }
```

- `stop`：写手全读不到仓库 **且** 父审也读不到 **且** 没内联原文 ⇒ 这次结构上产不出引文。
- `warn`：只瞎一半（写手瞎、父审能读）时照派，但必须把这句话说出口。
- 逃生口在调用方：`ATWO_ALLOW_BLIND_REVIEW=1`（确实只要「不核对、只要第二意见」时用）。
- 注入 `ask` / `reviewAsk` 的路径（测试、外部接管）不拦。

实测：同一条命令 `0.384s` 就返回，退出码 5，并给出两条真能走的路：

```
✗ 没派成：写手读不到仓库（ollama），也没给 --inline-files —— 它们只能凭常识答；
父审 ollama 同样读不到仓库，这一次没有任何引文能被核对：派出去只能收回「没票」（退出码 5）。
两条可走的路 —— ① 写手换能读仓库的通道：--lanes codebuddy（本机也有 qoder）；
② 把要读的文件内联进来：--inline-files lib/xxx.mjs（带行号插进提示词，父审就有的可核对）。
```

**27.3s 白烧 → 0.384s 说清楚。**

### 2. `VERDICT.json` 的 `reviewLane` 恒为 null

原行读的是 `result.meta.reviewLane`，而 `finishFanout(result, dir)` 拿到的是 `result` 本身，`result.meta` 从来不存在。
后果：事后看到「0 张票」，查不出是哪条通道审的 —— 而归因线索正好断在这一行。

修：`reviewLane: result.reviewLane || (result.meta && result.meta.reviewLane) || null`。
实测新产物 `.atw/fanout/20261128-020020/VERDICT.json` 记的是 `"reviewLane": "ollama"`。

### 3. 0 张票的裁定书被当成「有裁定」→ `verifiable`

`tierOf()` 原本只看 `judged`（有 VERDICT.json 就算），于是一份自己写着
`state=unreviewed、PASS 0 / REVISE 0` 的裁定书被报成 **「可核」并 exit 0**。
这不是撒谎，是把「没人核」显示成「核过了」。

修：`verdictVotes(r) = counts.PASS + counts.REVISE`；`judged && (votes === null || votes > 0)` 才是 `verifiable`。
`votes === null`（老产物没有 counts）维持原判，不追溯改命。

实测 `atwo check .atw/fanout/20261126-180935`：

```
改动前：✓ atwo 产物 · 可核    档位：verifiable（...） · 有裁定            EXIT=0
改动后：✗ atwo 产物 · 可重算但没裁定
        档位：replayable（...） · 有裁定书但 0 张票（没人核过）           EXIT=4
```

屏幕措辞同步修了 `lib/check.mjs` 与 `lib/fanout-cli.mjs` 两处（原先都会打出「replayable（有裁定）」这种自相矛盾的话）。

## 四 · 验收

| 项 | 结果 |
| --- | --- |
| `test/fanout_plan_guard.test.mjs`（新增 11 条） | 11 通过 / 0 失败 |
| `test/artifact_index.test.mjs` | 9 pass / 0 fail |
| `test/check.test.mjs` | 15 pass / 0 fail |
| `test/fanout_should_gate.test.mjs` | 10 通过 / 0 失败 |
| `test/cite_check.test.mjs` | 21 passed / 0 failed |
| `atwo gate --no-tests` | 全绿 16.4s（closure 150 文件 / syntax 202 文件 / contract / pollution） |

## 五 · 还没做（不确定的事不写成结论）

1. **ollama 现在是 down 的**（`/api/version` 不通），所以「给了 `--inline-files` 之后父审真能给出可核对引文」
   这一条**今天没有真跑验证**。设计上由 `singleInline` 把「第 N 行」补成「文件:行」，
   但那是代码路径，不是今天的实测结论。
2. `atwo fanout "任务文本" --inline-files ...` 时，`--inline-files` 会**粘进任务文本**
   （实测 `task` 落成 `"只回一句 ok --inline-files lib/gate.mjs"`）。参数解析没问题（预检认到了 inline），
   但任务文本被污染，写手会看到这串 flag。未处理。
3. 历史产物 `.atw/fanout/20261126-180935` 之前被报过「可核」，若别处引用过那个结论，需要重新看。
