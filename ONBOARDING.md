# MG 十分钟上手

MG 是一台验收机。它不信「我做完了」，它要一张别人能重放的证据。

下面五步，从看到现在什么状态，到派活给 AI、验它交的活。全部在本目录下执行。

## 0 · 先看现在什么状态

```
mg status
```

Windows 用 `mg.cmd status`，Git Bash / Linux / Mac 用 `sh ./mg status`。

输出五块：闸门 / 进化 / 攻防 / 堆积 / 该处理的。**只看最后一块就够了**——它直接告诉你下一步该做什么。

## 1 · 验一个文件

```
mg check lib/check.mjs
```

三种结果：

- `✓ 文件 · 过` —— 形状、语法、约定都过
- `✗ …缺口：…` —— 它说缺什么，照着改
- `目录（认不出）` —— 它不猜，你也别指望它猜

要机读结果加 `--json`。

## 2 · 验整个仓库

```
mg gate --quick
```

1 秒。查三件：新源码进 git 了没、动过的文件语法通不通、有多少未提交。

要全量（含 200 个测试，约 5 分钟）：

```
mg gate
```

## 3 · 派活给 AI

先看哪条通道是活的：

```
mg doctor
```

再派：

```
mg fanout "把 README 的安装段改成三步" --parts 2 --lanes codebuddy
```

- `--parts` 几路并行
- `--lanes` 用哪条通道（填 doctor 里 up 的那条）
- 产物落在 `.atw/fanout/<时间>/`

## 4 · 看它自己有没有洞

```
mg attack list      # 有几条弹药、哪些还开着
mg attack probe     # 全打一遍，几秒到半分钟
```

打穿了会说清哪条、在哪、怎么用 bash 重放。

## 卡住时

| 现象 | 原因 | 怎么办 |
|---|---|---|
| `mg: command not found` | 没加进 PATH | `sh ./mg status` |
| `mg status` 报 SyntaxError | 用了 `node mg` | 别加 node，mg 是 shell 脚本 |
| `mg doctor` 通道全 down | 客户端没开 | 开 CodeBuddy / Trae，或换 `ollama` |
| `mg gate` 红在 tests | 有测试真红了 | 看 detail 点名的文件，单独跑那一个 |
| 闸门绿但你心里没底 | 有步骤被跳过 | `mg status` 会列出哪几步没验 |

## 一句话

MG 不让你更快。它让你**说不出「做完了」，除非真做完了**。
