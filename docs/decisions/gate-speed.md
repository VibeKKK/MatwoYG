# 闸门提速：syntax 跨进程缓存 + closure 批量 check-ignore
#
# 背景（2026-12-07 实测，31,706ms 的闸门）：
#   syntax   20,888ms  65.9%   248 个文件各起一个 `node --check` 子进程（84ms/个，其中约 50ms 是进程启动）
#   closure   9,456ms  29.8%   193 个文件挨个 `git check-ignore`（每个 49ms，全是 git 进程启动）
#   其余十步         1,362ms   4.3%
#
# ═══ 第一步：closure 批量 check-ignore（已完成，实测 9,456ms → 202ms）═══
#
# 改动位置：lib/gate.mjs 的 closureTrackedState() 尾部循环
# 原写法：for (const r of rel) { if (run('git',['check-ignore','-q','--',r],cwd,8000).code===0) continue; ... }
# 新写法：一次 `git check-ignore --stdin` 把 193 个路径喂进去，输出被忽略的那几个
#
# 等价的证据（用同一个闭包文件集，两边都跑）：
#   逐个   9,675ms   被忽略 0 个
#   批量      72ms   被忽略 0 个，status=1（= 一个都没被忽略）
# 退出码语义：0=有被忽略的 / 1=一个都没被忽略（正常）/ 其它=批量问失败 → 退回逐个，宁可慢不能漏判
# 完整闸门验证：closure 9,456ms → 202ms，闸门 31,706ms → 22,615ms（−9,091ms）
#
# ═══ 第二步：syntax 跨进程缓存（本次做）═══
#
# 为什么需要在磁盘上再存一份（内存里已经有 SYNTAX_CACHE）：
#   内存缓存只在同一个进程内有效，而闸门每次都是新进程 —— 于是「昨天验过的 240 个没改过的文件」
#   今天还要再验一遍。这跟内存缓存要解决的是同一个问题（同一件事不该做第二遍），只是跨越了进程边界。
#
# 判据没变松：
#   key = node 版本 + 绝对路径 + mtimeMs + size。文件一改、node 一换，缓存立刻失效。
#   这不是「信任上次的结论」，是「文件字节没变、解释器没变，语法结论不可能变」。
#
# 但必须说出来 —— 缓存命中时闸门只真验了 3 个文件，不能说「248 个文件语法通过」就完事：
#   detail 会写成「248 个文件语法通过（3 个本次检查，245 个命中缓存未变）」
#   没命中缓存的那次（首次 / 清过缓存 / 大批文件改动）如实报「248 个文件语法通过」不带括号
#
# 失败一律往「重算」倒：
#   缓存文件不存在 / JSON 坏 / 字段类型不对 → 当空缓存（不是错误，也不判红）
#   写不进去（只读盘、权限）→ 静默跳过，下次重算
#   条目超过 5000 条 → 丢掉最旧的（按插入顺序，不按时间戳，够用）
#   写入用 tmp + rename，进程被杀不会留下半个 JSON
#
# 不改的部分：
#   syntaxOf 的判定（code===0 才算过）、bad/warn 分级（核心目录必红、未跟踪半成品只警告）、
#   「闭包内的文件坏了必须红」这条规则 —— 全部原样，只换「怎么得到 code」。

## 验收

```bash
# 冷跑（清缓存）：应接近 20.9s
rm -f .atw/syntax-cache.json
time node atwo.mjs gate --no-tests          # 期望 syntax ≈ 20.9s，total ≈ 22.6s

# 热跑（缓存命中）：target 应小于 3s
time node atwo.mjs gate --no-tests          # 期望 syntax ≈ 1-2s，total ≈ 3.5s

# 改一个文件后：只有那一个重算
echo '// touch' >> lib/check.mjs
time node atwo.mjs gate --no-tests          # 期望 detail 显示「1 个本次检查，247 个命中缓存未变」

# 语法错必须照样抓得住（缓存的 key 含 mtime，改了就失效）
echo 'export const x = ;' >> lib/check.mjs
node atwo.mjs gate --no-tests               # 期望 syntax 红
git checkout lib/check.mjs
```

## 缓存条目样例（.atw/syntax-cache.json）

```json
{
  "v": 1,
  "node": "v24.21.0",
  "entries": {
    "v24.21.0|D:/ai project/ai team work/lib/gate.mjs|1765206123456|48123": { "code": 0, "out": "" }
  }
}
```
