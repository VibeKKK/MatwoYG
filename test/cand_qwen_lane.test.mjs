// 候选判官：千问办公接入为父审通道（对应 a96a7bd0）。
//
// 为什么这条能当判官：GUI 通道单窗口独占，只能当父审不能当写手（写文件会跟同一窗口抢）。
// 接错的表现不是报错，而是「它被派去写文件」或「它排在了不该排的位置」——两种都要到线上才发现。
// 断言钉四条硬契约：roles 只有 review、parallel=1、canRead=false、REVIEW_ORDER 有它且排在
// doubao 之后 workbuddy 之前（同源家族按实测速度排），并且 FLOOR_MS 有量出来的保守值。
import test from 'node:test'
import assert from 'node:assert/strict'

import { LANE_DEFS, REVIEW_ORDER, FLOOR_MS } from '../lib/lanes.mjs'

test('qwen 是 GUI 父审通道：只能 review、单窗口、读不到本仓库', () => {
  const q = LANE_DEFS.qwen
  assert.ok(q, '通道表里没有 qwen')
  assert.deepEqual(q.roles, ['review'], 'GUI 通道不许当写手（写文件会跟同一窗口抢）')
  assert.equal(q.parallel, 1, '单窗口独占')
  assert.equal(q.canRead, false, '它读不到本仓库，不要指望它引用文件')
})

test('qwen 排在父审顺序里、且位于 doubao 与 workbuddy 之间', () => {
  const i = REVIEW_ORDER.indexOf('qwen')
  assert.ok(i > 0, 'REVIEW_ORDER 里没有 qwen')
  assert.equal(REVIEW_ORDER.indexOf('doubao') + 1, i, '按实测速度应紧跟在 doubao 之后')
  assert.equal(REVIEW_ORDER.indexOf('workbuddy'), i + 1, '应排在 workbuddy 之前')
})

test('FLOOR_MS 给的是量出来的保守值，不是占位 0', () => {
  const v = FLOOR_MS.qwen
  assert.equal(typeof v, 'number')
  assert.ok(v >= 10000, '它两次实测 10.8s / 16.3s，保守值不该低于 10s：' + v)
})

test('免费通道的共同契约：cost 是 free 而不是 null 或数字', () => {
  assert.equal(LANE_DEFS.qwen.cost, 'free', 'GUI 免费通道要如实标 free，配比里才不会被当成付费')
})
