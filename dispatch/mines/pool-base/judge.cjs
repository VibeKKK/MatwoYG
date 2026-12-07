'use strict'
// 判官：整棵复制沙箱（--copy），跑 undici test/pool.js
// 用法：node judge.cjs <候选文件> [json]
const cp = require('node:child_process')
const path = require('node:path')
// 判官自己 spawn `node --test` 时必须先清掉这个变量：我们的回归闸本身就是 node --test，
// 它会把 NODE_TEST_CONTEXT 传给子进程，子进程再跑 --test 就「跳过一切并退 0」，
// 判官于是恒报「没读到汇总行」——同一坑第五次，这次一次性在全部判官里堵掉。
delete process.env.NODE_TEST_CONTEXT
if (typeof process.env.NODE_OPTIONS === 'string') {
  process.env.NODE_OPTIONS = process.env.NODE_OPTIONS.replace(/--testS*/g, '').trim()
}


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
process.exit(j.tests > 0 && j.failed === 0 ? 0 : 1)
