# 参与 Atwo

先读 [KNOWN-LIMITS.md](KNOWN-LIMITS.md)。它写的是这套东西做不到什么——比 README 更有用。

## 本地跑起来

```bash
git clone https://github.com/VibeKKK/Atwo_Ai.git && cd Atwo_Ai
node atwo.mjs                 # 看到这台机器现在能跑什么
node atwo.mjs gate --no-tests # 结构闸门（约 20–40 秒）
node test/all.mjs --quiet     # 全量测试（约 3–4 分钟）
```

需要 node >= 20.11。没有 npm 依赖，不需要 `npm install`。

## 测试有两种「不是通过」

`node test/all.mjs` 会把用例报成三种结果，而不是两种：

| 结果 | 含义 | 该做什么 |
|---|---|---|
| 通过 | 真跑了，真过了 | 无事 |
| 失败 | 真跑了，真的不对 | 修代码，或证明是测试写错了 |
| **没验** | 缺前提，没跑 | 补 `_external/` 语料，或别声称它过 |

`没验` 存在是因为仓库里有 32 个测试要给第三方源码做标定（`_external/` 刻意不入库，
体积大且带别人的许可证）。`--strict` 或 `ATWO_TEST_STRICT=1` 会强制全跑。
**不要在 PR 里把 `没验` 说成「测试全过」**——它是「我不知道」，不是「好的」。

## 提 PR 前

1. `node atwo.mjs gate --no-tests` 必须绿（closure / truth-authority / syntax / exports / 契约 / vm-smoke / pollution）。
2. 改了判据、评分尺、真值定义 → 在 `docs/decisions/YYYY-MM-DD-<主题>.md` 写一份：现象 / 根因 / 改了什么 / 怎么验的 / 还没做什么。
3. 只 `git add` 你自己的文件。**永远不要 `git add -A`** —— 这个仓库常有后台任务在写
   `dispatch/`、`memory/`，一锅端等于替别人签字。
4. 提交信息写清「为什么」，不只是「改了什么」。

## 代码约定

- **三态优先于二元**：一个检查要么给出「过 / 不过 / 我不知道」，不要用 0 冒充「没问题」。
- **不许静默成功**：失败必须有自己的退出码（2 用法 / 3 缺前提 / 4 判不过 / 5 通道不可用 / 6 内部错），并给可照抄的下一步。
- **判据与文案分开**：机器读退出码，人读理由。不要把判断塞进一句中文里。
- **引用要可核**：任何「文件:行」都要能在当前仓库里落地，落不了地就降级成「没结论」。
- 中文注释、英文标识符。注释写「为什么这么写」，不写「这行在做什么」。

## 找活

`node atwo.mjs status` 是当前任务台；`node atwo.mjs dev list` 是全部 51 个动词。
`docs/decisions/` 里每份文档末尾的「还没做」就是待办清单。
