// 深度驱动自证：10 条边界断言先在上游实现上全绿，才算测的是真契约。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const DRIVE = path.join(ROOT, 'dispatch', 'mines', 'parse-http-date', 'drive.mjs')
const UPSTREAM = path.join(ROOT, '_external', 'undici', 'lib', 'util', 'date.js')
const OURS_CJS = path.join(ROOT, 'exp', 'date', 'date.cjs')
const OURS_ESM = path.join(ROOT, 'exp', 'date', 'date.mjs')

function run (cand) {
  const r = spawnSync(process.execPath, [DRIVE, cand], { cwd: ROOT, encoding: 'utf8', timeout: 120000 })
  const out = String(r.stdout || '')
  const m = out.match(new RegExp('([0-9]+) 通过 / ([0-9]+) 失败'))
  return { pass: m ? Number(m[1]) : -1, fail: m ? Number(m[2]) : -1, out }
}

test('深度驱动在上游实现上 10/10（尺子自身可信）', () => {
  const r = run(UPSTREAM)
  assert.equal(r.fail, 0, '上游不该红：\n' + r.out)
  assert.equal(r.pass, 10)
})

test('我们 10/10（CJS 本体与 ESM 门面都要能加载）', () => {
  const a = run(OURS_CJS)
  assert.equal(a.fail, 0, a.out)
  const b = run(OURS_ESM)
  assert.equal(b.fail, 0, b.out)
})
