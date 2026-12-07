// 候选判官：通道轮转计数不能挡住派活（对应 11b7efbf）。
//
// 为什么这条能当判官：轮转是「让每条能干的通道定期真干一次」的锦上添花，
// 一旦它抛错就会让整次派活失败 —— 所以契约是「读不到/坏掉/不是数字都当 0，永不抛」。
// 断言钉四条：缺文件当 0、坏 JSON 当 0、非数字当 0、bump 自增且落盘可读回。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { readRotate, bumpRotate } from '../lib/lanes.mjs'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rotate-'))
const writeRotate = (cwd, body) => {
  fs.mkdirSync(path.join(cwd, '.atw'), { recursive: true })
  fs.writeFileSync(path.join(cwd, '.atw', 'lane-rotate.json'), body, 'utf8')
}

test('没有计数文件 → 0，不抛', () => {
  assert.equal(readRotate(tmp()), 0)
})

test('坏 JSON → 0，不抛（轮转坏了不许挡派活）', () => {
  const d = tmp()
  writeRotate(d, '{ 这不是 json')
  assert.equal(readRotate(d), 0)
})

test('n 不是有限数字 → 0（null / 字符串 / NaN 都算）', () => {
  for (const body of ['{"n":null}', '{"n":"3"}', '{"n":NaN}', '{}']) {
    const d = tmp()
    writeRotate(d, body)
    assert.equal(readRotate(d), 0, '应为 0：' + body)
  }
})

test('bump 自增并原子落盘，读回得到同一个数', () => {
  const d = tmp()
  assert.equal(bumpRotate(d), 1)
  assert.equal(readRotate(d), 1)
  assert.equal(bumpRotate(d), 2)
  assert.equal(readRotate(d), 2)
  const left = fs.readdirSync(path.join(d, '.atw')).filter((f) => f.endsWith('.tmp'))
  assert.deepEqual(left, [], '不该留下临时文件：' + left.join(','))
})

test('坏文件上 bump 也能自愈（从 0 起算而不是抛错）', () => {
  const d = tmp()
  writeRotate(d, 'garbage')
  assert.equal(bumpRotate(d), 1)
  assert.equal(readRotate(d), 1)
})
