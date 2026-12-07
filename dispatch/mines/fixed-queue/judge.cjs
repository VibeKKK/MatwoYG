'use strict'
// 判官：把候选放到沙箱 lib/dispatcher/fixed-queue.js，跑上游 test/fixed-queue.js
// 用法：node judge.cjs <候选文件> [json]
// 输出：{"tests":N,"passed":N,"failed":N,"failNames":[...]}
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const cp = require('node:child_process')
// 判官自己 spawn `node --test` 时必须先清掉这个变量：我们的回归闸本身就是 node --test，
// 它会把 NODE_TEST_CONTEXT 传给子进程，子进程再跑 --test 就「跳过一切并退 0」，
// 判官于是恒报「没读到汇总行」——同一坑第五次，这次一次性在全部判官里堵掉。
delete process.env.NODE_TEST_CONTEXT
if (typeof process.env.NODE_OPTIONS === 'string') {
  process.env.NODE_OPTIONS = process.env.NODE_OPTIONS.replace(/--testS*/g, '').trim()
}


const MINE = __dirname
const UD = path.resolve(MINE, '..', '..', '..', '_external', 'undici')

// --drive 追加 14 条深度断言（跨块边界 / 块满迁移 / undefined 空洞 / 取空复用 / 万级 FIFO）
function driveExtra (candFile) {
  const cp2 = require('node:child_process')
  const r = cp2.spawnSync(process.execPath, [path.join(MINE, 'drive.cjs'), candFile], { encoding: 'utf8', timeout: 180000 })
  const out = String(r.stdout || '')
  const m = out.match(new RegExp('([0-9]+) 通过 / ([0-9]+) 失败'))
  if (!m) return { passed: 0, failed: 14, names: ['深度驱动没跑起来：' + String(r.stderr || out).slice(0, 110)] }
  const lines = out.split(String.fromCharCode(10)).map((l) => l.split(String.fromCharCode(13)).join(''))
  return { passed: Number(m[1]), failed: Number(m[2]), names: lines.filter((l) => l.trim().startsWith('FAIL')).map((l) => l.trim().slice(0, 100)) }
}

function main () {
  const cand = process.argv[2]
  if (!cand) { console.log(JSON.stringify({ tests: 0, passed: 0, failed: 0, failNames: ['no candidate'] })); process.exit(4) }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fq-'))
  try {
    fs.mkdirSync(path.join(tmp, 'lib', 'dispatcher'), { recursive: true })
    fs.mkdirSync(path.join(tmp, 'test'), { recursive: true })
    fs.copyFileSync(path.resolve(cand), path.join(tmp, 'lib', 'dispatcher', 'fixed-queue.js'))
    fs.copyFileSync(path.join(MINE, 'upstream', 'test', 'fixed-queue.js'), path.join(tmp, 'test', 'fixed-queue.js'))
    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'fq', private: true }))
    try { fs.symlinkSync(path.join(UD, 'node_modules'), path.join(tmp, 'node_modules'), 'junction') } catch (e) {}
    const r = cp.spawnSync(process.execPath, ['--test', 'test/fixed-queue.js'], { cwd: tmp, encoding: 'utf8', timeout: 120000 })
    const out = (r.stdout || '') + (r.stderr || '')
    const num = (re) => { const m = out.match(re); return m ? Number(m[1]) : 0 }
    let passed = num(/pass ([0-9]+)/)
    let failed = num(/fail ([0-9]+)/)
    const failNames = []
    for (const line of out.split(String.fromCharCode(10))) {
      if (line.indexOf('\u2716') >= 0 || line.indexOf('not ok') >= 0) failNames.push(line.trim().slice(0, 120))
    }
    // tests 在 --drive 并入之后再算
    const withDrive = !process.argv.includes('--no-drive')
    if (withDrive) {
      const d = driveExtra(cand)
      passed += d.passed
      failed += d.failed
      failNames.push(...d.names)
    }
    const tests = passed + failed
    console.log(JSON.stringify({ tests, passed, failed, failNames }))
    process.exit(tests > 0 && failed === 0 ? 0 : 1)
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }) } catch (e) {}
  }
}
main()
