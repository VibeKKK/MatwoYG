// 候选判官：树的形状必须单列一行，且不能和「实际」混称（对应 b50af5a4）。
//
// 为什么这条能当判官：`formatTree` 是 CLI 与 fanout 共用的四行摘要，label 一改用户可见措辞就变。
// 修复前那行打「实际 2 层 / 3 个叶子」——「实际」既可读成「实际切了几层」也可读成「实际几个叶子」，
// 正是这条提交要消掉的歧义。断言只钉「这行叫什么 + 它承载哪个数字」，不钉别的行的措辞。
import test from 'node:test'
import assert from 'node:assert/strict'

import { formatTree } from '../lib/tree-run.mjs'

const mkRun = () => ({
  metrics: {
    split: { requested: { depth: 2, parts: 3, leaves: 6 }, real: { depth: 2 }, note: '按文件分' },
    shape: { leaves: 6 },
    distinctPrompts: 5,
    calls: { total: 9, review: 3 },
    wallMs: 1200, leafMs: 900, reviewMs: 300,
    mechanical: { ok: 4, rows: 5, rate: 0.8, noPos: 1 },
    reviewCoverage: { votes: 6 },
    conflict: { dissenting: 1, majority: 5 },
  },
})

test('形状那一行的 label 是「树的形状」，不再是「实际」', () => {
  const out = formatTree(mkRun())
  const lines = out.split(String.fromCharCode(10))
  const shape = lines.find((l) => l.includes('个叶子 · 提示词去重'))
  assert.ok(shape, '没找到形状那一行：' + out)
  assert.match(shape, /^树的形状/, '形状行必须以「树的形状」开头，实得：' + shape.slice(0, 20))
  assert.ok(!lines.some((l) => /^实际/.test(l)), '不许再出现以「实际」开头的那一行')
})

test('形状行同时承载深度与叶子数（两个指标各归各位）', () => {
  const out = formatTree(mkRun())
  const shape = out.split(String.fromCharCode(10)).find((l) => l.includes('提示词去重'))
  assert.match(shape, /2 层/, '形状行要带实际层数')
  assert.match(shape, /6 个叶子/, '形状行要带叶子数')
})
