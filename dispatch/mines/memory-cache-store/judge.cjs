'use strict'
// 外部判官（undici 自带的 test/cache-interceptor/memory-cache-store-tests.js，作者不是我们）。
// 契约：node judge.cjs <candidate-file> → 最后一行 {"passed","total","fail"}
//
// 沙箱要点：
// 1) 整个 lib/ 复制过去（2MB）—— memory-cache-store 经 lib/util/cache.js → lib/core/util.js
//    再拉 lib/util/timers.js，逐个补依赖踩了三次才干净；整包复制一次解决，且隔离性更好。
// 2) node_modules 用 junction（目录）—— 测试要 @sinonjs/fake-timers。文件不能 symlink。
// 3) 只替换 lib/cache/memory-cache-store.js，其余 lib 保持上游原样：这样「变红」只可能是
//    候选的错，不是我们搬漏了依赖。
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
// 判官自己 spawn `node --test` 时必须先清掉这个变量：我们的回归闸本身就是 node --test，
// 它会把 NODE_TEST_CONTEXT 传给子进程，子进程再跑 --test 就「跳过一切并退 0」，
// 判官于是恒报「没读到汇总行」——同一坑第五次，这次一次性在全部判官里堵掉。
delete process.env.NODE_TEST_CONTEXT
if (typeof process.env.NODE_OPTIONS === 'string') {
  process.env.NODE_OPTIONS = process.env.NODE_OPTIONS.replace(/--testS*/g, '').trim()
}


const HERE = __dirname
const UNDICI = path.resolve(HERE, '..', '..', '..', '_external', 'undici')
const TESTS = ['memory-cache-store-tests.js', 'cache-store-test-utils.js']
const RUNNER = 'test/cache-interceptor/memory-cache-store-tests.js'
const TIMEOUT = Number(process.env.JUDGE_TIMEOUT || 300000)

function fail (why, total) {
  console.log(JSON.stringify({ passed: 0, total: total || 0, fail: [why] }))
  process.exit(0)
}

const artifact = process.argv[2]
if (!artifact || !fs.existsSync(artifact)) fail('候选文件不存在')

// --drive 追加 17 条边界断言（单条上限的「等于算过」/ Vary 双记录 / 过期 / isFull 复位 / delete 校验）
const DRIVE = !process.argv.includes('--no-drive')
function driveExtra (cand) {
  const r = spawnSync(process.execPath, [path.join(HERE, 'drive.cjs'), path.resolve(cand)], { encoding: 'utf8', timeout: TIMEOUT })
  const out = String(r.stdout || '')
  const m = out.match(/(\d+) 通过 \/ (\d+) 失败/)
  if (!m) return { pass: 0, fail: 17, names: ['深度驱动没跑起来：' + String(r.stderr || out).slice(0, 120)] }
  const names = out.split('\n').filter((l) => l.startsWith('FAIL')).map((l) => l.trim().slice(0, 90))
  return { pass: Number(m[1]), fail: Number(m[2]), names }
}

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'judge-cache-'))
let keep = false
try {
  fs.cpSync(path.join(UNDICI, 'lib'), path.join(sandbox, 'lib'), { recursive: true })
  fs.mkdirSync(path.join(sandbox, 'test', 'cache-interceptor'), { recursive: true })
  for (const f of TESTS) {
    fs.copyFileSync(path.join(UNDICI, 'test', 'cache-interceptor', f), path.join(sandbox, 'test', 'cache-interceptor', f))
  }
  fs.writeFileSync(path.join(sandbox, 'package.json'), JSON.stringify({ name: 'slice', private: true }))
  fs.copyFileSync(artifact, path.join(sandbox, 'lib', 'cache', 'memory-cache-store.js'))
  try {
    fs.symlinkSync(path.join(UNDICI, 'node_modules'), path.join(sandbox, 'node_modules'), 'junction')
  } catch (e) {
    fail('依赖装不上（junction 失败：' + (e.code || e.message) + '）')
  }

  const r = spawnSync(process.execPath, [RUNNER], { cwd: sandbox, encoding: 'utf8', timeout: TIMEOUT })
  const out = String(r.stdout || '') + String(r.stderr || '')
  const passM = out.match(/pass (\d+)/)
  const failM = out.match(/fail (\d+)/)
  if (!passM && !failM) {
    fail('判官没跑出汇总（' + (r.error ? r.error.code : 'exit ' + r.status) + '）：' + out.trim().split('\n').slice(-2).join(' | ').slice(0, 160))
  }
  const passed = Number(passM ? passM[1] : 0)
  const failed = Number(failM ? failM[1] : 0)
  const names = out.split('\n').filter((l) => /^\s*✖ /.test(l)).map((l) => l.trim().replace(/^✖\s*/, '').slice(0, 90))
  if (process.env.JUDGE_KEEP === '1') keep = true

  if (!DRIVE) {
    console.log(JSON.stringify({ passed, total: passed + failed, fail: names.slice(0, 12), detail: { pass: passed, fail: failed, exit: r.status } }))
    return
  }
  const d = driveExtra(artifact)
  console.log(JSON.stringify({
    passed: passed + d.pass,
    total: passed + failed + d.pass + d.fail,
    fail: names.concat(d.names).slice(0, 14),
    detail: { shape: passed, shapeFail: failed, drive: d.pass, driveFail: d.fail, exit: r.status }
  }))
} finally {
  if (!keep) { try { fs.rmSync(sandbox, { recursive: true, force: true }) } catch {} }
  else console.error('JUDGE_KEEP sandbox: ' + sandbox)
}
