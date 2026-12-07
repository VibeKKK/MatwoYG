// 第二十把外部尺子的回归闸：判官是 undici 自带的 test/cache-interceptor/sqlite-cache-store-tests.js（17 条）
// + 我们补的 11 条深度驱动（2026-12-07，堵变异审计指出的唯一真盲区 headerValueEquals(null,null)）。
// 钉四件：上游满分、我们从零写的满分、空壳远低于满分、分母不许缩水。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const JUDGE = path.join(ROOT, 'dispatch', 'mines', 'sqlite-cache-store', 'judge.cjs')
const SHAPE = 17
const DRIVE = 11
const TOTAL = SHAPE + DRIVE

function score (artifact) {
  const r = spawnSync(process.execPath, [JUDGE, path.join(ROOT, artifact)], { cwd: ROOT, encoding: 'utf8', timeout: 300000 })
  const line = String(r.stdout || '').trim().split('\n').filter((l) => l.trim().startsWith('{')).pop() || '{}'
  const j = JSON.parse(line)
  return { passed: j.passed, total: j.total, fail: j.fail || [], detail: j.detail || {} }
}

test('参考实现（undici 原版）满分 —— 否则是判官坏了', () => {
  const s = score('_external/undici/lib/cache/sqlite-cache-store.js')
  assert.equal(s.total, TOTAL)
  assert.equal(s.passed, TOTAL, '参考实现没过：' + JSON.stringify(s.fail))
})

test('我们从零写的实现满分', () => {
  const s = score('exp/cache/sqlite-cache-store.cjs')
  assert.equal(s.passed, TOTAL, '差：' + JSON.stringify(s.fail))
})

test('空壳拿不到分 —— 这把尺子不能白拿', () => {
  const s = score('dispatch/mines/sqlite-cache-store/stub.cjs')
  assert.ok(s.passed < TOTAL / 2, '空壳拿了 ' + s.passed + '/' + s.total)
})

test('分母不许缩水：驱动中途抛异常也要按 11 条算', () => {
  const s = score('dispatch/mines/sqlite-cache-store/stub.cjs')
  assert.equal(s.total, TOTAL, '空壳的分母被缩成 ' + s.total)
  assert.ok(s.detail.driveFail >= 1, '驱动在空壳上应该报失败：' + JSON.stringify(s.detail))
})

test('实现是 CJS 且自己建表（沙箱里当 lib/cache/sqlite-cache-store.js 跑）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'exp', 'cache', 'sqlite-cache-store.cjs'), 'utf8')
  assert.match(src, /module\.exports\s*=\s*SqliteCacheStore/)
  assert.match(src, /CREATE TABLE IF NOT EXISTS/, '必须自己建表，不能指望沙箱里已有数据')
  assert.doesNotMatch(src, /^\s*export\s/m, '不许用 ESM 导出')
})
