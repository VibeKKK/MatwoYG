# 2026-11-29 引用形状：prompt 允诺的三种写法，判据只认一种

## 现象（真跑抓到的，不是推演）

`fanout --parts 3 --lanes codebuddy,qoder,deepseek --inline-files lib/cite-check.mjs`
产物 `.atw/fanout/20261129-141817/FANOUT.md`：

- child-1（codebuddy）PASS，引文写 `lib/cite-check.mjs:66`
- child-2（qoder）PASS，引文写 `lib/cite-check.mjs:8-9`
- child-3（deepseek）**REVISE —— 1.6s 被判死，理由是「EVIDENCE 与 FALSIFY 里都没有『文件:行号』」**

而 child-3 的原文（`child-3.md`）写的是：

```
EVIDENCE:
读了 lib/cite-check.mjs：第 15 行正则 CITE 只匹配「文件名 + 可选 :行号」；第 31–68 行 checkCite
依次判 not-a-cite（第 41 行）、file-missing（第 66 行）、line-out-of-range（第 67 行）…
FALSIFY:
我赌的是 lib/cite-check.mjs 第 67 行确实是 `if (cite.line && cite.line > lines) return …`
```

行号有、文件名有、指向清楚 —— 被判「没有引用」。

## 根因：同一份 prompt 里两条规则互相打脸

`lib/fanout.mjs` 的 buildChildPrompt 给了内联文件时写：

> EVIDENCE 里引用时，写「第 16 行」这样的说法即可（只有一个文件时不写文件名也算数）。

而机械判据（`assay/tests.mjs` 的 fileAnchor）只认：

```
FILE_LINE_RE = /[w./-]+.(?:mjs|js|…)(?::d{1,6}|#Ld{1,6})/
```

即只有 `path:N` 和 `path#LN`。**照 prompt 第二句话交的产物，被第一句话之外的判据判死。**
听话的模型被罚款，无视格式的模型碰巧写对形状就过。

三层闸门的口径本来就不一致（这才是根因的结构性问题）：

| 层 | 位置 | 认什么 |
|---|---|---|
| preGate | `lib/pregate.mjs:17` FILE_LINE | 路径 + 最多 12 个非字母数字 + 数字（**已经很宽**） |
| preGate | `lib/pregate.mjs:18` LINE_WORD | `第 N 行` / `line N` / `LN`（**无条件放行**） |
| assay | `assay/tests.mjs` FILE_LINE_RE | 只有 `path:N` / `path#LN`（**最窄，就是它判死的**） |

## 改法

1. `assay/tests.mjs` 的 FILE_LINE_RE 加第三个分支：
   `(?::\d{1,6}|#L\d{1,6}|\s*[:：]?\s*第\s*\d{1,6}\s*行)`
   —— `path:N`、`path#LN`、`path 第 N 行`（冒号可省、中英文冒号都行）三种都算锚。
2. 同一文件加 `BARE_LINE_RE = /第\s*\d{1,6}\s*行/`，只在 `ctx.inlineCount === 1` 时放行：
   只有一个内联文件时，「第 N 行」才是唯一所指 —— 这正是 prompt 允诺的那句话。
3. `lib/fanout-run.mjs` 的 assayChild 传 `inlineCount: inlinePack.files.length`，
   否则判据不知道「第 N 行」指向哪个文件，那条允诺等于不存在。

边界（为什么不是全放开）：没给内联清单时，「第 N 行」可能指任何一个文件，**不算锚**。
测试里专门锁了这一条。

## 验收

### 同一份产物重判（最硬的证据：文本没变，只改了判据）
```
child-1 inlineCount=1 -> PASS      child-1 inlineCount=0 -> PASS
child-2 inlineCount=1 -> PASS      child-2 inlineCount=0 -> PASS
child-3 inlineCount=1 -> PASS      child-3 inlineCount=0 -> PASS   ← 改前是 REVISE
```
child-3 在 inlineCount=0 下也过，因为它 FALSIFY 里写了「lib/cite-check.mjs 第 67 行」——
带文件名的写法本来就不需要内联清单。

### 新测试 `test/assay_anchor_forms.test.mjs` 5/5
1. `path:N` 照旧放行（不许改坏原有形状）
2. `path 第 N 行`（空格分隔、无冒号）也算锚 —— deepseek 那次被误杀的就是这个写法
3. 内联单一文件时，纯「第 N 行」也算
4. **没有内联清单时，纯「第 N 行」不算锚**（指向不明，不许放宽）
5. 空洞反证照旧判死

### 回归
assay_wire 6/0 · assay_anchor_forms 5/0 · fanout_hetero 10/0 · fanout_review_tier 8/0 ·
fanout_plan_guard 11/0 · cite_check 0 · verdict_program 0 · assay_stub 0

### 闸门
`atwo gate --no-tests` ✓ 全绿 18391ms（closure 154 文件 / truth-authority / syntax 206 / exports / 契约 v3 / vm-smoke 16 组 / pollution / uncommitted 30 项）

## 踩到的坑（写下来省下一次）

- **`--inline-files` 会整份跳过超 cap 的文件**：`inlineFiles()` 的 cap 默认 12000 字符，
  单文件超了就 `truncated += 1; continue` —— `files` 直接是空数组。
  我第一次写测试拿 `lib/fanout-run.mjs`（1000+ 行）当内联文件，`inlineCount` 一直是 0，
  排查了半天判据，其实是**根本没内联进去**。要测内联分支，用小文件（`lib/cite-check.mjs`）。
- **任务文本里写真实路径会被预检拦**：`fanout：任务文本里有 1 处真实路径 … 换成 PATH_A`。
  要它读文件就 `--inline-files`，任务文本只写「随附这个文件」。

## 还没做

- deepseek 写「第 N 行」现在能过判据，但它**是否稳定写**要看模型；这次修的是「写了也不认」，
  不是「一定会写」。
- preGate 的 LINE_WORD 无条件放行（含无文件的「第 N 行」）与 assay 的条件放行仍有一档差异：
  preGate 会放过、assay 会判死。目前判死是对的（assay 更严），但两层口径没统一 ——
  将来若要收口，应在 preGate 也要求「有内联清单或带文件名」。
