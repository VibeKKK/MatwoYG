# 补票为什么一直补不到：三种缺票 + 序号归一化断裂

日期：2026-11-29
触发：评分尺 G3e（「补票真的补到过」）从 v2 起一直是 0。判据本身没错，是机制根本没跑到。

## 现象

`score/rubric.json` v3 的 G3e：

```json
{ "kind": "grep-dir", "dir": ".atw/fanout", "pattern": "\"got\": *[1-9]", "min": 1 }
```

它要的是「产物里出现过 got≥1 的补票记录」。history.jsonl 里补票记录出现过两次，都是 `voteRetry: null`，
也就是**从没漏过票**——直到本轮第一次真造出漏票，才看到真相：漏了，但补不到。

## 两个根因

### 一、三种缺票，机制只认得第一种

`fillMissingVotes` 判断「谁还缺票」用的是：

```js
const noVote = new Set(reviews.filter((x) => x && x.noVote).map((x) => x.id));
const real = new Set(reviews.filter((x) => x && !x.noVote).map((x) => x.id));
const missing = kids.filter((c) => c && (noVote.has(c.id) || !real.has(c.id)));
```

缺票其实有三类：

| 类 | 谁造的 | 原来有没有 noVote | 结果 |
|---|---|---|---|
| ① 父审漏答 | `parseReview` 占位票 | 有 | 能补 ✓ |
| ② 分片调用失败 | `assembleReviews` 里 `partsReviews.push({ id, verdict: none, reason: why })` | **没有** | 被算成真票 → 永不补 ✗ |
| ③ 票被降级 | `requireCitation` 的 `downgraded: revise-without-citation / revise-citation-unverifiable` | **没有** | 同上 ✗ |

② 最该补：它不是「模型漏答」，是「这一片根本没问成」。③ 也值得补一次——模型换个说法往往就能给出
可核对的「文件:行」（本轮的 `got:1` 就是这么来的）。

改法：三处 return 各加 `noVote: true`。

### 二、补问时序号归一化断裂（最隐蔽的一个）

`normId` 把「子会话 #N」映射成 `ids[N-1]`，前提是 ids 是**全量**子会话列表。
而 `fillMissingVotes` 传给 `parseReview` / `countIdHits` 的是 `missing.map(c => c.id)`——缺票子集。

于是：只缺 `child-2` 时 ids=`['child-2']`，父审写「子会话 #2」→ 序号 2 > 长度 1 → 归不出来 → `got:0`。
真实场景更隐蔽：补 2 条（`child-3` / `child-5`）时它说「子会话 #3」，序号 3 > 2，一样归不出来。

改法：归一化用全量 `allIds`，再用 missing 子集过滤：

```js
const allIds = (kids || []).filter(Boolean).map((c) => c.id);
const ids = missing.map((c) => c.id);
const hits = o.text ? countIdHits(o.text, allIds) : new Map();
const got = o.text
  ? parseReview(o.text, allIds).filter((x) => ids.indexOf(x.id) >= 0 && hits.get(x.id) === 1)
  : [];
```

## 本轮另修的两件（同一条链上）

1. **削路后 n 没降 → 越界崩**：`while (jobs.length < n) jobs.push(jobs[0])` 在削路之前跑，削完 jobs 变短、
   n 不变，派发循环取到 `undefined` → `Cannot read properties of undefined (reading 'ask')`。
   改：`const plannedParts = n; n = jobs.length;` 并把 plannedParts 记进 penalty。语义决定：**不补回一条**
   （削路就是少派，不是换通道凑数）。
2. **penalty 不落产物**：原来只走 stderr，评分尺 grep 不到 → G6e 永远 0。改：结果对象与 writeFanout meta 都带 `penalty`。

## 验收

- `test/vote_retry_kinds.test.mjs` **7/7**：序号写法计 1 / 撞车计 2 拒收 / parseReview 行兜底认 #N /
  源码守卫（分片失败票有 noVote）/ 源码守卫（两个降级分支都有 noVote）/ 单条补问认「子会话 #2」/
  多条补问认「子会话 #5」（全量序号映射）。
- 回归全绿：fanout 21 · fanout_hetero 10 · fanout_review_tier 8 · fanout_plan_guard 11 · fanout_vote_retry 3 ·
  cite_check 21 · assay_wire 6 · assay_anchor_forms 5 · lanes 17 · lanes_plan 15。
- 真跑：`--parts 6 --lanes codebuddy --inline-files lib/cite-check.mjs --review-lane ollama`
  → `.atw/fanout/20261129-164353` `{"asked":1,"got":1}`，`counts {"PASS":4,"REVISE":2,"unreviewed":0}`。
  改前同一命令是 `{"asked":1,"got":0}`。
- `atwo gate --no-tests` ✓ 11 绿 / 3 跳过 · 21264ms。
- `node tools/score.mjs`：G3e / G6e 转绿，**只剩 J10e「判定结论有过人工复核」**。

## 还没做

- J10e 只能靠人：`node tools/human-review.mjs list` 挑一条，`record <taskId> --verdict agree|disagree --note "原话"`。
  机器冒充人工复核等于把证词链的可信度清零——所以这条必须留给人。
- `--inline-files` 粘进任务文本（flag 出现在任务描述里）——未修。
- 补票只补一次；8B 反复漏票时不会自动降档到更小分片。
