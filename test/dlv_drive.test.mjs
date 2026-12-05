// dlv 深度驱动自证：12 条边界断言先在上游全绿，我们也要全绿。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const DRIVE = path.join(ROOT, 'dispatch', 'mines', 'dlv', 'drive.cjs')
const UPSTREAM = path.join(ROOT, '_external', 'dlv', 'index.js')
const OURS = path.join(ROOT, 'exp', 'dlv', 'dlv.cjs')

function run (cand) {
  const r = spawnSync(process.execPath, [DRIVE, cand], { cwd: ROOT, encoding: 'utf8', timeout: 60000 })
  const out = String(r.stdout || '')
  const m = out.match('([0-9]+) 通过 / ([0-9]+) 失败')
  return { pass: m ? Number(m[1]) : -1, fail: m ? Number(m[2]) : -1, out }
}

test('深度驱动在上游实现上 12/12（尺子自身可信）', () => {
  const r = run(UPSTREAM)
  assert.equal(r.fail, 0, '上游不该红：\n' + r.out)
  assert.equal(r.pass, 12)
})

test('我们 12/12（null/false/0/空串不回落、key 为 null 抛、数组数字索引）', () => {
  const r = run(OURS)
  assert.equal(r.fail, 0, r.out)
  assert.equal(r.pass, 12)
})
