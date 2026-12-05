// 深度驱动自证：15 条断言必须在上游实现上全绿（尺子可信），我们也要全绿。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const DRIVE = path.join(ROOT, 'dispatch', 'mines', 'errors', 'drive.cjs')
const UPSTREAM = path.join(ROOT, '_external', 'undici', 'lib', 'core', 'errors.js')
const OURS = path.join(ROOT, 'exp', 'errors', 'errors.cjs')

function run (cand) {
  const r = spawnSync(process.execPath, [DRIVE, cand], { cwd: ROOT, encoding: 'utf8', timeout: 120000 })
  const out = String(r.stdout || '')
  const m = out.match('([0-9]+) 通过 / ([0-9]+) 失败')
  return { pass: m ? Number(m[1]) : -1, fail: m ? Number(m[2]) : -1, out }
}

test('深度驱动在上游实现上 15/15（尺子自身可信）', () => {
  const r = run(UPSTREAM)
  assert.equal(r.fail, 0, '上游不该红：\n' + r.out)
  assert.equal(r.pass, 15)
})

test('我们 15/15（UND_ERR 标记 / name 偏差 / options 解构 / cause 透传）', () => {
  const r = run(OURS)
  assert.equal(r.fail, 0, r.out)
  assert.equal(r.pass, 15)
})
