// 候选判官：失败时直接说该怎么办（对应 45a3e1d7）。
//
// 为什么这条能当判官：patch 失败时如果只回一句原始错误，人得自己去猜「是权限？是回合数？
// 还是改了尺子？」。修复前 formatPatchResult 对 error 只打 '✗ <原文>'，没有那个「→ 该怎么办」。
// 断言钉的是**每类失败都指向一个具体动作**（放权 / 拆任务 / 看通道），不是措辞细节。
import test from 'node:test'
import assert from 'node:assert/strict'

import { formatPatchResult, buildWritePrompt } from '../lib/writeback.mjs'

const failed = (error) => formatPatchResult({ ok: false, error, elapsedMs: 500, patchPaths: [] })

test('改了尺子 → 说「这是设计拦截，需要人手工改」', () => {
  const out = failed('ruler-touched: lib/gate.mjs 属于尺子')
  assert.match(out, /→/, '要有那个「该怎么办」的箭头')
  assert.match(out, /改了尺子/)
  assert.match(out, /人手工改/, '要指出这是设计拦截而不是坏件')
})

test('超授权 → 给出具体的授权命令形状', () => {
  const out = failed('error: 没有写权限（allowWrite 未开）')
  assert.match(out, /超授权/)
  assert.match(out, /grant set/, '要给出可照抄的命令，而不是「请联系管理员」')
})

test('回合耗尽 → 指向「拆成一个文件再派」', () => {
  const out = failed('Max turns 24 exceeded')
  assert.match(out, /回合耗尽/)
  assert.match(out, /拆/, '回合耗尽的解法是拆任务，不是调大上限')
})

test('只读通道的提示词必须说清「你没有工具」与「不用自己验」', () => {
  const ro = buildWritePrompt('改个错字', 1, 1, null, { canWrite: false })
  assert.match(ro, /你没有工具/, '只读通道要明说读不到别的文件')
  assert.match(ro, /父进程会验/, '要说清验收责任在父进程')
  assert.match(ro, /file:/, '要给出文件块格式')
  const rw = buildWritePrompt('改个错字', 1, 1, null, { canWrite: true })
  assert.match(rw, /副本/, '可写通道要说明自己在副本里工作')
  assert.ok(!/你没有工具/.test(rw), '可写通道不该说自己没工具')
})
