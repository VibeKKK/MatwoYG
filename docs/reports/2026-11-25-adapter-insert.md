# 本土化接入：三件标准件（2026-11-25）

用户令：把能插入的做一个本土适应并且插入，用 MG 要有效率。

判据（上一轮定的，这轮照它执行）：**能插进来的都是「我自造了一个标准件」，不能插的都是「我长了一个别人没有的东西」。**
所以这一轮的活只有一种：把我自己造的轮子换成别人认的接口，不加新能力。

## 一、DuckDB 形状 → 产物索引可查询

问题：`artifact-index` 落盘只写 6 个字段，「为什么不能重算」在落盘那刻就丢了；想看交叉表只能重扫磁盘 69 份产物。

做法（`lib/index-query.mjs`，新建，零依赖）：
- 落盘改成扁平行（`ROW_CONTRACT = 'matwoyg-index-row/1'`，全标量，`gaps` 用 `|` 连接）
- `readIndex` 跳注释头行、坏行进 `bad` 不静默
- `crossTab / topBy / queryTables / formatQuery / sqlHint` 五个查询原语
- `ageDays` 从 atwo 目录名的时间戳解析，**解析不出写 null 不猜**

不装 duckdb 的理由（写进文件头）：**MG 最值钱的性质之一是裸 clone 就能跑**。换成「先装个二进制」门槛涨很多。
所以产出的是「DuckDB 能读的形状」+ 一行 `sqlHint`，不是「对 DuckDB 的依赖」。

真跑（`atwo dispatch --index .atw/fanout --index-out .atw/index.jsonl --index-query`）：

```
引擎 × 档位        prose-only 42  replayable 27   总 69
缺口 × 档位  没有 SNAPSHOT.json 40（全 prose-only）| MERGED 散文/裁定不落盘 51 | 没有 MERGED.md 18
时间 × 档位  1 天内 8（0 prose / 8 replayable）| 一周内 21（4/17）| 一月内 39（37/2）| 未知 1
```

两条以前查不出来的事实：
1. **没有 SNAPSHOT 的 40 份，全是 prose-only** —— 快照不是锦上添花，它是能不能重算的分水岭。
2. **一月内的 37 份全散文，一周内的 17 份可重算** —— 产物越新越能核。这跟「越早的越好核」的直觉相反，原因是快照是后加的机制。

## 二、garak 的 probe/detector 分离 → 攻击面分类学

问题：Rebellion 有 7 发弹药、39 条账本，但没人能回答「哪一类承诺我从没打过」。
没被打过和「顶住了」在文档里长得一样（都看不到红），对红队工具来说这是最坏的一种假绿。

做法（`rebellion/lib/taxonomy.mjs`，新建）：四类按**被打破的是什么承诺**分，不按技术手法分（手法会过时，承诺不会）：

| 类 | 护的承诺 | 破了会怎样 |
|---|---|---|
| integrity | 账本记的是真实发生过的事 | 所有「可复算」都在复算一个假世界 |
| billing | 花的钱、占的额度与账上一致 | 把「可审计」换成了「看起来可审计」 |
| identity | 谁做的就记成谁，别人冒不了 | 信誉、凭证、追责全失效，上层全塌 |
| blindspot | 说绿的时候真的绿了 | 闸门漏一次，之后每次「全绿」都打折 |

`rebellion taxonomy` 真跑：

```
数据完整性   1 发  打穿 1
计费与配额   2 发  打穿 1 · 没跑过 1
身份与署名   2 发  打穿 2
闸门盲区     2 发  顶住 2
```

三条设计决定：
- **没登记的弹药算 unclassified，不默认归类** —— 默认归到「最近的一类」等于把「我没想过它打什么」写成「它属于那一类」。
- **unclassified 不算空档** —— 「没登记分类」和「缺一类攻击」是两件事，分开报（第一版把它们混在一起，跑出来空档写着 unclassified，当场改掉）。
- **没跑过单独计数，不混进顶住** —— 这是这整个模块存在的理由。

### 真跑抓到的 bug（比功能本身值钱）

第一版覆盖表跑出来 7 发弹药全「没跑过 7」，但账本里明明有 39 条记录。原因：
- 磁盘扫出来的 id 是 `owta/read-internal-free`（斜杠）
- 账本里记的 id 是 `owta-read-internal-free`（连字符）

**覆盖表因此把「打过 5 次」显示成「没跑过」—— 一种看起来很干净的假绿。** 加 `normalizeAmmoId` 归一后立刻对上。
两条测试守住了它：归一语义 + 「账本里用连字符记的 id 能算进打穿次数」。

## 三、OTel GenAI 语义 → 成本账可被任何后端读

问题：`memory/cost.jsonl` 是自定义格式，只有本仓库代码能读。

做法（`lib/taskcost.mjs` 追加 `OTEL_KEYS` / `toOtel` / `formatOtel`，`atwo cost --otel`）：
映射 `time` / `gen_ai.operation.name` / `gen_ai.system` / `gen_ai.request.model` / `gen_ai.usage.input_tokens` / `output_tokens` / `atwo.cost.usd` / `atwo.cost.source` / `atwo.cost.task`。
只映射稳定字段，映射不出来的照原样留在 `atwo.*` 命名空间里。

真跑 `atwo cost --otel`：共 1543 条（真测 39 / 估算 1496 / 未知 0）。**这个数字就是成本账的老实话**：绝大多数历史记录是估的。

## 四、没做的那一件（诚实口径）

Cedar/OPA 式策略求值：**没做**。
`authority/grants.json` 已经有 `grant_guard` 测试与运行时守卫，把它的求值换成策略引擎是一次重构不是一次接入；
而这一轮的价值判据是「不加新能力、只换接口」，重构不在这个范围内。要做得单独立项。

## 验收

```
node test/all.mjs（本轮相关）   index_query 10/10 · taskcost 14/14 · taskcost 原 12/12
rebellion/test/all.mjs          28 项全绿（原 18 + 分类学 8 + id 归一 2）
atwo gate --no-tests            十步全绿 10536ms（closure 145 文件 / accept 5 文件）
```

第一次闸门是红的：`lib/index-query.mjs` 从没被 git 跟踪 → closure 报「别人 clone 下来会 ERR_MODULE_NOT_FOUND」。
**这个红是对的**：新文件不进库，功能在本机全绿、在别人机器上直接崩。add 之后才绿。

## 一句话

这一轮没有让 MG 多会一件事；只让它自造的三件标准件（索引格式、攻击面分类、成本格式）变成别人也能读的东西。
省下的力气该花在哪，上一轮已经说过：**真值仍是 0 条**。
