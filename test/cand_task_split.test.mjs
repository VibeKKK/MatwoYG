// 候选判官：任务点了多个文件时能认出并建议拆（对应 ee41ebd0）。
//
// 为什么这条能当判官：「一个任务一个文件」这条铁律以前只靠人记，机器不知道；
// planTaskSplit 是纯函数，认不出来就静默按单任务派 → 必超 Max turns。
// 断言钉五种输入形态（含中文顿号、根目录文件、后缀去重），不钉子任务模板的排版。
import test from 'node:test'
import assert from 'node:assert/strict'

import { planTaskSplit, summarizeSplit } from '../lib/task-split.mjs'

test('两个文件 → 拆 2，每个子任务只允许改一个文件', () => {
  const p = planTaskSplit('改 lib/lock.mjs 和 lib/gate.mjs')
  assert.equal(p.split, true)
  assert.equal(p.parts.length, 2)
  for (const part of p.parts) {
    assert.match(part, /只改这一个文件/, '子任务必须带范围约束：' + part.slice(0, 60))
    assert.match(part, /改 lib\/lock\.mjs 和 lib\/gate\.mjs/, '子任务要保留原任务全文')
  }
})

test('中文顿号也认（第一版就是漏在这里）', () => {
  const p = planTaskSplit('lib/a.mjs、lib/b.mjs、lib/c.mjs')
  assert.equal(p.split, true)
  assert.equal(p.parts.length, 3)
})

test('根目录文件也认（第一版强制要求至少一级目录）', () => {
  const p = planTaskSplit('package.json 和 README.md')
  assert.equal(p.split, true)
  assert.equal(p.parts.length, 2)
})

test('只点一个文件 / 没点名 → 不拆，并说清为什么', () => {
  const one = planTaskSplit('只点 lib/fanout.mjs')
  assert.equal(one.split, false)
  assert.match(one.why, /只点了 1 个文件/)
  const none = planTaskSplit('给这个模块加个测试')
  assert.equal(none.split, false)
  assert.match(none.why, /没点名/)
})

test('后缀去重：lib/a.mjs 与 a.mjs 只算一个', () => {
  const p = planTaskSplit('改 lib/a.mjs，顺带看 a.mjs')
  assert.equal(p.split, false, '同一文件的长短两种写法不该被当成两个文件')
})

test('摘要一行说清拆成几个、分别是哪些文件', () => {
  const line = summarizeSplit(planTaskSplit('改 lib/lock.mjs 和 lib/gate.mjs'))
  assert.match(line, /^拆成 2 个任务/)
  assert.match(line, /lib\/lock\.mjs \/ lib\/gate\.mjs/)
})
