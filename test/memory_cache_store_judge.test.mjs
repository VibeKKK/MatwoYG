// 第十九把外部尺子的回归闸：判官是 undici 自带的 test/cache-interceptor/memory-cache-store-tests.js
// （20 条，作者不是我们）加我们自己补的 17 条边界（drive.cjs）。
// 钉三件：上游必须满分、空壳必须远低于满分、我们从零写的必须满分。
// 少任何一条，「37/37」就可能只是判官坏了。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const JUDGE = path.join(ROOT, 'dispatch', 'mines', 'memory-cache-store', 'judge.cjs')
const SHAPE = 20
const DRIVE = 20 // 2026-12-07 补三条盲区：null 头相等、null 不是通配符、isFull 边界含等号

function score (artifact) {
  const r = spawnSync(process.execPath, [JUDGE, path.join(ROOT, artifact), '--drive'], { cwd: ROOT, encoding: 'utf8', timeout: 300000 })
  const line = String(r.stdout || '').trim().split('\n').filter((l) => l.trim().startsWith('{')).pop() || '{}'
  const j = JSON.parse(line)
  return { passed: j.passed, total: j.total, fail: j.fail || [], detail: j.detail || {} }
}

test('参考实现（undici 原版）满分 —— 否则是判官坏了', () => {
  const s = score('_external/undici/lib/cache/memory-cache-store.js')
  assert.equal(s.total, SHAPE + DRIVE)
  assert.equal(s.passed, SHAPE + DRIVE, '参考实现没过：' + JSON.stringify(s.fail))
})

test('我们从零写的实现满分', () => {
  const s = score('exp/cache/memory-cache-store.cjs')
  assert.equal(s.passed, SHAPE + DRIVE, '差：' + JSON.stringify(s.fail) + ' · detail=' + JSON.stringify(s.detail))
})

test('空壳拿不到分 —— 这把尺子不能白拿', () => {
  const s = score('dispatch/mines/memory-cache-store/stub.cjs')
  assert.ok(s.passed < SHAPE, '空壳居然拿了 ' + s.passed + '/' + s.total)
})

test('gate 文件是 CJS（沙箱里当 lib/cache/memory-cache-store.js 跑）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'exp', 'cache', 'memory-cache-store.cjs'), 'utf8')
  assert.match(src, /module\.exports\s*=\s*MemoryCacheStore/)
  assert.doesNotMatch(src, /^\s*export\s/m, '不许用 ESM 导出，沙箱是 commonjs')
})
