'use strict'
// 判官：整棵复制沙箱跑 undici test/proxy-agent.js
// --drive 追加 12 条「假 client 驱动断言」（不联网），因为上游 43 条里 39 条要真起代理服务器（本机挂死）
const cp = require('node:child_process')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '..', '..', '..')
const NL = String.fromCharCode(10)
const cand = path.resolve(process.argv[2] || '')
const driveOnly = process.argv.includes('--drive-only')
const withDrive = driveOnly || process.argv.includes('--drive')

const r = driveOnly ? { stdout: JSON.stringify({ tests: 0, passed: 0, failed: 0, failNames: [] }) } : cp.spawnSync(process.execPath, [path.join(ROOT, 'exp', 'sandbox-full.mjs'), '--copy',
  '--target', 'lib/dispatcher/proxy-agent.js', '--test', 'test/proxy-agent.js', '--cand', cand],
  { cwd: ROOT, encoding: 'utf8', timeout: 900000 })
const line = String((r.stdout || '') + NL + (r.stderr || '')).split(NL).filter((s) => s.trim().startsWith('{')).pop()
if (!line) { console.log(JSON.stringify({ tests: 0, passed: 0, failed: 0, failNames: ['判官没给出 JSON：' + String(r.stderr || '').slice(0, 120)] })); process.exit(4) }
const j = JSON.parse(line)

let tests = Number(j.tests) || 0
let passed = Number(j.passed) || 0
let failed = Number(j.failed) || 0
const failNames = (j.failNames || []).slice(0, 5)

if (withDrive) {
  const d = cp.spawnSync(process.execPath, [path.join(ROOT, 'exp', 'proxyagent', 'run-drive.cjs'), cand],
    { cwd: ROOT, encoding: 'utf8', timeout: 300000 })
  const out = String(d.stdout || '')
  const m = out.match(/([0-9]+) 通过 \/ ([0-9]+) 失败/)
  if (!m) {
    // 驱动没跑起来不算通过：如实记成 0/12，并把原因写进 failNames
    tests += 12
    failed += 12
    failNames.push('驱动断言没跑起来：' + String(d.stderr || out).slice(0, 120))
  } else {
    const dp = Number(m[1])
    const df = Number(m[2])
    tests += dp + df
    passed += dp
    failed += df
    for (const ln of out.split(NL)) {
      if (ln.trim().startsWith('FAIL')) failNames.push(ln.trim().slice(0, 90))
    }
  }
}

if (process.argv.includes("--real")) {
  const rr = cp.spawnSync(process.execPath, [path.join(ROOT, "exp", "proxyagent", "run-drive-real.cjs"), cand],
    { cwd: ROOT, encoding: "utf8", timeout: 420000 })
  const rout = String(rr.stdout || "")
  const rm = rout.match(new RegExp("([0-9]+) 通过 / ([0-9]+) 失败"))
  if (!rm) {
    tests += 10
    failed += 10
    failNames.push("真链路断言没跑起来：" + String(rr.stderr || rout).slice(0, 110))
  } else {
    const rp = Number(rm[1])
    const rf = Number(rm[2])
    tests += rp + rf
    passed += rp
    failed += rf
    for (const ln of rout.split(NL)) if (ln.trim().startsWith("FAIL")) failNames.push("真链路 " + ln.trim().slice(0, 80))
  }
}

// 缺汇总行兜底（缺汇总行兜底）：有 ✖ 名单就按条数记全红，不记成 tests:0
if ((Number(j.tests) || 0) === 0 && Array.isArray(j.failNames) && j.failNames.length) { tests += j.failNames.length; failed += j.failNames.length; passed = Math.max(0, passed - j.failNames.length) }
console.log(JSON.stringify({ tests, passed, failed, failNames: failNames.slice(0, 8) }))
process.exit(tests > 0 && failed === 0 ? 0 : 4)
