# 哈希链 + 片大小驱动切分（2026-12-07）

两件事一起落：① 给每次派活的产物盖上一条哈希链，改一个字节就断；② 切分按「每片几行」反推叶子数，而不是按 parts^depth 摊。

## 为什么要哈希链

同类产品调查（arXiv 2607.26512 的 2335 行盲测、Hyphae v2 的 SHA-256 chained journal）暴露出一个差距：别人的可信度是可复现基准 + 密码学证据，我这边是本地 jsonl 加一句「你可以自己跑」。

链解决的是最便宜的那一半：不用信我，改一下产物就知道断没断。它不改判定、不改流程 —— 判定该错还是错，只是错完不能偷偷改。

## 实现

| 文件 | 干什么 |
| --- | --- |
| lib/evidence-chain.mjs | seal / readChain / verify / formatVerify；契约 atwo-chain/1，链文件 CHAIN.json |
| tools/chain.mjs | 单文件命令行：node tools/chain.mjs <批次目录> [--seal] [--force] [--json] |
| atwo.mjs | 新增动词 chain（挂在 cmdChain），退出码 0 过 / 4 断 / 5 从没盖过 / 2 用法 / 3 目录不存在 |
| lib/fanout-run.mjs | finishFanout 末尾自动盖章，失败只告警不带崩交付 |
| test/evidence_chain.test.mjs | 6 条：盖章顺序 / 改字节断 / 删文件 / 没盖章判不了 / 多出文件记 extra / 重复盖章幂等 |

链的顺序固定：VERDICT.json → FANOUT.md → FOLD.json/FOLD.md → TREE.json/TREE.md → REVIEW-PROMPT.txt → SNAPSHOT.json → notes.md，其余 .json/.md/.txt 按名排序接尾。每条的 prev 是上一条的 sha256；链头 = 把所有 sha256 用冒号连起来再 sha256。

为什么要有 prev 而不只存每条的 hash：只存 hash 的话，删掉中间一条、再把后面的接上，看起来还是「每条都对」。prev 让小动作也留痕。

## 为什么切分要按片大小

十轮实测（deepseek，48 行 bench 夹具，金标准 8 条缺陷）：

| 形态 | 每片行数 | 召回（5 轮均值） | 调用数 |
| --- | --- | --- | --- |
| 单层 9 叶（d1x9） | 5–6 行 | 7.2 / 8 | 10 |
| 两层 9 叶（d2x3） | 5–6 行 | 7.8 / 8 | 10 |
| 扁四路 | 12 行 | 5 / 8（更早一轮） | 5 |

结论：**层数在误差内（差 0.6 条，n=5）**，之前的「层没用」是 n=1 的以偏概全；真正的主效应是片大小。所以把片大小做成一等参数 --lines-per-slice，给了就按 ceil(总行数 / 每片行数) 反推叶子数，覆盖 parts^depth。

## 验收（全部真跑）

```
atwo chain .atw/fanout/20261207-151833              → [chain] 判不了 —— 没有 CHAIN.json        exit 5
atwo chain .atw/fanout/20261207-151833 --seal       → 盖章 · 11 个产物 · 头 aef2a712d8d3…      exit 0
atwo chain .atw/fanout/20261207-151833              → 过 · 11 个产物字节未变 · 头 aef2a712d8d3…  exit 0
（复制一份后改 notes.md 一个字节）                  → 不过 —— notes.md：字节变了（链里 22dfdf… / 盘上 0a67c5…）exit 4
（同上一份 --seal --force）                         → 盖章 · 头 8b2da13620fc…                    exit 0
（删掉 FANOUT.md）                                  → 不过 —— FANOUT.md：文件没了                exit 4
真 fanout（2 路 deepseek）                          → [chain] 已盖章 10 个产物 · 头 0ab513f7824a…
tools/tree.mjs --lines-per-slice 6（48 行）           → 8 叶（不是 9）、9 次调用 7.4s、核过 9/15
```

闸门：node atwo.mjs gate --no-tests → 10 绿 / 4 跳过（没验：tests、accept、e2e、rebellion）。

## 还没做

1. **CHAIN.json 自己不进链**（它没有 prev），所以谁都能把整份链删掉重盖 —— 唯一防线是「重盖会改链头」，而链头现在只在 stderr 和 R.data 里，没有地方存证。要真钉住得把链头写进 git commit message 或外部账本。
2. 只覆盖 fanout/tree 产物目录，`.atw/proofs.jsonl`、`memory/cost.jsonl` 这些账本不在链里。
3. strict 下的 tree 没有 --lines-per-slice 的护栏：给 1 会切出上百叶，只受 cap 限制。
4. 片大小只按行数，不按语法边界（一个函数不会被切开）。