# 从同类多 agent 项目抄什么（2026-11-18）

## 一、许可证分档（决定能不能直接搬代码）

| 许可证 | 能做什么 | 代表项目 |
|---|---|---|
| MIT / Apache-2.0 | 拷代码、改、商用，保留版权声明与许可证文本；Apache-2.0 额外带专利授权，改过的文件要标注 | LangGraph、CrewAI、AutoGen、promptfoo、Temporal、OpenAI Agents SDK（以各自 LICENSE 文件为准） |
| GPL / AGPL | 分发即须开源；AGPL 连网络服务都算。要商业化就绕开 | 少数自托管平台 |
| 无 LICENSE 文件 | 默认「保留所有权利」，不能抄 | 大量个人仓库 |

核对方式：`npm view <pkg> license`、`pip show <pkg> | grep -i license`、直接读仓库根 `LICENSE`。**没文件的当不能抄。**

## 二、值得抄的六样（抄设计不抄代码）

| 抄什么 | 从哪抄 | atwo 缺什么 |
|---|---|---|
| 图状态机 + checkpointing（每节点后落快照、可中断恢复） | LangGraph | 420~480s 卡住只能整批重跑 |
| 断言 DSL（contains / regex / javascript / llm-rubric 组合） | promptfoo | `eval/tasks.json` 判据是硬编码函数，加题要写代码 |
| 输出 schema 校验（强约束模型输出） | CrewAI（pydantic） | 契约 JSON 靠 `unwrapEnvelope` 手剥，无 schema 声明 |
| handoff 机制（agent 间显式转交控制权） | OpenAI Agents SDK / Swarm | 换路是隐式 failover，无显式交接语义 |
| 幂等键 + 活动重试（workflowId + activityId） | Temporal | `memory/log.jsonl` 重跑会重复记账，无法去重 |
| 遥测字段规范（`gen_ai.system` / `gen_ai.usage.input_tokens` / `gen_ai.response.finish_reasons`） | OpenTelemetry GenAI semconv | `log.jsonl` 字段是自造的，别人读不懂 |

## 三、抄的边界（会咬人的三处）

1. AGPL 传染：抄进来一个 AGPL 模块，整项目对外提供服务都要开源。
2. 提示词库也有版权：多为 CC-BY（要署名）或 CC-BY-NC（不能商用），抄 prompt 比抄代码更容易踩。
3. 商标与命名：抄架构可以，别抄名字与 logo。

## 四、工程判断：不要 copy-paste

同类项目基本是 Python + async 生态，atwo 是 Node + CLI + 子进程。直接搬会水土不服（LangGraph 的 checkpointer 绑了自己的 channel 抽象）。正确做法是抄**不变量与接口形状**，自己实现 20~40 行。

## 五、建议顺序（各 1–2 天）

1. **checkpoint（最高价值）**：每个片完成后把 `{runId, chunkIndex, output, verdict}` 原子写到 `.atwo/fanout/<runId>/chk/<i>.json`；`atwo go` 启动时遇同 runId 已有 chk 就跳过已完成片。直接消灭「卡 480 秒全部作废」。
2. **断言 DSL**：`eval/tasks.json` 判据从函数改声明式（`{"kind":"contains","value":...}` / `{"kind":"regex"}` / `{"kind":"cmd","value":"node --check"}`）。
3. **遥测字段对齐 OTel GenAI**：`log.jsonl` 改用 `gen_ai.*` 命名，保留自有的 `points`/`multiplier` 扩展字段。最便宜，收益是别人能读你的账本。

## 待办

- [ ] `.atwo/fanout/<runId>/chk/` 原子写 + 启动跳过（checkpoint）
- [ ] `eval/tasks.json` 改声明式判据 + 解析器
- [ ] `memory/log.jsonl` 字段对齐 OTel GenAI semconv（保留扩展字段）
