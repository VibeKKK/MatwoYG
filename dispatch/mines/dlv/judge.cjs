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

const target = process.argv[2]
const mode = process.argv[3] || 'json'
if (!target) {
  process.stderr.write('用法：node judge.cjs <候选文件> [json|raw]' + String.fromCharCode(10))
  process.exit(2)
}
const res = run(target)
if (mode === 'raw') {
  process.stdout.write(res.out)
} else {
  if (!res.total) {
    process.stdout.write(JSON.stringify({ error: '没数出断言数（判官自身问题）' }) + String.fromCharCode(10))
    process.exit(4)
  }
  process.stdout.write(JSON.stringify({ tests: res.total, passed: res.passed, failed: res.failed, status: res.status, firstError: res.failed ? res.out.split(String.fromCharCode(10)).filter(Boolean).slice(0, 3).join(' | ') : '' }) + String.fromCharCode(10))
}
