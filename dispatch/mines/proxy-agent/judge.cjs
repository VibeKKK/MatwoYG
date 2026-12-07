'use strict'
// 判官：整棵复制沙箱跑 undici test/proxy-agent.js
// --drive 追加 12 条「假 client 驱动断言」（不联网），因为上游 43 条里 39 条要真起代理服务器（本机挂死）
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
const NL = String.fromCharCode(10)
const cand = path.resolve(process.argv[2] || '')
// 默认口径：跑我们自己的驱动（不联网、能给出结论）。
// 上游那 43 条里 39 条要真起代理服务器，本机挂死 —— 只有显式 --upstream 才跑，
// 否则「环境不具备」会被误记成「判官红」，等于用环境给人打分。
const driveOnly = process.argv.includes('--drive-only')
const withDrive = driveOnly || !process.argv.includes('--no-drive')
const withUpstream = process.argv.includes('--upstream') && !driveOnly

const r = withUpstream ? cp.spawnSync(process.execPath, [path.join(ROOT, 'exp', 'sandbox-full.mjs'), '--copy',
  '--target', 'lib/dispatcher/proxy-agent.js', '--test', 'test/proxy-agent.js', '--cand', cand],
  { cwd: ROOT, encoding: 'utf8', timeout: 900000 })
  : { stdout: JSON.stringify({ tests: 0, passed: 0, failed: 0, failNames: [] }), stderr: '' }
const line = String((r.stdout || '') + NL + (r.stderr || '')).split(NL).filter((s) => s.trim().startsWith('{')).pop()
if (!line) { console.log(JSON.stringify({ tests: 0, passed: 0, failed: 0, failNames: ['判官没给出 JSON：' + String(r.stderr || '').slice(0, 120)] })); process.exit(4) }
if (!withUpstream) { r.stdout = JSON.stringify({ tests: 0, passed: 0, failed: 0, failNames: [] }) }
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

// 2026-12-07 起真链路默认开：证书已内嵌（不依赖 openssl），4 条隧道断言是唯一能看见 CONNECT 的眼。
// 关掉用法：--no-real。变异审计证明不开时 tunnel 那 100 行无人看（4 个变异体全存活）。
const withReal = driveOnly || !process.argv.includes("--no-real")
if (withReal) {
  // 量上游时不加 ours-only 断言（那会让「用我的尺子量别人」重演）；量我们自己的实现必须加，
  // 否则 proxy-agent 的 headers 归一化这类只有本实现才有的契约就永远没有判官看着。
  const candIsUpstream = path.resolve(cand).split(/[\\/]/).includes('_external')
  const realEnv = { ...process.env }
  delete realEnv.NODE_TEST_CONTEXT
  if (!candIsUpstream) realEnv.PA_OURS_ONLY = "1"
  const rr = cp.spawnSync(process.execPath, [path.join(ROOT, "exp", "proxyagent", "run-drive-real.cjs"), cand],
    { env: realEnv, cwd: ROOT, encoding: "utf8", timeout: 420000 })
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
process.exit(tests > 0 && failed === 0 ? 0 : 1)
