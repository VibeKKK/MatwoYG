import assert from 'node:assert/strict'
import cp from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const JUDGE = path.join(ROOT, 'dispatch', 'mines', 'fixed-queue', 'judge.cjs')

function run (cand) {
  const r = cp.spawnSync(process.execPath, [JUDGE, cand], { cwd: ROOT, encoding: 'utf8', timeout: 180000 })
  const line = String(r.stdout || '').split(String.fromCharCode(10)).filter((s) => s.trim().startsWith('{')).pop()
  return JSON.parse(line)
}

const cases = []
function it (name, fn) { cases.push([name, fn]) }

it('参考实现满分（尺子本身可信）', () => {
  const r = run(path.join(ROOT, '_external', 'undici', 'lib', 'dispatcher', 'fixed-queue.js'))
  assert.equal(r.passed, r.tests)
  assert.ok(r.tests > 0)
})

it('空壳拿不到满分（有梯度）', () => {
  const r = run(path.join(ROOT, 'dispatch', 'mines', 'fixed-queue', 'stub', 'fixed-queue.cjs'))
  assert.ok(r.passed < r.tests)
})

it('我们的实现满分', () => {
  const r = run(path.join(ROOT, 'exp', 'fixedqueue', 'fixed-queue.cjs'))
  assert.equal(r.passed, r.tests)
  assert.deepEqual(r.failNames, [])
})

it('gradient.json 与实测一致', () => {
  const g = JSON.parse(fs.readFileSync(path.join(ROOT, 'dispatch', 'mines', 'fixed-queue', 'gradient.json'), 'utf8'))
  assert.equal(g.ref, g.total)
  assert.equal(g.stub, 0)
})

let bad = 0
for (const [name, fn] of cases) {
  try { fn(); console.log('  ✓ ' + name) } catch (e) { bad += 1; console.log('  ✗ ' + name + '  ' + (e && e.message)) }
}
console.log(cases.length - bad + ' 通过 / ' + bad + ' 失败')
process.exit(bad ? 1 : 0)
