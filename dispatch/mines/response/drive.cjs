'use strict'
// response 深度驱动：在原有 9 条之下再看 9 件真行为（body 流/json/blob/多路 clone/已读后 clone/静态 error/statusText/type）。
// 纪律：每条都必须先在上游实现上跑绿，才算测的是真契约。
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const HERE = __dirname
const REPO = path.resolve(HERE, '..', '..', '..')
const UPLIB = path.join(REPO, '_external', 'undici', 'lib')

function sandbox (cand) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resp-drive-'))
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

let pass = 0
let fail = 0
function ok (name, cond, extra) {
  if (cond) { pass++; console.log('  ok   ' + name) } else { fail++; console.log('  FAIL ' + name + (extra === undefined ? '' : '  ' + JSON.stringify(extra))) }
}

async function main () {
  const cand = path.resolve(process.argv[2] || '')
  if (!fs.existsSync(cand)) { console.log('  FAIL 候选不存在  ' + cand); process.exit(2) }
  let M
  try {
    M = require(path.join(sandbox(cand), 'lib', 'web', 'fetch', 'response.js'))
  } catch (e) {
    // 加载即失败（空壳常这样）：如实记 0/9，不要当成「驱动自身异常」
    for (const n of ['body 是流', 'arrayBuffer', 'json', 'blob', 'clone 双读', '读后 clone 抛错', 'statusText', 'type', 'error()', '普通对象 body', '299 上界']) {
      console.log('  FAIL ' + n + '  加载失败：' + String(e && e.message).slice(0, 80))
    }
    console.log('  0 通过 / ' + names.length + ' 失败')
    process.exit(1)
  }
  const R = M.Response || M.default
  if (typeof R !== 'function') { console.log('  FAIL 没有导出 Response'); process.exit(1) }
  // 构造就失败（空壳常这样）：也是 0/9，不是「驱动自身异常」
  try { void new R('probe') } catch (e) {
    const names = ['body 是流', 'arrayBuffer', 'json', 'blob', 'clone 双读', '读后 clone 抛错', 'statusText', 'type', 'error()', '普通对象 body', '299 上界']
    for (const n of names) console.log('  FAIL ' + n + '  构造失败：' + String(e && e.message).slice(0, 80))
    console.log('  0 通过 / ' + names.length + ' 失败')
    process.exit(1)
  }

  // 1 body 是流，初始未读
  const r1 = new R('hello')
  ok('body 是 ReadableStream 且初始未用', r1.body && typeof r1.body.getReader === 'function' && r1.bodyUsed === false, { hasBody: !!r1.body, used: r1.bodyUsed })

  // 2 arrayBuffer 拿到正确字节
  const r2 = new R('abc')
  const ab = await r2.arrayBuffer()
  ok('arrayBuffer 字节正确', ab instanceof ArrayBuffer && Buffer.from(ab).toString() === 'abc')

  // 3 json() 解析
  const r3 = new R(JSON.stringify({ a: 1 }), { headers: { 'content-type': 'application/json' } })
  const j = await r3.json()
  ok('json() 解析出对象', j && j.a === 1, j)

  // 4 blob() 的 type 来自 content-type
  const r4 = new R('xyz', { headers: { 'content-type': 'text/plain' } })
  const b = await r4.blob()
  ok('blob() 的 type 取自 content-type', typeof b.text === 'function' && String(b.type).indexOf('text/plain') === 0, String(b && b.type))

  // 5 clone 后原体仍可读（tee 两路）
  const r5 = new R('dup')
  const c5 = r5.clone()
  const [t1, t2] = await Promise.all([r5.text(), c5.text()])
  ok('clone 后原体与副本都读到原文', t1 === 'dup' && t2 === 'dup', { t1, t2 })

  // 6 已读之后再 clone 必须抛
  const r6 = new R('gone')
  await r6.text()
  let threw = null
  try { r6.clone() } catch (e) { threw = e }
  ok('读完 body 再 clone 抛错', !!threw && threw.name === 'TypeError', threw && threw.name)

  // 7 statusText 默认空串，给了就用给的
  const r7a = new R('x')
  const r7b = new R('x', { status: 201, statusText: 'Created' })
  ok('statusText 默认空、可指定', r7a.statusText === '' && r7b.statusText === 'Created', { a: r7a.statusText, b: r7b.statusText })

  // 8 type 默认 'default'
  const r8 = new R('x')
  ok("type 默认 'default'", r8.type === 'default', r8.type)

  // 9 静态 Response.error() → type 'error'、status 0
  const re = typeof R.error === 'function' ? R.error() : null
  ok("静态 error() 给出 type='error' 且 status 0", !!re && re.type === 'error' && re.status === 0, re && { type: re.type, status: re.status })

  // 变异审计挖出来的两条盲区（2026-12-07）
  // 变异审计挖出来的盲区（2026-12-07）：普通对象 body 的语义
  // 实测上游 new Response({a:1}).text() === "[object Object]" —— 不抛、按 String 处理；
  // 而 isStream 判定若写成 && 的反面（||），会把对象当流直接透传，text() 就不再是这个值。
  let objText = null
  try { objText = await new R({ a: 1 }).text() } catch (e) { objText = "抛:" + e.name }
  ok('普通对象 body 按 String 处理（不抛、不当流透传）', objText === '[object Object]', objText)
  // ok 的上界是 299 含等号：299 算成功、300 不算
  ok('299 算成功、300 不算（上界含等号）',
    new R('x', { status: 299 }).ok === true && new R('x', { status: 300 }).ok === false,
    new R('x', { status: 299 }).ok + '/' + new R('x', { status: 300 }).ok)

  console.log('  ' + pass + ' 通过 / ' + fail + ' 失败')
  process.exit(fail ? 1 : 0)
}

main().catch((e) => { console.log('  FAIL 驱动自身异常  ' + (e && e.message)); process.exit(1) })
