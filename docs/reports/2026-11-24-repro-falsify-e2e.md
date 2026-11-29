# 三件收尾：可复现性、反证锚、端到端闸门

日期：2026-11-24　　执行者：rank2（dsh-work-replace）

提高清单里「我能做」的四件，这一轮做掉三件；第四件（owta 移出 .gitignore）查证后发现**2026-11-23 已经做完**——
`git ls-files owta | wc -l` = 165，`.gitignore:113–120` 只排除 `.arena/` `o/` `out/` `_probe/` `node_modules/` 与 `*.bak*`，源码全在库。

---

## 一、可复现性实测：TVD 0.0000

### 问题
同一组参数跑两个世界，`why` 逐字一致率长期是 0。世界种子 `mulberry32(seed)` 只固定了「谁先动」，模型侧一直没种子。

### 三处改动
| 文件 | 改了什么 | 为什么这样改 |
|---|---|---|
| `agents/ollama.mjs` | `options` 改 IIFE，`if (opts.seed != null) o0.seed = abs(floor(seed)) % 2147483647` | 只在调用方显式给 seed 时才传。不给就保持随机采样——**别把真实实验也钉死**，确定性只在做对照时才需要 |
| `owta/run-world.mjs` | 新增 `seedOf(base, id, round)`（FNV-1a 混合：`h^=charCode; h=imul(h,16777619)`，再异或 `round+1*7919`） | 每个个体每轮一个独立子种子，避免所有人共用同一个种子导致「同质化」——他们是不同的人 |
| `owta/lib/real-lane.mjs` | `OWTA_DUMP_PROMPT` 环境变量落盘提示词 | 排查「到底是提示词不同还是采样不同」的唯一手段 |

### 关键发现：seed 一开始根本没生效
`owta/run-world.mjs:245` 有两条决策路径：

```js
if (pool) {
  // 多进程：procs 个进程 × 每进程 concN 路
  const raw = await pool.runBatch({ root, items: plan.map((p) => ({ id: p.id, lane: p.lane, opts: {...} })) });
} else {
  // 单进程并发：直接调 liveDecide
  decided = await poolMap(plan, concN, async (p) => liveDecide(..., { ..., seed: seedOf(...) }));
}
```

**第一版只改了 else 分支，而默认走 pool 分支** → 两世界 `why` 依然全不同。补上 pool 分支的 `seed` 后才通。
透传链已验证：`lib/multiproc.mjs:112 runBatch` → worker `lib/decide-worker.mjs:39 liveDecide(root, it.id, it.lane, it.opts || {})`。

### 分步验证（每一步都真跑过，不是推的）
| 步骤 | 结果 |
|---|---|
| 裸 `ollama` 同 seed 1234 两次 | 逐字一致 **true** |
| 裸 `ollama` 异 seed 9999 | 不同 **true** |
| `askOllama` 透传（seed 4242 两次） | 逐字一致 **true** |
| 并发同 seed（`Promise.all` 两路） | 逐字一致 **true**（并发不破坏确定性） |
| 两世界首轮 prompt 落盘比对 | **3506 字符逐字相同** |
| 世界目录 diff | 结构一致；`vital.json` 只有 `born`/`lastCall` 不同（`Date.now()`，不进 prompt） |

### 最终读数（`--agents 3 --rounds 3 --seed 20261124`，rep-c / rep-d）
```
单元 9 · 动作/路径一致 9/9 · why 逐字一致 9/9 = 100.0%
动作分布 TVD = 0.0000  (A 9 / B 9)
```

补 seed 前：动作 12/12 一致但 why **0/12**。补后：9/9 逐字一致、TVD 0.0000。

### 教训：按索引比对会误判
并发完成顺序不同，`history.log` 里同一轮的记录顺序在两世界不一致。正确比对键是 **`(round, agent)`**：
```js
const key = (e) => (e.round == null ? '?' : e.round) + '#' + (e.by || '?');
```
按索引比会得出「动作全不一致」的假结论。

---

## 二、反证锚：从「有锚」收紧到「文件:行号」，以及它为什么对一半通道无效

### 起点
60 批真产物 197 路的**可核率只有 5.6%**（186 路没有一条断言能被机械核对）。根因是 `assay/tests.mjs` 的 `ANCHOR_RE`
把「两位以上数字」也算锚 —— 于是「第 89 个字符」「0.63 倍」都能过，可它们拿什么去核？

### 改动
1. **新增 `fileAnchor` 判据**（`level: fail`）：只认 `path:line` / `path#L12`，缺省**关**（`ctx.wantFileAnchor`）。
2. **按通道能力分级**：`lib/fanout-run.mjs` 的 `assayChild` 传 `wantFileAnchor: laneCanRead(child.lane)`。
3. **契约层**：`buildChildPrompt` 的 FALSIFY 段改成必须给「能被别人去查的具体断言」。

### 真跑抓到的三件事（这一节比改动本身值钱）

**① 8B 把契约样板原样抄回来当答案。**
第一版契约里我举了个例子 `lib/fanout.mjs:141`。8B 交回来的 18 个字是：
```
ANSWER:
<结论，一到三行，能给数字就给数字>
EVIDENCE:
<你是从哪个文件的哪一行/跑了什么命令看出来的>
FALSIFY:
<如果这轮我错了…文件路径:行号…>
  如果 lib/fanout.mjs:141 那行其实只认半角冒号，我这轮切出来的 FALSIFY 段就是空的。
```
**它连我举的例子一起抄了。** 而且这段含「文件:行号」，于是严格锚判据反而给它放行 —— **给正例等于给了标准答案**。

→ 加 `echoPrompt` 判据（fail 级）：命中 `<结论` `<如果我错了` `该写的样子` `别抄上面` 等契约独有串即判死。
→ 契约里**删掉一切可被照抄的真实路径行号**，只留形状描述。

**② 抄样板被拦下后，投机重发救回来了。**
```
✓ child-1 [ollama] 4.6s 18 字
↻ child-1 机械闸门判死（…交回来的是格式样板，不是答案…），不等父审当场重发
✓ child-1 [ollama] 6.6s 60 字
```
重发后 60 字是真内容，且不再抄 141。

**③ 但 8B 仍然编行号 —— 而它物理上读不到文件。**
重发后的产物写：
```
ANSWER: parseChildOutput 在 lib/fanout.mjs 中…关键行是第 135 行。
EVIDENCE: 第 135 行是 `const falsify = output.match(/FALSIFY:\n([\s\S]*?)\n/)` …
```
真实第 135 行是 `].join('\n');` —— 整段代码是编的。
根因：`LANE_DEFS.ollama.canRead === false`，它没有 Read 工具，看不到文件。**逼它写 path:line 只会得到编的行号，那样的锚比没有更坏**（会进盘，让下游误以为有据）。

### 结论（写进判据设计）
- 对**能读仓库**的通道（codebuddy / qoder / codex），`fileAnchor` 打开，反证无行号即判死。
- 对**读不到仓库**的 HTTP 通道（ollama / deepseek），`fileAnchor` 关闭 —— 不是放宽，是承认「要求一个物理上做不到的东西只会得到编造」。
- 所以可核率的瓶颈**不在契约，在通道能力**。要让可核率上去，得让能读的通道跑这些活，不是把契约写得更狠。

### 附带修掉一个真 bug：标签误切
原 `parseChildOutput` 用 `raw.search(/FALSIFY\s*[:：]/i)` —— 不锚行首。8B 在 EVIDENCE 里写「第 141 行用了 `/^` 换行 `FALSIFY:\s*(.+)$/m`」，
那个换行后的 `FALSIFY:` 被当成真标签 → **证据从中间被切断，后半截冒充成反证**。改成行首锚 `^[ \t]*NAME\s*[:：]`（`m` 标志）。

---

## 三、gate 第 10 步：端到端验收

### 为什么单独一步
前九步全是零件级检查（闭包 / 语法 / 导出 / 契约 / VM / 污染 / 测试 / 验收 / 未提交）。
它们能证明每个零件都好，**证明不了零件接成了能跑的东西**。

### 实现（`lib/e2e.mjs`，105 行）
- 配置来源：`ATWO_E2E_CMD`（环境变量）> `.atw/e2e.json`（`{cmd, timeoutMs, expect}`）。代码不猜这个仓库该怎么端到端验收。
- 三条不许含糊的边界：
  1. **没定义 ≠ 跑通**：skip，但 detail 必须写「这一步只能证明『没人定义过它』」。
  2. **超时 ≠ 跳过**：算红。「起不来的服务不是没这回事」。
  3. **跑通 ≠ 跑对**：给了 `expect` 就必须真出现在输出里。
- 接成 `gate` 第 10 步，排在 `uncommitted` 之前（`uncommitted` 仍收尾）。

### 验收
`test/e2e_gate.test.mjs` **10/10**：无配置 skip / 非法 JSON 判红 / 缺 cmd 判红 / expect 命中通过 / expect 未命中判红 / 非零退出判红且带输出尾巴 / 超时判红且 skip=false / 环境变量优先 / 源码守卫（第 10 步位置）/ formatE2E 三态可分。

本仓库自己**没有** `.atw/e2e.json` —— 所以每次 gate 这步都是 skip。这是真话，不是绿灯。

---

## 四、验收总账
```
atwo gate --no-tests --files … → 十步全绿 8839ms（closure 141 文件）
node test/all.mjs            → 174/174 · 516.9s · 污染 5（仅报告）
  test/falsify_anchor.test.mjs  8/8   （新增）
  test/e2e_gate.test.mjs       10/10  （新增）
```

污染 5 项：`dispatch/cand-owta-parse-http-date.{json,mjs}`（owta evolve 产物，不是本轮写的）、`owta/evolve.mjs` `owta/lib/evolve.mjs`（别人在改）、`.ground/`（本轮新增，已加 `.gitignore:117`）。

## 五、还没做的
1. **Ground 的第一个外部真值**仍是空的 —— 这正是 `--by human` 拦着的那条：AI 立的「标准」是它自己的偏好。
2. `--no-pregate` 会把 assay 一起关掉（`gateOne` 第一行就 return）—— 这是个设计漏洞：跳过机械闸门的意图不该连 3ms 的反证判据一起跳过。
3. 本仓库没定义 `.atw/e2e.json`，第 10 步对它自己永远 skip。