# 2026-12-08 · 首次公开 CI 第三轮：三个红文件各是不同病

首次把仓库公开后，默认分支 CI 连红三次。这一条记录第三轮（run 47993223057，head cb511e0）四个红文件
各自的原因与改法 —— 结论是：**没有一个是「代码逻辑坏了」，三个是「环境差异」，一个是真 bug。**

## 现象（逐 job 读日志，不是看汇总）

| 文件 | test(20) | test(22) | test(24) |
| --- | --- | --- | --- |
| error_codes | 绿 | 红 | 红 |
| manifest | 绿 | 红 | 红 |
| fanout_hetero | 红 | 红 | 红 |
| fanout_review_lane | 红（90s） | 红（90s） | 红（90s） |
| regress_live | 红 | 绿 | 绿 |

结构闸门（closure / syntax / exports / 契约 v3 / vm-smoke / pollution）在三个 Node 版本上全绿。

## 四个原因

### 1. error_codes + manifest：Linux 管道 + process.exit 把 JSON 尾巴截了

`test/error_codes.test.mjs:57` 报 `SyntaxError: Expected ',' or ']' after array element in JSON at position 124086`。

`atwo.mjs` 出口原来是 `realWrite(JSON.stringify(RESULT, null, 2) + newline); process.exit(...)`。
在 Linux 上 stdout 是**管道**时 `write` 是异步的，紧接着 `process.exit` 会把还没冲出去的尾巴截掉：
146176 字节的输出只发出 124086 就被砍断。写文件（`>`）或 Windows 管道（同步写）不复现，所以本机一直绿。

改法：`writeAllSync(str)` 用 `fs.writeSync(1, ...)` 循环写完，失败再退回 `realWrite`。

**但只同步写一次还不够（第二轮 CI 实测）**：Node 在 Linux 上会把管道 fd 设成非阻塞，写满 64KB 管道缓冲后
`fs.writeSync` 直接抛 `EAGAIN`。第一版把这些字节退回 `realWrite` 异步写，于是又截在**恰好 65536 字节**。
最终的写法是「满了就等一会再写」：

```js
function writeAllSync(str) {
  const buf = Buffer.from(String(str), "utf8");
  const deadline = Date.now() + 20000;
  let off = 0;
  while (off < buf.length) {
    try { off += fs.writeSync(1, buf, off, buf.length - off); }
    catch (e) {
      if (e && (e.code === "EAGAIN" || e.code === "EWOULDBLOCK")) {
        if (Date.now() > deadline) return false;
        try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5); } catch {}
        continue;
      }
      return false;
    }
  }
  return true;
}
```

回归用例 `test/atwo_write_flush.test.mjs` 用 `/bin/sh -c "node atwo.mjs manifest --json | (sleep 2; cat)"`
制造「读者先不读」的场面（Windows 管道是同步写，复现不出来，明确 skip）。已验证：换回旧实现该用例必红。

### 2. fanout_review_lane：一次 GUI 拉起就等 90 秒，正好顶爆单测 90 秒上限

`lib/lane-boot.mjs:36` 的 `ATWO_BOOT_WAIT_MS` 默认 90000。用例会碰真通道拉起，于是整文件 93 秒。
改法：文件顶部把这个**既有**旋钮设成 2000（不是新发明一个旋钮；中途加过 `ATWO_GUI_BOOT_MS`，发现重复已回退）。

### 3. fanout_hetero：换人链的空链没人记账（真 bug，产品代码）

用例断言「显式写错 `--review-lane` 时，那个错名字必须留在留痕里」，CI 上实得 `[]`。

根因在 `lib/fanout-run.mjs`：「异源没给票 → 退回主力」那条分支只写 `reviewWanted` / `reviewFallback`，
没往 `reviewFallbacks` 数组里记。本机有通道时有别的分支填数组，看不出来；CI 一条异源都没有，链是空的，
于是读产物的人看不出「这里发生过一次换人」。改法是补一条 `reviewFallbacks.push({ from, to: homo, tried: [] })`。

### 4. regress_live：Node 20 起不来历史树，被记成了「判据红」

驱动器用 `git worktree` 把**历史 commit 的树**导出来跑候选测试。那些旧树的 `atwo.mjs` 静态 import 了 `node:sqlite`
（Node 22.5 才有）→ Node 20 上连 `state` 都起不来，于是 good 树也红，结论写成 `good-also-red —— 好版本上也红`。

这不是「补丁没生效」，是**环境前置失败**。改法两条：
- 驱动器（`exp/regress/run.mjs`）：catch 里同时捞 stdout 与 stderr（只看 stdout 会漏，第一版就踩了），
  命中 `No such built-in module|ERR_UNKNOWN_BUILTIN_MODULE|Cannot find module 'node:` → 打印 `前置：…` 并 **exit 3**。
- 用例（`test/regress_live.test.mjs`）：收到 exit 3 + `前置` 就记一行「没验」并跳过该靶子；全部跳过时额外打
  「本文件这次全部 N 个靶子都没验」，不许悄悄算通过。

## 验收（真跑）

| 文件 | 结果 |
| --- | --- |
| test/error_codes.test.mjs（WSL node22 / Linux） | 18 通过 / 0 失败 |
| test/manifest.test.mjs（WSL node22 / Linux） | 28 通过 / 0 失败 |
| test/fanout_hetero.test.mjs（WSL node22 / Linux） | 10 通过 / 0 失败（修前 9/1） |
| test/fanout_review_lane.test.mjs（WSL node22） | 5 通过 / 0 失败，4.6s（原 93s） |
| test/regress_live.test.mjs（Windows node24） | 20 通过 / 0 失败 |
| test/regress_live.test.mjs（Windows node20.19） | 全部靶子「没验」（历史树要 ≥22.5），0 失败 |

## 还没做

- 三个 Node 版本的真绿要等下一次 Actions 跑完才算数（本条记录写于 push 之前）。
- 「无通道」「Node 版本不够」这两类前提，长期应登记进 `test/all.mjs` 的 `PREREQ` 三态，而不是每个用例各写一遍。