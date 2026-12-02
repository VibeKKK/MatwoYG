# 工程：timers 复刻（undici lib/util/timers.js，425 行）
# 规格只写「判官要求什么」，不写怎么实现 —— 实现方式留给子会话，接口留给账本。
#
# 判官：_external/undici/test/timers.js（14 条，别人写的）
# 量法：node exp/timers/harness.mjs --impl exp/timers/timers.mjs
# 底线：参考实现 14/14，空壳 0/14。候选必须显著高于 0 才算有实现，且不许改判官。

- timers | exp/timers/timers.mjs | 低分辨率定时器：≤1e3ms 走原生，>1e3ms 走 500ms 粒度的 FastTimer | exports: setTimeout,clearTimeout

## 判官要求（从 14 条测试反推，逐条对应）
- 导出 `setTimeout` / `clearTimeout` 两个函数，且 `typeof === 'function'`
- `setTimeout(fn, delay)` 在 `delay <= 1e3` 时返回**原生 NodeJS.Timeout**（测试会检查 instanceof）
- `delay > 1e3` 时返回 `FastTimer` 实例（有自己的类，不是原生 Timeout）
- FastTimer 在创建后短时间内会有 `_idleStart` 值（不能一直是 -1）
- 被 `clearTimeout` 掉的 FastTimer 要把 `_idleStart` 重置为 **-1**
- FastTimer 能被 clear，也能被 `refresh()` 重新计时
- `refresh()` 对 `timeout < TICK_MS` 与 `> TICK_MS` 都要正确
- 对 timeout 大于 TICK_MS 的 FastTimer 再 refresh 也要正确
- FastTimer 的计时只按 **TICK_MS（500ms）** 的整数倍递增（测试会 tick 1000ms 验证没有多跳）
- 触发时刻的可接受误差：**不早于 1ms，不晚于 +700ms**（ACCEPTABLE_DELTA）

## 已知约束
- 判官用 `@sinonjs/fake-timers` 接管全局定时器；实现里必须用 `setInterval`/`setTimeout` 这类**同一份全局表**，不能自己持有一份独立时钟，否则 fake-timers 接管不到
- 判官的 tick 是 1ms 一次（`for (i<duration) clock.tick(1)`），所以 500ms 粒度逻辑必须能在 1ms 步进下正确累计
- 本机没有 npm，`node_modules` 从 `_external/undici` 借；不许新增依赖
- 不许改 `_external/undici/test/timers.js`，也不许在实现里 export 测试专用的后门
