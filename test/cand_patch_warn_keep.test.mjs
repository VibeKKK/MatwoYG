// 候选判官：回合耗尽不再丢掉副本里的改动（对应 c90f5282）。
//
// 为什么这条能当判官：以前 ask 抛异常（最常见 Max turns 24 exceeded）时 catch 直接 return，
// 而那时子会话往往已经改好了文件 —— 改动跟着副本一起没了，人看到的是「失败」，盘上本该有 patch。
// 语义变成「异常 ≠ 失败，只 ≠ 说完了」。断言钉的是**这个语义在用户可见输出上有没有落地**：
// 有改动要打 ⚠ 并明说「继续验」；没有 warn 时不许冒出这句。
import test from 'node:test'
import assert from 'node:assert/strict'

import { formatPatchResult } from '../lib/writeback.mjs'

const base = (part = {}) => ({
  ok: true,
  elapsedMs: 1000,
  patchPaths: ['p.patch'],
  parts: [{
    ok: true,
    path: 'lib/x.mjs',
    changed: [{ path: 'lib/x.mjs' }],
    diffStat: ' 1 file changed, 1 insertion(+)',
    patchPath: 'p.patch',
    tests: { skipped: true },
    ...part,
  }],
})

test('有改动 + 中途报错 → 打 ⚠ 且明说「继续验」，不冒充失败', () => {
  const out = formatPatchResult(base({ warn: '子会话中途报错（Max turns 24 exceeded），但副本里已有改动 —— 继续验' }))
  assert.match(out, /⚠/, '要在人读出口上标出这件事：' + out)
  assert.match(out, /但副本里已有改动 —— 继续验/, '要说清「改动没丢、照常过尺子」')
  assert.match(out, /出了 patch/, '有改动就是有产物，不许只说报错')
})

test('没有 warn 时不许凭空冒出这句', () => {
  const out = formatPatchResult(base())
  assert.ok(!/中途报错/.test(out), '正常的回合不该出现中途报错的提示：' + out)
})

test('warn 单独占一行、缩进两级（不许混进「改了：」那行）', () => {
  const out = formatPatchResult(base({ warn: '子会话中途报错（Max turns 24 exceeded），但副本里已有改动 —— 继续验' }))
  const lines = out.split(String.fromCharCode(10))
  const warnIdx = lines.findIndex((l) => l.includes('中途报错'))
  assert.ok(warnIdx >= 0)
  assert.match(lines[warnIdx], /^\s+⚠ /, '要独立一行且带警示标：' + lines[warnIdx])
  assert.ok(!lines.some((l) => /^  改了：/.test(l) && l.includes('中途报错')), 'warn 不该并进「改了」那行')
})
