'use strict'
// response.js 判官 —— 纯内存，不发请求：构造 Response 后断言派生字段与 clone/bodyUsed 语义。
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const HERE = __dirname
const REPO = path.resolve(HERE, '..', '..', '..')
const UPLIB = path.join(REPO, '_external', 'undici', 'lib')

function sandbox (cand) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resp-'))
  fs.mkdirSync(path.join(dir, 'lib', 'web', 'fetch'), { recursive: true })
  for (const d of fs.readdirSync(UPLIB)) {
    if (d === 'web') continue
    fs.symlinkSync(path.join(UPLIB, d), path.join(dir, 'lib', d), 'junction')
  }
  fs.mkdirSync(path.join(dir, 'lib', 'web'), { recursive: true })
  for (const d of fs.readdirSync(path.join(UPLIB, 'web'))) {
    if (d === 'fetch') continue
    fs.symlinkSync(path.join(UPLIB, 'web', d), path.join(dir, 'lib', 'web', d), 'junction')
  }
  fs.mkdirSync(path.join(dir, 'lib', 'web', 'fetch'), { recursive: true })
  for (const f of fs.readdirSync(path.join(UPLIB, 'web', 'fetch'))) {
    if (f === 'response.js') continue
    fs.copyFileSync(path.join(UPLIB, 'web', 'fetch', f), path.join(dir, 'lib', 'web', 'fetch', f))
  }
  fs.copyFileSync(cand, path.join(dir, 'lib', 'web', 'fetch', 'response.js'))
  return dir
}

async function run (cand) {
  const out = { tests: 0, passed: 0, failed: 0, fail: [] }
  let M
  try {
    M = require(path.join(sandbox(cand), 'lib', 'web', 'fetch', 'response.js'))
  } catch (e) {
    out.tests = 9; out.failed = 9; out.fail.push('加载失败：' + String(e.message).slice(0, 120))
    return out
  }
  const R = M.Response || M.default
  const cases = [
    ['导出 Response 类', () => { if (typeof R !== 'function') throw new Error('没有导出 Response') }],
    ['默认 200/ok', () => { const r = new R('hi'); if (r.status !== 200 || r.ok !== true) throw new Error(`status=${r.status} ok=${r.ok}`) }],
    ['404 → ok false', () => { const r = new R(null, { status: 404 }); if (r.ok !== false) throw new Error('ok=' + r.ok) }],
    ['204 → body null', () => { const r = new R(null, { status: 204 }); if (r.body !== null) throw new Error('body 不是 null') }],
    ['init.headers 生效', () => { const r = new R('x', { headers: { 'x-a': '1' } }); if (r.headers.get('x-a') !== '1') throw new Error('读不到 x-a') }],
    ['url 默认空、redirected false', () => { const r = new R('x'); if (r.url !== '' || r.redirected !== false) throw new Error(`url=${r.url} redir=${r.redirected}`) }],
    ['读 body 后 bodyUsed true', async () => { const r = new R('hello'); if (r.bodyUsed !== false) throw new Error('初始就 used'); await r.text(); if (r.bodyUsed !== true) throw new Error('读完仍 false') }],
    ['clone 后两边独立可读', async () => { const r = new R('abc'); const c = r.clone(); const [a, b] = await Promise.all([r.text(), c.text()]); if (a !== 'abc' || b !== 'abc') throw new Error(`a=${a} b=${b}`) }],
    ['非法状态码抛 RangeError', () => { try { new R(null, { status: 999 }); throw new Error('没抛') } catch (e) { if (e.name !== 'RangeError') throw new Error('抛的是 ' + e.name) } }]
  ]
  for (const [name, fn] of cases) {
    out.tests++
    try { await fn(); out.passed++ } catch (e) { out.failed++; out.fail.push(`${name}: ${String(e && e.message).slice(0, 120)}`) }
  }
  return out
}

const cand = process.argv[2]
const mode = process.argv[3] || 'json'
if (!cand) { console.error('用法：node judge.cjs <候选文件> [json|text]'); process.exit(2) }
run(cand).then((r) => {
  if (mode === 'json') console.log(JSON.stringify(r))
  else console.log(`response 判官：${r.passed}/${r.tests} 通过` + (r.fail.length ? '\n  ' + r.fail.join('\n  ') : ''))
  process.exit(r.failed === 0 ? 0 : 4)
}).catch((e) => { console.error('判官自身出错：' + String(e && e.message)); process.exit(5) })
