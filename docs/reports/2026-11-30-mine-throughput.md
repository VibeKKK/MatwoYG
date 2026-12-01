# mine 吞吐：2 条/分钟 → 62 条/分钟（2026-11-30）

口径统一为 **wall clock 真值断言/分钟**（不看内部 `代价`，它只统计 evolve 的模型时间，会把 80%+ 的等待藏起来）。

| 时点 | 配置 | 墙钟 | 断言 | 条/分钟 |
|---|---|---|---|---|
| 起始基线 | `--jobs 2 --lane deepseek,ollama` | 620 s | 21 | 2.03 |
| 修缓存前 | `--jobs 3 --lane deepseek` | 612 s | 21 | 2.06 |
| 单座（改键后命中） | `--units alert --jobs 1` | 9 s（原 523 s） | 11 | 73.3 |
| **三座三路（全命中）** | `--jobs 3 --lane deepseek` | **32 s** | 33 | **61.9** |
| 冷启动（三座首次） | 同上 | 284 s | 33 | 7.0 |

## 五处修复（每一处都有实测证据）

1. **缓存键从「git 脏不脏」换成内容哈希** —— 旧键是 `rev + ':' + (dirty|clean) + ':' + id`，工作区里只要有一处与本矿无关的未提交改动，缓存就整体失效（今天实测：34 项未提交 → 每座矿白跑 ~500 s 全量 assay）。
2. **排除运行时产物目录**（`agents/`、`memory/`、`.arena/`、`out/`、`work/`）与 `demand.json`（它带生成时间，进键则永不命中）。
3. **排除 `lib/<id>.mjs`** —— 那是 evolve 每轮写回的产物，不是题面。把它算进键 = 每跑一次就自动让下一次失效。**这是三路全命中前最后一个阻塞点。**
4. **子进程 `--repo` 改绝对路径** —— 子进程 `cwd=ROOT`，父进程的相对路径在那里解析到别处，导致 `assay` 0/11 秒退、`0 token`，而这个**假分被写进缓存**。属于正确性缺陷，不只是性能。
5. **缓存键加入仓库身份** —— 同一座矿在别的仓库算出的分数不许复用（否则假分跨仓流传）。
6. 附带修掉 `readFileSync(unit, 'x')`：`'x'` 是「新建专用」标志，读到必抛 `EEXIST`，于是**被测单元的内容从来没进过键**（被 `catch` 吞掉）。

## 并行观测（这次能定位问题的前提）

子进程的 stdout 原来从不落地。新增：每路写 `<tmp>/mine-rows-<pid>-<i>.json.log`，父进程收工时打一行 `#i <units> · 缓存命中/未命中 · 日志 <name>`。没有这一行，前面两轮把原因指成了「通道慢」「工作区被搬走」——都是盲区里的猜测。

## 仍未解决

- **冷启动 284 s**：`carve` + 首轮 `assay` 的一次性成本，只影响「第一次见这座矿」。夜班（同矿重复跑）已在 32 s 档。
- `代价` 口径仍只统计 evolve，与墙钟差距大；报告改用墙钟后不再误导，但字段本身没改。

## 复算命令

```bash
node owta/mine.mjs --units alert,apispec,blindspots --jobs 3 --gens 2 --pop 2 --lane deepseek --max-tokens 40000
# 冷：284s ／ 热：32s，看 "并行用时" 与 "真值断言 N 条（X ms/条）"
```

## 第 11 轮（2026-11-30 02:40）—— 假警报撤销 + seam 缓存

- **`可挖=0` 是我的假警报**：seam 输出里没有 `mineable` 字段（真判据在 `owta/lib/mine.mjs` 的 `shouldMine`：看 weak / cases / 梯度），我拿一个不存在的字段过滤，得到 0 是必然的；`quarry/*.mjs` 里也搜不到「可挖」二字。
- 真实校验：`node owta/mine.mjs --auto 3 --dry-run` → `自动挑了 3 座矿（seam 共 110 个）：accept-attest, adapter, alert`；`alert 有梯度（空壳 0 / 现实现 1）· 11 例`；`adapter` 如实跳过（`现实现只拿 0/13 —— 这题的测试不自足`）。**夜班没坏。**
- `seam` 缓存：`quarry/lib/seam.mjs` 新增 `cachedRunTest`，键 = 测试文件内容哈希（不是 mtime，避免 checkout 全失效），落 `<repo>/.seam-test-cache.json`。冷 162 s → 129 s；**热 162 s → 5.86 s（27×）**。第一版在 .mjs 里写 `require('node:crypto')` → ESM 无 require → 哈希恒空、缓存从不命中（耗时纹丝不动），改 `import crypto from 'node:crypto'` 后生效。
- **热跑三座三路复测**：`并行用时 25s（内部 44s）· 挖了 3 座 · 真的变强 3 座 · 33 条断言 · 1328 ms/条`
  - `+ alert      升 1   · 11/11 · 6s  · 9468 tok`
  - `+ apispec    升 0.9 ·  9/10 · 25s · 28284 tok`
  - `+ blindspots 升 1   · 13/13 · 13s · 14102 tok`
- 吞吐：**33 条 / 25 s ≈ 79 条/分钟**（起始基线 2.03 条/分钟），较上一轮 61.9 再涨约 28%。

## 第 12 轮（2026-11-30 02:52）—— 冷启动 129 s → 2.49 s，靠的是「不做无用功」

- **判断**：`seam` 扫描时对 243 个测试文件各 spawn 一次 node 判绿不绿（我上一批加的「第三种判官」），129 s 全花在这。而这件事 `assay` 在挖矿时本来就要做，且做得更准（跑实现 + 空壳两次）。**扫描阶段验绿是纯冗余。**
- **改法**（`quarry/lib/seam.mjs`）：默认**不实跑**，返回 `{ ok:true, unverified:true, pass:null, fail:null }`，`cases: null`（明确表示「未知」而不是 0）；要恢复旧行为设 `SEAM_VERIFY=1`（内容哈希缓存仍在）。
- **配套**（`owta/mine.mjs`）：`--auto` 的选择条件从 `Number(x.cases) >= minCases` 改成 `x.cases == null || Number(x.cases) >= minCases` —— 否则默认配置下 `cases:null` 会被当 0 过滤掉，`--auto` 一座矿都挑不到（这就是上一轮「可挖=0」的真机制，写清楚免得再犯）。
- **读数**：`seam --repo .` 冷 **129 s → 2.49 s（52×）**；`--auto 3 --dry-run` **2.87 s**；单座冷 **523 s → 11.06 s（47×）**、单座热 8.15 s。
- **门仍然咬得住**（这是这轮最该验的一条，因为把验绿挪走了）：`accept-attest` 跳过（`现实现只拿 8/9`）、`adapter` 跳过（`现实现只拿 0/13 —— 这题的测试不自足`）、`alert` 真挖 `升 1 · 11/11`。
- 吞吐：`--units adapter,alert --jobs 2` 墙钟 **7.44 s / 11 条 ≈ 89 条/分钟**。

## 第 14 轮（2026-11-30 02:44）—— 通道速度分级（按账本证据，不靠猜）

- **证据从哪来**：`owta/.arena/cost.jsonl` 每行都有 `lane` 与 `ms`，所以「哪条通道慢」不是感觉，是可复算的统计。
- **规则**（`owta/lib/lane-grade.mjs` 的 `gradeLanes`）：按通道算中位 `ms` 与 `tokMax`；样本 `>= 3` 才算「有证据」；
  - 中位 `ms >= 20 s` → 判慢，降为少数派并在日志里说明；
  - `tokMax === 0`（这个通道从来没报过一次 token）→ 成本口径不可信，同样只当少数派；
  - **没有样本就保持调用者给的顺序**——不许靠猜降级；单通道时不打降级日志（没有可降的余地）。
- **实测读数**（真账本，3 组）：
  - `qoder,deepseek,codebuddy` → `deepseek,codebuddy,qoder`；`· qoder 慢（中位 236s · 9 次）→ 降为少数派`
  - `deepseek,qoder` → `deepseek,qoder`（qoder 挪到末位）；`· qoder 慢（中位 236s · 9 次）`
  - `codebuddy`（单通道）→ `codebuddy`，**不再打降级日志**
- 接入点：`owta/evolve.mjs` 解析完 `--lane` 后先过 `gradeLanes`，再交给 `laneAt` 轮转；降级只影响顺序，不影响「允许使用」——把慢通道彻底禁掉是另一个决策，得由人拍。

## 第 19 轮（2026-11-30 02:52）—— CJS 支线的真实断点，与一次自我纠错

事实链（每步都有命令可复算）：
1. `node test/cache-interceptor/memory-cache-store-tests.js`（在 `_external/undici`）→ **20 通过 / 0 失败 / 109 ms**，题本身是好的、自足的。
2. `quarry carve memory-cache-store --repo _external/undici` → 题面产出，但 `例数 1`。
3. 三个用例文件逐个跑：`cases.mjs` / `cases-2.mjs` / `cases-3.mjs` **全部崩**（ESM loader 报错）。
4. 原因：carve 把 CJS 测试改写成 `.mjs`，文件里仍是 `require(...)` → ESM 无 `require` → 崩。
5. 于是 judge 的 `totalSum === 0` → 命中兜底 `out(0, CASES || 1)` → 报「1 例、impl 0/1」→ 门判「判官不可信」。

**纠错**：第 16 轮我把这个现象写成「测试环境不自足、门是对的」，那是错的；测试自足，坏的是我们的改写。第 17 轮我又把原因归到「判官计数解析」，也不对——解析加上了（TAP 分支），例数仍是 1，因为**数据根本没到解析层**。

**当前处置**：`quarry/lib/seam.mjs` 给 CJS 单元标 `unsupported_cjs: true`，避免再产出假题面白烧一次 assay。真跑通需要 carve/judge/evolve 三处把用例文件与产物都改成 `.cjs`，是独立一块工程。

## 第 22–26 轮：采纳落进证词链（可追溯性）

链：`owta mine` → `dispatch/cand-owta-*.json` → `atwo dispatch --candidates [--pin …]` → `.ground/witness.jsonl` → `atwo reconcile`。

落实的位置（都在 `lib/dispatch-cli.mjs` 的 `pickRun` 里，`arbitrate` 返回之后、`formatPick` 打印之前）：

```js
const res = arbitrate(raw.candidates, {...});
try {
  const pick = res && res.pick;
  if (pick) {
    const pin = String((opts.pin !== undefined && opts.pin !== null) ? opts.pin : '') || '';
    const WROOT = (typeof root !== 'undefined' && root) ? root : process.cwd();
    W.verify(WROOT);
    W.append(WROOT, {
      by: pin ? 'external' : 'ai',
      t: 'atwo.dispatch.adopted',
      v: { key: pin, task: String(pick || ''),
           unit: String((res && res.file) || ''),
           cases: Number(res.ordered[0].verified) || 0,
           cost: Number(res.ordered[0].unit) || 0,
           pin },
    });
  }
} catch (e) { console.error('! 证词链写入失败（采纳仍然有效）：' + (e && e.message ? e.message : e)); }
return res;
```

真实返回结构（猜错四次之后实测到的）：`arbitrate()` 返回 `{contract, ok, pick, file, ordered, rejected, degraded, reason, compose}`，其中
**`pick` 是字符串**（采纳者名字），`file` 是被采纳文件，`ordered[0]` 才是 `{who, file, verified, unit, tri}`。

### 读数（可复算）

| 轮 | witness 里 `v` 的样子 | 结论 |
|---|---|---|
| 22 | `{task:"",unit:"",cases:0,cost:0}` | 猜 `pick.id`，全空 |
| 23 | `{task:"owta-evolve-g1",unit:"…cand-owta-alert.mjs",cases:0,cost:0}` | 打印结构后主体字段对 |
| 24 | 同上 | 正则改行没生效（非贪婪匹配截断） |
| 25 | `{…,"cases":11,"cost":1485.27}` | 按行号整行替换，一次成 |
| 26 | 同 25，且 `"by":"external"`、`key/pin = _external/undici` | `--pin` 接进 `opts.pin`，外部认证可用 |

### 对照（reconcile）

```
cost.jsonl       9038 行 · 833 个 taskId
verified/witness 73 行 · 10 个 taskId
按 taskId：真值里有 10 个 · 成本账认得 3 个 · 7 个只在真值里
```

能对上的 3 个里包含本轮之后新增的采纳行；剩下 7 个是建桥之前的历史行，永久配不上（`formatReconcile` 已如实写「历史行没带批次身份」）。

### 方法教训（写进规矩）

1. **改代码行不用正则**：`grep -n` 拿行号 → `lines[i] = '整行'` → 写回。正则 `[\s\S]*?` 非贪婪会在第一个逗号处截断，改出「语法通过但语义没变」的假修改。
2. **对外部返回值取字段前先打印结构**：`Object.keys()` + `JSON.stringify`。猜形状在本项目已错四次（第 16/17 轮归因、第 22/24 轮字段）。
3. **`node --check` 抓不到结构性破坏**：一次「`flags: {…}` 塞进 `switches: […]` 同一行」让 dispatch 的整张参数表消失，语法却是绿的。
