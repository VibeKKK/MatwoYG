// 深度驱动自证：9 条断言必须先在上游实现上全绿 —— 否则就是「用我的尺子量别人」。
// 这条测试守的是尺子本身，不是候选实现。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const DRIVE = path.join(ROOT, 'dispatch', 'mines', 'decompress', 'drive.cjs')
const UPSTREAM = path.join(ROOT, '_external', 'undici', 'lib', 'interceptor', 'decompress.js')
const OURS = path.join(ROOT, 'exp', 'decompress', 'decompress.js')

function run (cand) {
  const r = spawnSync(process.execPath, [DRIVE, cand], { cwd: ROOT, encoding: 'utf8', timeout: 120000 })
  const out = String(r.stdout || '')
  const m = out.match(new RegExp('([0-9]+) 通过 / ([0-9]+) 失败'))
  return { code: r.status, pass: m ? Number(m[1]) : -1, fail: m ? Number(m[2]) : -1, out }
}

test('深度驱动在上游实现上 9/9（尺子自身可信）', () => {
  const r = run(UPSTREAM)
  assert.equal(r.fail, 0, '上游不该红：\n' + r.out)
  assert.equal(r.pass, 9)
  assert.equal(r.code, 0)
})

test('我们的实现同样 9/9（多重编码逆序、maxSize、头处理都对）', () => {
  const r = run(OURS)
  assert.equal(r.fail, 0, r.out)
  assert.equal(r.pass, 9)
})

test('空壳 0/9（不许因为没有输出而侥幸通过）', () => {
  const r = run(path.join(ROOT, 'dispatch', 'mines', 'decompress', 'stub', 'decompress.js'))
  assert.equal(r.pass, 0, r.out)
  assert.equal(r.fail, 9)
})
