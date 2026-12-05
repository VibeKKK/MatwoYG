'use strict'

// 判官入口（契约：node judge.cjs <候选文件> → 最后一行 {"passed","total"}）。
// 真值来源 'self'：上游没有可绑定的 redirect 测试，全部断言由 drive.cjs 按 RFC 7231 自写。
// 因此这一座矿**不得计入外部真值占比**（gradient.json 里 source: 'self'）。
// 判官跑不起来一律按「全红」记，绝不按满分兜底（2026-12-04 parse-http-date 的教训）。

const { spawnSync } = require('node:child_process')
const path = require('node:path')

const cand = process.argv[2]
if (!cand) {
  console.log(JSON.stringify({ passed: 0, total: 0, fail: ['没给候选文件'] }))
  process.exit(2)
}

const drive = path.join(__dirname, 'drive.cjs')
const env = { ...process.env }
delete env.NODE_TEST_CONTEXT
if (env.NODE_OPTIONS) env.NODE_OPTIONS = env.NODE_OPTIONS.replace(/--test[^\s]*/g, '').trim()

const r = spawnSync(process.execPath, [drive, path.resolve(cand)], { encoding: 'utf8', env, timeout: 120000 })
const out = String(r.stdout || '')
const line = out.split(/\r?\n/).filter((l) => l.trim().startsWith('{')).pop()

if (!line) {
  console.log(JSON.stringify({ tests: 19, passed: 0, failed: 19, failNames: ['判官没吐出 JSON（按全红记）: ' + String(r.stderr || r.error || '').slice(0, 200)] }))
  process.exit(4)
}

let parsed
try { parsed = JSON.parse(line) } catch {
  console.log(JSON.stringify({ tests: 19, passed: 0, failed: 19, failNames: ['判官输出不是 JSON'] }))
  process.exit(4)
}

console.log(JSON.stringify({
  tests: parsed.total,
  passed: parsed.passed,
  failed: parsed.total - parsed.passed,
  failNames: parsed.fail || []
}))
process.exit(parsed.passed === parsed.total ? 0 : 1)
