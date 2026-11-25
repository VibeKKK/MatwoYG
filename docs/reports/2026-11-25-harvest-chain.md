# 跨引擎链路第一次通 + harvest 收错世界

2026-11-25 11:46–12:20 · rank2 `dsh-work-replace`

## 一句话

`owta harvest` → `atwo dispatch --ingest` 这条「世界出货 → 适配层读」的链**第一次真跑通**，同时抓出 `owta harvest <目录>` 一直静默忽略目录参数（收的永远是 `OWTA_ROOT` 或仓库里的 `owta/`）。

## 一、harvest 的静默错位（真 bug）

现象：`node owta/owta.mjs harvest D:/tmp-flaky/owta-det-20x50-b` 打印 8 份产物、清单落在 `D:\ai project\ai team work\owta\out\MANIFEST.json` ——**收的是仓库里的 owta 世界，不是参数给的那个**。

根因（`owta/owta.mjs:41`）：

```js
const WORLD = process.env.OWTA_ROOT ? path.resolve(process.env.OWTA_ROOT) : HERE;
```

位置参数从来没被读过。更糟的是它**能被当成 round 用**：`const round = Number(flags.round || positional[1] || 0) || 0` —— `Number('D:/tmp-...')` 是 `NaN`，`NaN || 0` 是 `0`，所以屏幕上一屏正常产物，没人看得出读错了世界。

为什么这类 bug 危险：**它不是崩溃，是错答案**。屏幕上「8 份产物 · 产出率 0」每条字段都合法，只是描述的不是你要的那个世界。同类事故在本仓已经出现过一次（`run-world.mjs` 只认 `--root` 不认 `OWTA_ROOT`，两次实验写进了旧世界）。

修法（只动 harvest 分支，不改全局 `WORLD`）：

1. 位置参数与 `--root` 都当候选，**只认真的有 `<dir>/o/` 的目录**才当世界根（不会把 `owta read <path>` 的路径参数误判成世界）；
2. 认出来之后，`readHistory` / `readReads` / `worldRoot` / `writeManifest` 全部换用这个根；
3. 把「收的是哪个世界」写进清单路径（输出末行已有 `清单：<世界>/out/MANIFEST.json`）—— 命令必须说出它读了谁。

修后同一命令：`产物 · 第 0 轮 · 70 份（有用 0）· 产出率 0`，清单落在 `D:\tmp-flaky\owta-det-20x50-b\out\MANIFEST.json`。

测试 `owta/test/harvest_root.test.mjs` **4/4**（位置参数生效 / `--root` 等价 / 不存在目录不崩 / 源码守卫不许再回到只认 `WORLD`）。

> 顺带抓到我自己一处记忆错：第一版断言写 `m.products.length`，真字段是 `m.entries` —— 测试红了才发现。**断言字段名也属于「凭记忆写代码」**。

## 二、链路第一次通（真跑读数）

```
owta harvest D:/tmp-flaky/owta-det-20x50-b        → 70 份产物出土（写出过、≥24 字节、引用核得过）
atwo dispatch --ingest D:/tmp-flaky/owta-det-20x50-b --json
  → units 82（product 70 + observed 12）
  → outcomes { unread: 70, observed: 12 }
  → exit 4（跑成了，结论是红）
```

两条 gap（适配层自己写出来的，不是我填的）：

```
没有记录 seed —— 这个世界的分布不可重算（owta 支持 --seed，但没落盘）
70 份产物，没有一份『有用』（引用核得过且被别人读过）—— 世界在写，没人读
```

这两条恰好是昨晚诊断的原话。**适配层第一次读一个真世界，独立复现了同一个结论** —— 这是它作为「转述层」第一次有用的证据（此前 26 条测试全是 tmpdir fixture，一条真产物都没读过）。

### 为什么 70 份全是 `unread`

`land/` 下的文件是产物（2026-11-25 放开的判据：地是个体唯一能写字的地方），但 `useful` 还要求「被别人读过」。这个世界的 12 条 read 全在读 `ledger/history.log`，没有任何人读过任何产物 —— 账本比产物信息量大，世界自己选的。

所以 `unread` 不是 bug，是激励设计的读数：**世界里只有账本在流通**。

### seed gap 是旧世界的遗产

seed 落盘是 2026-11-24 才加的（`<root>/.swarm/seed.json`），`owta-det-20x50-b` 建于那之前。新世界不该再有这条 gap —— 但它留着恰好证明适配层读的是现场，不是模板。

## 三、这条链还缺什么（诚实口径）

| 环节 | 状态 |
|---|---|
| 世界出货（harvest） | ✓ 通，且修掉了收错世界 |
| 适配层读（ingest） | ✓ 通，第一次读真产物 |
| 适配层往上提交（submit/receipt） | ✓ 有回执（2026-11-25 早） |
| 产物能否被 atwo 验收（accept 五层） | ✗ **没试** —— owta 产物是散文 markdown，`accept` 面向 `.mjs` 源文件，五层里 shape/syntax/exports 全不适用 |
| 有人读（useful） | ✗ 世界里 0 次 |

结论：**链路两端都通了，中间「这份散文产物算不算数」没有判据** —— 这正是适配层 `challenge` 存在的理由（它会对 prose-only 直接拒，并说明为什么）。它不该在这里发明一个「markdown 也算通过」的宽松判据。

## 复跑命令

```bash
cd "/d/ai project/ai team work"
node owta/owta.mjs harvest D:/tmp-flaky/owta-det-20x50-b
node atwo.mjs dispatch --ingest D:/tmp-flaky/owta-det-20x50-b --json
node --test owta/test/harvest_root.test.mjs
```