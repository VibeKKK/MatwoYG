'use strict'
// 判官：整棵复制沙箱跑 undici test/proxy-agent.js
const cp = require('node:child_process')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '..', '..', '..')
const cand = path.resolve(process.argv[2] || '')
const r = cp.spawnSync(process.execPath, [path.join(ROOT, 'exp', 'sandbox-full.mjs'), '--copy',
  '--target', 'lib/dispatcher/proxy-agent.js', '--test', 'test/proxy-agent.js', '--cand', cand],
  { cwd: ROOT, encoding: 'utf8', timeout: 600000 })
const line = String(r.stdout || '').split(String.fromCharCode(10)).filter((s) => s.trim().startsWith('{')).pop()
if (!line) { console.log(JSON.stringify({ tests: 0, passed: 0, failed: 0, failNames: ['判官没给出 JSON：' + String(r.stderr || '').slice(0, 120)] })); process.exit(4) }
const j = JSON.parse(line)
console.log(JSON.stringify({ tests: j.tests, passed: j.passed, failed: j.failed, failNames: (j.failNames || []).slice(0, 5) }))
process.exit(j.tests > 0 && j.failed === 0 ? 0 : 4)
