// 候选判官：没跑验收时必须明说「只做了形状检查」（对应 4c2b23df）。
//
// 为什么这条能当判官：`formatPatchResult` 是 patch 子命令唯一的人读出口。
// 修复前没跑验收时那一行**直接不打印**——用户看到「patch 好了」会以为验过了。
// 断言钉的是「这句话有没有出现 + 有没有说清它只证明了什么」，不是整段排版。
import test from 'node:test'
import assert from 'node:assert/strict'

import { formatPatchResult } from '../lib/writeback.mjs'

const base = (over = {}) => ({
  ok: true,
  elapsedMs: 1500,
  patchPaths: ['.atw/patch/1.patch'],
  parts: [{
    ok: true,
    path: 'lib/x.mjs',
    changed: [{ path: 'lib/x.mjs' }],
    diffStat: ' 1 file changed, 1 insertion(+)',
    patchPath: '.atw/patch/1.patch',
    ...over,
  }],
})

test('没跑验收时明说「只做了 node --check」', () => {
  const out = formatPatchResult(base({ tests: { skipped: true } }))
  assert.match(out, /验收：没跑/, '没跑验收时必须有一行「验收：没跑」，实得：' + out)
  assert.match(out, /node --check/, '要说清那条唯一的检查是什么')
})

test('跑过验收时打的是命令与退出码，不是「没跑」', () => {
  const out = formatPatchResult(base({ tests: { cmd: 'node --test test/x.test.mjs', code: 0, ok: true } }))
  assert.match(out, /验收：node --test .* exit 0/, '跑过就要打命令与退出码')
  assert.ok(!/验收：没跑/.test(out), '跑过了就不许说没跑')
})

test('失败（ok:false）时不冒充「只做了形状检查」', () => {
  const out = formatPatchResult({
    ok: false,
    elapsedMs: 800,
    patchPaths: [],
    parts: [{ ok: false, path: 'lib/x.mjs', reason: '写成语法错的代码', tests: { skipped: true } }],
  })
  assert.ok(!/验收：没跑/.test(out), '失败的回合不该说「形状对了」，那会盖掉真正的失败原因')
})
