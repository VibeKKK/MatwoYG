// 深度驱动自证：14 条断言先在上游实现上全绿，才算测的是真契约。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const DRIVE = path.join(ROOT, 'dispatch', 'mines', 'fixed-queue', 'drive.cjs')
const UPSTREAM = path.join(ROOT, '_external', 'undici', 'lib', 'dispatcher', 'fixed-queue.js')
const OURS = path.join(ROOT, 'exp', 'fixedqueue', 'fixed-queue.cjs')

function run (cand) {
  const r = spawnSync(process.execPath, [DRIVE, cand], { cwd: ROOT, encoding: 'utf8', timeout: 120000 })
  const out = String(r.stdout || '')
  const m = out.match(new RegExp('([0-9]+) 通过 / ([0-9]+) 失败'))
  return { pass: m ? Number(m[1]) : -1, fail: m ? Number(m[2]) : -1, out }
}

test('深度驱动在上游实现上 14/14（尺子自身可信）', () => {
  const r = run(UPSTREAM)
  assert.equal(r.fail, 0, '上游不该红：\n' + r.out)
  assert.equal(r.pass, 14)
})

test('我们的实现 14/14（跨块 2049 / 三块 5000 / 万级 FIFO 都过）', () => {
  const r = run(OURS)
  assert.equal(r.fail, 0, r.out)
  assert.equal(r.pass, 14)
})
