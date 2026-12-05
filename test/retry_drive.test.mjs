// 自造尺子的守卫（source: self）：上游不可绑定，所以这把尺子只能自己守自己。
// 三条硬纪律：①我们满分 ②空壳必须 0 分（拿到分说明断言太弱）③驱动跑不起来按全红记，绝不兜底满分
import { test } from 'node:test'
import assert from 'node:assert'
import path from 'node:path'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// 判官是 .cjs（要被 atwo/owta 的命令行直接 require），这里用 createRequire 桥一下
const require_ = createRequire(import.meta.url)
const { run } = require_(path.join(ROOT, 'dispatch', 'mines', 'retryhandler', 'judge.cjs'))

const OURS = path.join(ROOT, 'exp', 'retry', 'retry-handler.cjs')
const STUB = path.join(ROOT, 'dispatch', 'mines', 'retryhandler', 'stub', 'retry-handler.cjs')

test('我们自己的实现必须满分', () => {
  const r = run(OURS)
  assert.equal(r.failed, 0, '失败项：' + r.failNames.join(' | '))
  assert.equal(r.passed, 16)
})

test('空壳必须 0 分', () => {
  const r = run(STUB)
  assert.equal(r.passed, 0, '空壳拿到了 ' + r.passed + ' 分，说明断言太弱')
  assert.equal(r.failed, 16)
})

test('判官跑不起来时按全红记（不许兜底满分）', () => {
  const r = run(path.join(ROOT, 'no-such-file.cjs'))
  assert.equal(r.passed, 0)
  assert.equal(r.failed, 16)
  // 两种兜底形态都算合格：驱动整个崩了（没吐 JSON）、或驱动逐条报 require 失败 —— 但都必须 0 分。
  assert.ok(r.failNames.length > 0, '必须有失败理由，不能空着')
  assert.ok(
    r.failNames.some((s) => /没吐出 JSON|全红|Cannot find module/.test(s)),
    '失败理由应说明跑不起来：' + r.failNames[0],
  )
})

test('gradient 必须标成自造且不给外部记账', () => {
  const g = JSON.parse(fs.readFileSync(path.join(ROOT, 'dispatch', 'mines', 'retryhandler', 'gradient.json'), 'utf8'))
  assert.equal(g.source, 'self')
  assert.equal(g.ref, null, '自造尺子不许写 ref（那是外部参考实现的位置）')
  assert.equal(g.total, 16)
  assert.equal(g.stub, 0)
  assert.equal(g.ours, 16)
})
