'use strict'
// dlv 判官：上游 test.js 用裸 assert + require('.')，没有测试框架。
// 沙箱里只放 candidate（当 index.js）与 test.js，跑 `node test.js`：
//   退出码 0  → 全部断言通过（total = 静态数出的 assert 调用数）
//   非 0      → 0 通过（assert 在第一个失败处抛出，本来就没有中间态）
// 这是二元判官：诚实标为「形状+行为」粗判，不做逐条细分。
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

function countAsserts (text) {
  let n = 0
  for (const line of text.split(String.fromCharCode(10))) {
    const t = line.trim()
    if (t.indexOf('//') === 0) continue
    if (t.indexOf('require(') >= 0) continue
    const idx = t.indexOf('assert')
    if (idx < 0) continue
    const after = t.slice(idx + 6)
    if (after.indexOf('(') === 0 || after.indexOf('.') === 0) n++
  }
  return n
}

function run (implFile) {
  const testText = fs.readFileSync(path.join(HERE, 'upstream', 'test.js'), 'utf8')
  const total = countAsserts(testText)
  const box = fs.mkdtempSync(path.join(os.tmpdir(), 'mine-dlv-'))
  const implText = fs.readFileSync(implFile, 'utf8')
  // 上游 index.js 是 ESM（export default）。测试用 require('.'), 而 require(esm) 拿到的是命名空间对象，
  // 直接调会 TypeError —— 所以 ESM 候选要转一层 CJS 壳，否则「参考实现也红」，看起来像尺子坏了。
  if (implText.indexOf('export default') >= 0) {
    fs.copyFileSync(implFile, path.join(box, 'impl.mjs'))
    fs.writeFileSync(
      path.join(box, 'index.js'),
      "module.exports = require('./impl.mjs').default;" + String.fromCharCode(10)
    )
  } else {
    fs.copyFileSync(implFile, path.join(box, 'index.js'))
  }
  fs.copyFileSync(path.join(HERE, 'upstream', 'test.js'), path.join(box, 'test.js'))
  fs.writeFileSync(path.join(box, 'package.json'), JSON.stringify({ name: 'dlv-sandbox', version: '1.0.0' }))
  const r = spawnSync(process.execPath, ['test.js'], { cwd: box, encoding: 'utf8', timeout: 60000 })
  const out = (r.stdout || '') + (r.stderr || '')
  fs.rmSync(box, { recursive: true, force: true })
  const ok = r.status === 0
  return { total, passed: ok ? total : 0, failed: ok ? 0 : total, out, status: r.status }
}

// --drive 追加 12 条深度断言（null/false/0/'' 都算有值、中途断掉不抛、key 为 null 也抛、数组里数字索引、不改原对象）
function driveExtra (candFile) {
  const r = spawnSync(process.execPath, [path.join(HERE, 'drive.cjs'), path.resolve(candFile)], { encoding: 'utf8', timeout: 120000 })
  const out = (r.stdout || '') + (r.stderr || '')
  const m = out.match('([0-9]+) 通过 / ([0-9]+) 失败')
  if (!m) return { passed: 0, failed: 12, names: ['深度驱动没跑起来：' + out.slice(0, 120)] }
  const names = out.split(String.fromCharCode(10)).filter((l) => l.indexOf('FAIL') >= 0).map((l) => l.trim().slice(0, 120))
  return { passed: Number(m[1]), failed: Number(m[2]), names }
}

const target = process.argv[2]
const wantDrive = !process.argv.includes('--no-drive')
const mode = process.argv[3] && process.argv[3] !== '--drive' ? process.argv[3] : 'json'
if (!target) {
  process.stderr.write('用法：node judge.cjs <候选文件> [json|raw] [--drive]' + String.fromCharCode(10))
  process.exit(2)
}
const res = run(target)
if (wantDrive) {
  const d = driveExtra(target)
  res.total += d.passed + d.failed
  res.passed += d.passed
  res.failed += d.failed
  res.driveFail = d.names
  if (d.failed > 0) res.firstError = (res.firstError ? res.firstError + ' | ' : '') + d.names.slice(0, 3).join(' | ')
}
if (mode === 'raw') {
  process.stdout.write(res.out)
} else {
  if (!res.total) {
    process.stdout.write(JSON.stringify({ error: '没数出断言数（判官自身问题）' }) + String.fromCharCode(10))
    process.exit(4)
  }
  process.stdout.write(JSON.stringify({ tests: res.total, passed: res.passed, failed: res.failed, status: res.status, firstError: res.failed ? res.out.split(String.fromCharCode(10)).filter(Boolean).slice(0, 3).join(' | ') : '', driveFail: res.driveFail || [] }) + String.fromCharCode(10))
}
