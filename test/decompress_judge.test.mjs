import { test } from 'node:test'
import assert from 'node:assert'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const JUDGE = path.join(ROOT, 'dispatch', 'mines', 'decompress', 'judge.cjs')
const REF = path.join(ROOT, '_external', 'undici', 'lib', 'interceptor', 'decompress.js')
const STUB = path.join(ROOT, 'dispatch', 'mines', 'decompress', 'stub', 'decompress.js')
const OURS = path.join(ROOT, 'exp', 'decompress', 'decompress.js')

function score (file) {
  const r = spawnSync(process.execPath, [JUDGE, file, 'json'], { cwd: ROOT, encoding: 'utf8', timeout: 120000 })
  const line = String(r.stdout || '').split('\n').reverse().find((l) => l.trim().startsWith('{'))
  if (!line) throw new Error(`判官没给出 JSON（${path.basename(file)}）：${String(r.stdout).slice(0, 120)} ${String(r.stderr).slice(0, 120)}`)
  return JSON.parse(line)
}

test('decompress：参考实现拿满分', () => {
  const s = score(REF)
  assert.equal(s.passed, s.tests, JSON.stringify(s))
})

test('decompress：空壳拿不到满分（尺子有梯度）', () => {
  const s = score(STUB)
  assert.ok(s.passed < s.tests, `空壳也满分说明这把尺子没梯度：${JSON.stringify(s)}`)
})

test('decompress：我们的实现拿满分', () => {
  const s = score(OURS)
  assert.equal(s.passed, s.tests, JSON.stringify(s))
})
