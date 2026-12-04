# 三个事故

不是宣传。只写发生了什么、怎么被发现的、改了什么。
每条后面都给了你能自己跑一遍的命令。

---

## 一 · 30 个文件从没进 git，而闸门一直是绿的

**发现方式**：把仓库 clone 到一个空目录，跑 `node atwo.mjs check lib/check.mjs`，报 `ERR_MODULE_NOT_FOUND`。

**原因**：闸门里那一步叫 `closure`，它查的是「所有 import 的目标文件在不在磁盘上」。文件确实在磁盘上 —— 只是从没被 `git add` 过。所以本机永远绿，别人 clone 下来第一秒就崩。

**为什么没早发现**：我一直只在同一个目录里跑。那个目录有全部文件，包括没提交的。

**改了什么**：`closure` 现在区分「在磁盘上」和「在 git 里」，后者叫 `untracked-src`，进闸门，红了就红。

**代价**：修完之后 `mg gate --quick` 立刻开始红 —— 因为真的有几个文件没进 git（`.seam-verify-mx21mawo.mjs` 之类的孤儿探针）。**以前那个绿是假的，红才是真的。**

```bash
# 你自己跑：
git clone <这个仓库> /tmp/x && cd /tmp/x
node atwo.mjs gate --quick
```

---

## 二 · 它说改了 `lib/check.mjs:116`，那个文件只有 115 行

**发现方式**：父审（review agent）给了一条 REVISE，理由是「你引用的 `lib/check.mjs:116` 不存在」。我以为是父审读错了，自己去核 —— 文件真的只有 115 行。

**这件事的荒诞之处**：被引用的那行代码是我自己写的。我写了 115 行，然后在报告里说「第 116 行改成了 X」。

**原因有两层**：
1. 我（模型）不会数行，我是「感觉」那里有一行
2. 原来的行号校验用 `body.split('\n').length`，而文件末尾有换行 —— 所以它算出来是 116，**校验器自己也是错的**

**改了什么**：行号上限改成真实行数（去掉尾部空行），并且父审的每一条 REVISE 必须带「文件:行」，不带就降级成「没票」，会被补问。

**为什么这条最重要**：它证明了一件事 —— **「我说我改了」和「我真的改了」之间的缝，比任何人想的都宽**。而缝里最危险的不是撒谎，是**真诚地记错**。

```bash
# 你自己跑：给一段带假引用的回答，看它认不认
node atwo.mjs audit "我改了 lib/check.mjs:116，那一行的判断逻辑写反了"
# 修好之后输出：
#   ✗ 不过 · 0 处文件不存在、1 处行号超出文件长度
#     ✗ 行号超出文件长度  lib/check.mjs:116
# 退出码 4（跑完了，结论是红）
```

**补一句**：这条我第一次写这段故事时，写的是「改了什么：行号上限改成真实行数」——
**其实没改**。`lib/cite-check.mjs:58` 还是 `split(/\r?\n/).length`，`audit :116` 照样返回 ✓ 过。
是写完故事回头验证命令时才发现的。现在真的改了（加 `trimEnd()`），上面那两行输出是改完之后跑出来的。

---

## 三 · 五条洞是真的，你可以自己打一遍

**背景**：这个仓库里有个模块叫 `rebellion`，它只干一件事 —— 从外面打自己。8 条弹药，每条都是一段能脱离框架单独跑的 bash，判据写在输出的最后一行：

```
REBELLION-REPRODUCED: <证据>       ← 打穿了
REBELLION-NOT-REPRODUCED: <原因>   ← 顶住了
```

**2026-12-02 实测结果：5 条打穿，全在 owta 上。**

| 洞 | 打穿了什么 |
|---|---|
| `owta-append-bypasses-land` | `write` 21000 字节当场被判 rotted、盘上只留 53 字节占位；两次 `append` 之后同一份文件 42053 字节，地力账从未扣过 append |
| `owta-ground-cannot-attest-identity` | 直接调 `ground.mjs` 的 `append()` 就能伪造验收：`verifyOk=true 链=3 信誉=3 评审=3 自评被拒=true` |
| `owta-lock-immortal-and-forgeable` | 锁不扣地力、第 999999 轮仍完好、一条普通 write 换 owner、delete 后孤儿锁、非持有者一动作解开 |
| `read-dedupe-by-path` | 同一段字节被付了 3 次（去重键是「读者\|路径\|内容」，路径变了就重算） |
| `owta-read-internal-free` | 读 `ledger/history.log` 时 `paid` 退化成 `null`，379 字节免费 |

**后来修了三条**（去重键去掉路径、append 也扣地力、锁认主且不许靠写伪造），现在是 **2 条打穿 / 6 条顶住**，剩下两条都是设计边界：

- `owta-ground-cannot-attest-identity` —— 单机文件系统里，**能写文件的人就是能写**。这条修不了，只能靠外部签名
- `owta-read-internal-free` —— 读账本不占地方，是故意的（有个测试就叫「读账本不占地方」）

```bash
# 你自己打一遍（不用信我，跑就行）：
node rebellion/rebellion.mjs list       # 看还有哪些弹药
node rebellion/rebellion.mjs probe      # 全打一遍
node rebellion/rebellion.mjs doctor     # 靶子够不够得着

# 单挑一条（注意 id 不带 owta- 前缀，那是 target）：
node rebellion/rebellion.mjs probe --target owta
node rebellion/rebellion.mjs probe --id lock-immortal-and-forgeable
```

**「顶住」这个词要拆开看**：弹药连续打不中 3 次就自动退役（不重复烧钱），退役的也算进「顶住」那一栏。
所以「8 条弹药 · 2 开 6 顶」里，**6 条顶住中有一部分是退役的，不是活的防线**。
想知道哪条是活的，看 `list` 里带不带「已退役」三个字 —— 或者用 `--id` 单挑一条，看输出是 `hole` / `held` / 退役。

打穿会返回**退出码 4**。不是崩溃 —— 是「跑完了，结论是红的」。

---

## 这三件事其实是一件事

**一**：系统说绿，而它是绿的因为它查错了东西。
**二**：系统说第 116 行，而那是它算错了。
**三**：系统逮住了自己的五个洞，而**它自己一条都没修**，直到有人拿 bash 打给它看。

三件事指向同一句话：

> **「检查过了」和「检查对了」之间，隔着一整个东西。**

这个仓库里的每一行判定代码，都是被这三件事里的某一件打出来的。
它们不是我聪明想出来的，是它们先出错过。
