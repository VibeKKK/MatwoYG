// 深度驱动自证：13 条纯函数断言先在上游实现上全绿，才算测的是真契约。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const DRIVE = path.join(ROOT, 'dispatch', 'mines', 'socks5-utils', 'drive.cjs')
const UPSTREAM = path.join(ROOT, '_external', 'undici', 'lib', 'core', 'socks5-utils.js')
const OURS = path.join(ROOT, 'exp', 'socks5', 'socks5.js')
const STUB = path.join(ROOT, 'dispatch', 'mines', 'socks5-utils', 'stub.cjs')

function run (cand) {
  const r = spawnSync(process.execPath, [DRIVE, cand], { cwd: ROOT, encoding: 'utf8', timeout: 120000 })
  const out = String(r.stdout || '')
  const m = out.match(new RegExp('([0-9]+) 通过 / ([0-9]+) 失败'))
  return { pass: m ? Number(m[1]) : -1, fail: m ? Number(m[2]) : -1, out }
}

test('深度驱动在上游实现上 13/13（尺子自身可信）', () => {
  const r = run(UPSTREAM)
  assert.equal(r.fail, 0, '上游不该红：\n' + r.out)
  assert.equal(r.pass, 13)
})

test('我们的实现 13/13（错误文案已改成上游原文）', () => {
  const r = run(OURS)
  assert.equal(r.fail, 0, r.out)
  assert.equal(r.pass, 13)
})

test('空壳 0/13', () => {
  const r = run(STUB)
  assert.equal(r.pass, 0, r.out)
  assert.equal(r.fail, 13)
})
