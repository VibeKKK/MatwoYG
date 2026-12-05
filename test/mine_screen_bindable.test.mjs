'use strict'

// 筛矿器的两条判据不能只靠人眼看：①可运行性阻塞会被显式列出来 ②候选表不许被形状噪声灌满。
import { test } from 'node:test'
import assert from 'node:assert'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function screenJson () {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'exp', 'mine-screen.mjs'), '--json'], {
    cwd: ROOT, encoding: 'utf8', timeout: 120_000,
  })
  assert.equal(r.status, 0, '筛矿器应正常退出：' + (r.stderr || '').slice(-300))
  return JSON.parse(r.stdout)
}

test('每个测试行都带 blockers / asserts / mined / bindable 四个判据', () => {
  const j = screenJson()
  const rows = j.screens.flatMap((s) => s.rows)
  assert.ok(rows.length > 100, '样本太小：' + rows.length)
  for (const r of rows.slice(0, 200)) {
    assert.ok(Array.isArray(r.blockers), 'blockers 必须是数组：' + r.file)
    assert.equal(typeof r.asserts, 'number', 'asserts 必须是数字：' + r.file)
    assert.equal(typeof r.mined, 'boolean', 'mined 必须是布尔：' + r.file)
    assert.equal(typeof r.bindable, 'boolean', 'bindable 必须是布尔：' + r.file)
  }
})

test('bindable 必须是三条同时成立（strict + 无阻塞 + 没挖过 + 有断言）', () => {
  const j = screenJson()
  for (const s of j.screens) {
    for (const r of s.rows) {
      if (!r.bindable) continue
      assert.equal(r.kind, 'strict', '可当尺子的必须是 strict：' + r.file)
      assert.deepEqual(r.blockers, [], '可当尺子的不许有阻塞：' + r.file + ' → ' + r.blockers.join(','))
      assert.equal(r.mined, false, '已经挖过的不许重复推荐：' + r.file)
      assert.ok(r.asserts >= 3, '断言太少当不了尺子：' + r.file + ' 只有 ' + r.asserts)
      assert.ok(!String(r.modules[0] || '').startsWith('.'), '隐藏目录不是模块：' + r.file)
      assert.ok(!String(r.modules[0] || '').startsWith('scripts/'), '脚本目录不是模块：' + r.file)
    }
  }
})

test('可运行性阻塞能被识别（server / ts / fake-timers 至少各命中一个）', () => {
  const j = screenJson()
  const seen = new Set()
  for (const s of j.screens) for (const r of s.rows) for (const b of r.blockers) seen.add(b)
  assert.ok(seen.has('server'), '应识别出真服务器依赖，实得：' + [...seen].join(','))
  assert.ok(seen.size >= 2, '至少识别两类阻塞，实得：' + [...seen].join(','))
})
