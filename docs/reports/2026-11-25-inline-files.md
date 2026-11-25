# 没有 Read 权的通道，怎么产出可核的产物

> 2026-11-25 · 真跑读数全在此文。改 5 个文件：`lib/fanout.mjs` `lib/fanout-run.mjs` `lib/pregate.mjs` `assay/tests.mjs` `test/falsify_anchor.test.mjs`，新增 `test/inline_files.test.mjs`。

## 一、要解决的问题

冷启动第 8 步一直走不通：`ollama` 与三个 GUI 通道 `canRead: false`，它们物理上看不到本仓库的文件。而机械闸门要求产物的 EVIDENCE 里有「文件:行」——于是出现一个闭环死结：

```
没有 Read 权 → 编行号 → 被机械闸门判死 或 父审无法核对 → 降级 unrevd → 拿不到一条可核结论
```

2026-11-25 上午真跑 workbuddy 当父审，它给出的原话是：**「没有任何引文被内联，无法核对：第 23 行原文没有出现在本次审查上下文中，且该产物来自 ollama 本地小模型低可信通道，证据必须更硬才能放行。」**

这句话判的是对的，但它被判成 `unrevd` —— 因为父审理由里没有「文件:行」格式。**通道可用，卡在格式。**

## 二、修法：把「读文件」这件事交给有权限的一方

判据：**判断归子会话，读文件归能读的人。** 新增 `--inline-files a.mjs,b.mjs`：

| 位置 | 改动 |
|---|---|
| `lib/fanout.mjs:24 inlineFiles(paths, opts)` | 读文件成 `{files:[{path,text}], truncated, chars}`，`cap` 默认 12000 字符；读不到进 `truncated` 不抛错 |
| `lib/fanout.mjs:41 buildChildPrompt(..., files)` | 内联时追加「## 这几个文件已经替你读出来了（左列就是真实行号）」，逐行 `String(i+1).padStart(5) + ' \| '` |
| `lib/fanout-run.mjs:186 inlinePack` | `runFanoutInner` 开头只读一次，所有子会话共用同一份 |
| `lib/fanout-run.mjs:190 singleInline` | 只内联一份文件时记住那条路径（不是猜，是调用方给的） |
| `lib/fanout-run.mjs:442 collectRefs(slice, { cwd, singleFile })` | 父审的引文收集器认「第 N 行」 |
| `lib/pregate.mjs:139 collectRefs(...singleFile)` | 单一内联文件时，`/第\s*(\d{1,6})\s*行/` 也映射到那份文件 |
| `lib/fanout-run.mjs:493 requireCitation` | 父审说「第 16 行」时补成「（引用 lib/redloop.mjs:16）」再落地核对，**原话照旧留在 reason 里** |

三个判据的共同理由只有一句：**可核性取决于「有没有唯一所指」，不取决于写法格式。** 只内联一份文件时「第 16 行」没有第二个文件可混淆。

## 三、中途抓到的两个 8B 毛病（都是真的）

### 1. 照抄提示词里的格式示范

第一版提示词写「引用时写成 路径:行号」。8B 交回来的 EVIDENCE 是：

```
EVIDENCE:
路径:行号 --inline-files lib/redloop.mjs 16
```

**它答对了 `MAX_ROUNDS = 3`，但把示范文字原样抄进了证据。** 这是同类第 N 次（此前是抄 `<结论，一到三行>` 占位符）。

处理：① 提示词不再给带引号的占位符，改成「写『第 16 行』这样的说法即可」；② `ECHO_MARKS` 加 `'路径:行号'` `'--inline-files'` `'真实行号'`，照抄即判死。

### 2. `collectRefs` 只认 `file:line`，不认「第 N 行」

即使子会话正确写出「第 16 行」，父审的 `refsText` 仍是空 —— 因为收集器用 `REF` 正则只抓 `文件:行`。**三道闸门里有两道在用不同的「引文」定义。**

## 四、真跑验证（前后对比）

命令（同一条）：

```
node atwo.mjs fanout "读下面这份文件，说出 MAX_ROUNDS 的值，并说明它为什么要有上限" \
  --parts 2 --lanes ollama --review-lane workbuddy --inline-files lib/redloop.mjs --follow --force-should
```

| 阶段 | 结果 | 父审原话 |
|---|---|---|
| 改之前 | 2 路全 `unrevd`，汇总 `unreviewed` | 「没有任何引文被内联，无法核对」 |
| 只加内联（提示词还在示范占位符） | 机械闸门判死 1 路 | — |
| 修提示词 + 单一文件行号映射后 | **2 路都拿到 `REVISE`（不是 unrevd）** | 「值与第16行原文逐字相符可核对，但任务还要求说明为什么要有上限，ANSWER 完全没答这一半。」 |

这一次父审**真的看到了内联原文并逐字核对**，而且判的是实质问题（8B 只答了一半）。这是整条链第一次跑通「无 Read 权通道 → 可核产物 → 父审出真票」。

## 五、测试

- 新建 `test/inline_files.test.mjs` **8/8**：读原文与行号 / 读不到进 truncated / 超限截断 / 提示词左列格式 / 单一文件认「第 N 行」/ 没给 singleFile 不猜 / 照抄残片判死 / 源码守卫四处接线
- `test/falsify_anchor.test.mjs` **8/8**：其中「fileAnchor 缺省关」那条夹具太短撞上 `stubAnswer`（去掉序号标点只剩 11 字），加长夹具后恢复 —— **夹具短会被另一条判据误伤，与本次改动无关**
- `test/pregate_attribution.test.mjs` 1/1 · `test/fanout_homogeneous.test.mjs` 1/1 · `test/verdict_landed.test.mjs` 5/5

## 六、诚实边界

1. **这只解开了「格式」那一半**。ollama 仍然 `canRead: false`，它的答案质量仍然是 8B 水平（17 字、只答一半）。内联让它**能说出可核的位置**，不能让它变聪明。
2. **父审是 workbuddy（GUI），它会切模型**。同一个 lane 两次调用可能不是同一个脑子 —— 异源互评的可复现性仍然缺一道钉。
3. **`--inline-files` 是手填的**，不是自动找文件。要不要让它自己决定内联哪些文件（比如按任务里的路径自动抽取），下一轮再说 —— 自动抽取会引入新的不可核判断。
