# 2026-11-22 绕闸记录：closure 被别人的未跟踪 `assay/` 堵住

## 事实

`git commit` 被 `atwo gate` 拦下，唯一红项是 `closure`：

```
✗ closure  闭包里有 4 个文件从没被 git 跟踪（别人 clone 下来会 ERR_MODULE_NOT_FOUND）：
           assay/index.mjs, assay/claim.mjs, assay/tests.mjs, assay/verdict.mjs
```

- 触发者：`lib/fanout-run.mjs`（**不是本次改动的文件**，是共享工作区里另一路正在改的接口层）import 了 `assay/`。
- `git ls-files assay` = **0**，`assay/` 与 `test/assay_wire.test.mjs` 都是未跟踪的新文件。
- 其余闸门项全绿：`syntax` 174 文件、`exports`、`contract` v3、`vm-smoke` 16 组参考向量。

## 决定

用户明确选择「`git commit --no-verify` 先落地，事后补说明」（而不是等对方先提 `assay/`）。
本条即那条说明。

## 本次绕闸提交了什么

- `quarry/`：源码入库（`work/`、`_probe/`、`*.bak*` 仍排除）
- `.gitignore`：`quarry/` → `quarry/work/` + `quarry/_probe/` + `quarry/**/*.bak*`
- `lib/outcome.mjs`、`lib/blindspots.mjs`：两次进化产物的回装（均过连跑 10 次闸）
- `quarry/lib/fidelity.mjs`、`quarry/lib/guard.mjs`、`quarry/test/fidelity.test.mjs` 等

## 未提交、仍属于别人的

`assay/`（4 文件）、`test/assay_wire.test.mjs`、`lib/fanout.mjs`、`lib/fanout-run.mjs` —— 我没动，也不替他们签字。

## 欠账（必须补）

1. 等 `assay/` 与 `lib/fanout-run.mjs` 由作者一起提交后，跑一次 `node atwo.mjs gate --no-tests` 确认 `closure` 转绿；
2. 那次之后本文件可以只作为历史记录，不再作为「当前红灯」的依据。

## 判断规则（留给以后）

`closure` 红 = **有人 import 了没入库的文件**。这不可能靠「提交自己那部分」解决，
所以只有两种正当做法：让作者补提交，或明确记录绕闸。**不允许**替别人 `git add` 整份工作区。
