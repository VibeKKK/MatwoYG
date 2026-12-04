'use strict'
// 判官：整棵复制沙箱（--copy），跑 undici test/pool.js
// 用法：node judge.cjs <候选文件> [json]
const cp = require('node:child_process')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..', '..')
const SBOX = path.join(ROOT, 'exp', 'sandbox-full.mjs')

const cand = process.argv[2]
const r = cp.spawnSync(process.execPath, [SBOX, '--copy',
  '--target', 'lib/dispatcher/pool-base.js',
  '--test', 'test/pool.js',
  '--cand', path.resolve(cand || '')], { cwd: ROOT, encoding: 'utf8', timeout: 600000 })
const line = String(r.stdout || '').split(String.fromCharCode(10)).filter((s) => s.trim().startsWith('{')).pop()
if (!line) {
  console.log(JSON.stringify({ tests: 0, passed: 0, failed: 0, failNames: ['判官没给出 JSON：' + String(r.stderr || '').slice(0, 120)] }))
  process.exit(4)
}
const j = JSON.parse(line)
console.log(JSON.stringify({ tests: j.tests, passed: j.passed, failed: j.failed, failNames: j.failNames }))
process.exit(j.tests > 0 && j.failed === 0 ? 0 : 4)
