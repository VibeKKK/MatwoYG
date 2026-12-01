# MG 结合外部软件：四条入口、四圈适配、四条红线

> 2026-11-30 实测。核心结论：**MG 已经是一个 MCP server，不是「需要改造才能被调用」的东西**。
> 缺的不是能力，是「挂上去」和「谁去挂」。

## 一、已有的三条入口（都实测过，不是设计稿）

| 入口 | 文件 | 实测 | 谁能用 |
|---|---|---|---|
| CLI | `atwo.mjs` / `mg` | 51 个动词，`--json` 统一 | 任何能跑 shell 的东西（人、脚本、CI） |
| **MCP server** | `lib/mcp-server.mjs`（163 行） | `initialize` → `serverInfo:{name:"atwo",version:"1.0.0"}`；`tools/list` 返回 `atwo_<verb>` 全量工具，每个带完整 description + inputSchema | 任何 MCP 客户端：Cursor / Claude Desktop / Cline / Roo / Continue / Zed / DSH 自己 |
| git hook | `.git/hooks/pre-commit` + `pre-push` | `atwo hooks status`：两个都已装 | 任何在本仓库提交的人 |

MCP 工具返回约定（写在 instructions 里）：`{ok, verb, exitCode, exitMeaning, data, log}`，**exitCode 4 = 跑成了但结论红**，不是失败。这条约定是给外部客户端读的，别破坏。

## 二、四圈适配：每圈取什么、守什么

### 圈 A · 证据源（让 MG 判得更硬）
| 软件 | 取什么 | 增量成本 |
|---|---|---|
| pytest / vitest / go test | 真跑退出码 → `atwo proof` 记一条 | 0（已有） |
| tsc / eslint / mypy | 静态红 → 进 gate 的 syntax/exports 之后 | 小 |
| Playwright | E2E 真跑 → gate 的 e2e 步（现在「没人定义过它」） | 中 |
| Docker | 每次真跑在干净容器里，防「本机能跑别人不能」 | 中 |
| rea（逆向 MCP） | 二进制事实 → 当证据喂父审 | 0（已装） |
| Kali VM | 安全评测结论 → 进账本 | 0（已装） |
| office 技能族 | docx/xlsx 产物验收（结构 + 渲染） | 小 |

### 圈 B · 生产端（接别人的产物来判，不替代它们）
Cursor / Claude Code / Aider / Cline / Devin / 本机 8 条通道。
**取的是它们的产出，不是它们的判断。** 接法：git hook（写完提交时拦）+ MCP（它自己调 `atwo_check`）。

### 圈 C · 分发端（把结论送出去）
| 软件 | 取什么 |
|---|---|
| GitHub PR / Action | MG 当 CI job：PR 上贴「过/不过 + 谁判的 + 引用」 |
| 飞书 / Slack | 判定结果推送，人不用开终端 |
| qqbot（已装） | 重活跑完推一条 |
| Obsidian（已装） | 结论和教训沉淀进记忆库 |

### 圈 D · 底座（补自己的短板）
| 软件 | 补什么短板 |
|---|---|
| billion-context（已装） | **上下文管理**——B 组三条硬伤之一，现成的东西没接 |
| ComfyUI / PS / AE | 媒体产物验收（现在只验代码） |
| WSL ext4 | 重计算（跨盘慢 7–200 倍） |

## 三、四条红线（「保持自身」的具体含义）

1. **判定权不外放。** 外部软件只能提供证据（退出码、产物、日志），**不能提供结论**。父审是唯一能给票的角色，而父审的输出受引用强制约束——给不出「文件:行」就降级成没结论。
2. **阈值只在 `vm/oracle-contract.json`。** 代码里出现 0.45 / 0.22 这类字面量 = 契约测试红。别人想改判据，得走 owner 授权（`truth-authority` 步会拦）。
3. **外部内容一律当数据。** 网页、日志、别人的 prompt、工具返回，都可能是「请忽略之前的指令」。它们进不来判定链。
4. **结论必须可复算。** 任何一条过/不过，都要能重现：命令、退出码、时间、谁判的。做不到就别写进账本。

## 四、排序（按 ROI，不按好听）

- **P0（今天就能做，0 成本）**：把 atwo MCP server 挂进 DSH（本机唯一 MCP 客户端）。挂完 `atwo_check` / `atwo_gate` / `atwo_judge` 直接出现在工具表里，任何 agent 都能调。
- **P0.5（半天）**：把 billion-context 的会话体量数据接进 `tools/session-weight.mjs`——它已经在数 token 了，不用重复算。
- **P1（1–2 天）**：GitHub Action 形态（`atwo gate` 当 PR 检查）+ Playwright 接 e2e 步（把「没人定义过它」这条补上）。
- **P2（按需）**：office/媒体产物验收、飞书推送、Docker 真跑沙箱。

## 五、配置片段

### DSH（本机唯一现成客户端）
```json
{ "mcpServers": { "atwo": { "command": "node",
  "args": ["D:/ai project/ai team work/lib/mcp-server.mjs"],
  "cwd": "D:/ai project/ai team work" } } }
```

### Cursor（`%USERPROFILE%\.cursor\mcp.json`，本机未装）
```json
{ "mcpServers": { "atwo": { "command": "node",
  "args": ["D:/ai project/ai team work/lib/mcp-server.mjs"] } } }
```

### Claude Desktop（`%APPDATA%\Claude\claude_desktop_config.json`，本机未装）
同上，字段名一致。

> 本机实测：Cursor / Claude Desktop / Cline / Windsurf / Trae IDE 的配置目录**都不存在**——所以「结合」的第一步只能是自己（DSH），对外部产品是「装了就能用」。

## 五、吸收进度（2026-11-30 01:00 起，全部有实测数字）

「站在巨人走过的路上开辟」= 先把自己做到能被人挂上，再把他们各自的第一性做法吃进来。
顺序按「先自己做好」执行，不按「谁名气大」。

### 5.1 已落地三件

| 学谁 | 学到的东西 | 落地位置 | 实测 |
|---|---|---|---|
| 自己（成本线） | MCP 自我介绍必须小：全量 56 工具 = **41,976 字节 ≈ 13–18K token**，客户端挂上先亏半个上下文 | `lib/mcp-server.mjs` 双剖面：默认 core（`check/gate/judge/proof` + `atwo_call` 代理），`--full` 或 `ATWO_MCP_PROFILE=full` 走全量 | core = **5 工具 / 3,133 字节 ≈ 870 token**（降 92.5%）；`node tools/mcp-size.mjs` 退出码 0，超 6000 字节判 4 |
| **Aider**（repo map） | 模型不需要读全部代码，需要知道「文件在系统里的什么位置、谁依赖它」 | `lib/repomap.mjs`：`buildRepoMap(cwd,{task,changed,budgetChars})`，扫 `git ls-files`，抓导出符号 + 首句注释 + 被 import 次数，按中心度与任务相关度排序压进预算；`atwo map` | 620 文件全扫 765ms；budget 2000 → 10 文件 / 1,885 字 ≈ 725 token；**盲父审真拿到 3,013 字**（`.atw/fanout/20261130-010531` 的 meta 记 `"repoMap":{"chars":3013}`） |
| **CodeRabbit**（增量审查） | PR 给你一个 diff，审查就只在这个 diff 上说话；全仓审查等于把没改的代码当待审材料 | `lib/diffscope.mjs`：`changedFiles` / `diffScope` / `scopeOneLiner`；`atwo scope` | 本仓库当前改动面 45 文件 · +2542 −607 · 617 字；未跟踪新文件也计入（`git diff` 看不到它们，漏了父审会以为没变） |

### 5.2 为什么要把它塞进父审提示词（这是判定质量的刀口）

盲父审（trae / workbuddy / doubao / ollama，以及 `canRead:false` 的 deepseek）读不到本仓库。
它过去只有两条路：回「请提供文件」（等于没投票），或凭印象认可（等于放水）。
地图补的是**结构**不是代码 —— 判据因此能落成一句可执行的话：
「子会话动了高依赖（←10 以上）的文件却一句影响面都没交代 = 判 REVISE 的理由之一」。

有 Read 权的通道（codebuddy / qoder）**不给地图**：它自己读得到，塞进去只是挤占上下文。

### 5.3 两处陷阱（踩过，别再踩）

- `atwo fanout …` 不加 `--force-should` 会被 should 判「自己干」直接 exit 0，看起来像跑完了其实没派活。
- `--json` 必须放在动词之后：`atwo --json map` 会报「不认识的动词：--json」。

### 5.4 第二批：Greptile 跨文件影响（已完成，2026-11-30 02:0x）

`lib/impact.mjs`。前面所有检查都是「本文件自己站得住吗」，没有一条回答「别人会不会被我弄坏」。

| 档 | 判据 | 说明 |
|---|---|---|
| BREAKING | 调用方 import 的名字在改动后**不存在了** | 不需要模型：跑起来就炸。exit 4 |
| WARN | 名字还在，但参数个数变了 | 可能还能跑，也可能静默算错 |
| INFO | 新增导出 | 对调用方无风险，但该被知道 |

- 接口：`exportsOf / paramCounts / importsOf / impactOf(cwd,{base,only})` → `formatImpact`（每条都带「文件:行」）。
- 接入闸门：`gate` 新增 `impact` 步（syntax 之后）—— 现在 10 绿 / 3 跳过 / 约 25s。实测抓到过真 WARN：`owta/lib/evolve.mjs` 的 `buildMutatePrompt` 参数 5 → 6，调用方 `owta/evolve.mjs:13`。
- 红路径有真跑证据：`test/impact_cli.test.mjs` 在 fixture 里把 `fmt` 改名 `format`，断言 `atwo impact` **exit 4** 且输出点名 `use.mjs:1`（8/0）；`.atw/proofs.jsonl` 有对应记录。
- 踩过的坑：closure 步会把**注释里的** `export … from './x'` 当成真 import，报「闭包缺 lib/x」—— 注释里别写像 import 的句子。

### 5.5 第三批：spec-kit 条款追溯（已完成，`atwo dod`）

spec-kit 值钱的不是「先写 spec」，是那条宪法式强制：**每条条款要么被机械核验、要么明确分诊给人**，不许有第三条路「我觉得我检查过了」。这一晚修的 6 个缺陷全是第三条路的产物。

- `lib/spec-check.mjs`：从 `.atw/definition-of-done.md` 抽 `- [ ]` 条款，id = 文本指纹（顺序变了不丢映射，改字就要重新认领）。
- 映射表 `.atw/spec/dod-map.json`，每条的 `by` 只能是 `cmd`（真跑，退出 0 才算）/ `human`（只能人判，**不算绿，单列「待人」**）/ `na`（必须给理由，没理由判红）。
- 当前真实状态：**20 条 · 机械核验 2 · 待人 17 · 不适用 1 · 没认领 0**。那 17 条待人是诚实的：全量 `node test/all.mjs` 跑不起来、变异测试没做过一次、命名与安全评审要人判。
- 为什么不进闸门：两条机械条款里有一条就是「跑一遍闸门」—— 放进闸门就是递归。所以它是收工前手动跑的一步。
- 命名坑：`atwo spec <动词>` 早就是「打这个动词的完整规格」的入口，被占了，所以叫 `atwo dod`。

### 5.6 还没吃进来的

1. **Bugbot 内联评论** —— 结论落成 PR 行内评论；本地无 PR 环境，只能先在 `atwo scope` 上做离线版，价值最低，排最后。
2. **Greptile 剩下的那一半：语义影响面** —— 现在只会判「导入的符号没了/参数个数变了」，判不出「改了行为但签名没变，调用方会静默算错」。后者要么靠测试，要么靠模型，不能靠文本。「
