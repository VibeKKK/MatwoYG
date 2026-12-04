'use strict'
// 判官：把候选放到沙箱 lib/dispatcher/fixed-queue.js，跑上游 test/fixed-queue.js
// 用法：node judge.cjs <候选文件> [json]
// 输出：{"tests":N,"passed":N,"failed":N,"failNames":[...]}
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const cp = require('node:child_process')

const MINE = __dirname
const UD = path.resolve(MINE, '..', '..', '..', '_external', 'undici')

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
    const passed = num(/pass ([0-9]+)/)
    const failed = num(/fail ([0-9]+)/)
    const failNames = []
    for (const line of out.split(String.fromCharCode(10))) {
      if (line.indexOf('\u2716') >= 0 || line.indexOf('not ok') >= 0) failNames.push(line.trim().slice(0, 120))
    }
    const tests = passed + failed
    console.log(JSON.stringify({ tests, passed, failed, failNames }))
    process.exit(tests > 0 && failed === 0 ? 0 : 4)
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }) } catch (e) {}
  }
}
main()
