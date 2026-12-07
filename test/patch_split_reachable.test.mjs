// 守卫：`--split` 必须在 CLI 白名单里，且真能被接受（2026-12-07 补）。
//
// 事故：d313a9aa 实现了 `--split`（patch-cli.mjs:38 的过滤器认它、138 行真拆串行跑），
// 但 lib/cli-spec.mjs 的 `patch.switches` 里没有它 → atwo.mjs 的未知参数护栏先退 2，
// 这个能力在 CLI 上**从未可达**。同类事故的另一例是 ee0b9aaa 的 --require-test。
//
// 见 docs/KNOWN-LIMITS.md §6。这条守卫钉两件事：白名单里有它、CLI 真认它。
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { VERBS } from '../lib/cli-spec.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const cleanEnv = () => {
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  if (typeof env.NODE_OPTIONS === 'string') env.NODE_OPTIONS = env.NODE_OPTIONS.replace(/--test\S*/g, '').trim()
  return env
}

test('patch 的白名单里有 --split（写了能力就必须接上入口）', () => {
  const sw = (VERBS.patch && VERBS.patch.switches) || []
  assert.ok(sw.includes('--split'), '--split 不在 patch.switches 里，CLI 会直接「不认识的参数」')
})

test('CLI 真认 --split：不报「不认识的参数」，且在 --dry-run 下不派活', () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'atwo.mjs'), 'patch', '改 lib/a.mjs 和 lib/b.mjs', '--split', '--dry-run'], {
    cwd: ROOT, encoding: 'utf8', timeout: 120000, env: cleanEnv(),
  })
  const out = (r.stdout || '') + (r.stderr || '')
  assert.ok(!/不认识的参数/.test(out), 'CLI 又把 --split 当未知参数了：' + out.slice(0, 300))
  assert.match(out, /拆成 2/, '多文件任务应给出拆分建议：' + out.slice(0, 300))
  assert.match(out, /dry-run/, '--dry-run 必须明说没派活')
})
