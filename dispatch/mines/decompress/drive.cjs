'use strict'
// decompress 深度驱动：比原判官多看 8 件事（多重编码/头处理/边界/分块/maxSize/跳过码）。
// 用法：node drive.cjs <候选 decompress.js>     （退出码 0 = 全绿）
// 设计纪律：每条断言都必须先在上游实现上跑绿，才算「测的是真契约」。
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const zlib = require('node:zlib')

const HERE = __dirname
const REPO = path.resolve(HERE, '..', '..', '..')
const UPLIB = path.join(REPO, '_external', 'undici', 'lib')

function sandbox (cand) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dec-drive-'))
  fs.mkdirSync(path.join(dir, 'lib', 'interceptor'), { recursive: true })
  for (const d of fs.readdirSync(UPLIB)) {
    if (d === 'interceptor') continue
    fs.symlinkSync(path.join(UPLIB, d), path.join(dir, 'lib', d), 'junction')
  }
  fs.copyFileSync(cand, path.join(dir, 'lib', 'interceptor', 'decompress.js'))
  return dir
}

let pass = 0
let fail = 0
const fails = []
function ok (name, cond, extra) {
  if (cond) { pass++; console.log('  ok   ' + name) } else {
    fail++
    const line = name + (extra === undefined ? '' : '  ' + JSON.stringify(extra))
    fails.push(line)
    console.log('  FAIL ' + line)
  }
}

// 推一次完整响应给候选 handler，返回 {chunks, ended, err, headers}
function push (factory, opts, res) {
  return new Promise((resolve) => {
    const st = { chunks: [], ended: false, err: null, headers: null, started: false }
    let wrapped
    try {
      wrapped = factory(opts || {})((o, h) => h)
    } catch (e) {
      resolve({ ...st, err: e, startThrow: true })
      return
    }
    const inner = {
      onResponseStart (_c, status, headers) { st.started = true; st.status = status; st.headers = headers; return true },
      onResponseData (_c, chunk) { st.chunks.push(Buffer.from(chunk)); return true },
      onResponseEnd () { st.ended = true; resolve(st) },
      onResponseError (_c, err) { st.err = err; resolve(st) },
      onError (_c, err) { st.err = err; resolve(st) },
    }
    let handler
    try { handler = wrapped({ method: 'GET', path: '/', headers: {} }, inner) } catch (e) { resolve({ ...st, err: e }); return }
    if (!handler || typeof handler.onResponseStart !== 'function') { resolve({ ...st, err: new Error('dispatch 没返回 handler') }); return }
    const ctrl = { paused: false, target: null, rawHeaders: null }
    try {
      handler.onResponseStart(ctrl, res.status || 200, res.headers || {}, 'OK')
      for (const part of res.parts || []) handler.onResponseData(ctrl, part)
      handler.onResponseEnd(ctrl, {})
    } catch (e) { st.err = st.err || e; resolve(st); return }
    setTimeout(() => resolve(st), 2500)
  })
}

async function main () {
  const cand = path.resolve(process.argv[2] || '')
  if (!fs.existsSync(cand)) { console.log('  FAIL 候选不存在  ' + cand); process.exit(2) }
  const dir = sandbox(cand)
  const mod = require(path.join(dir, 'lib', 'interceptor', 'decompress.js'))
  const factory = typeof mod === 'function' ? mod : mod.default
  const text = 'hello decompress world, 深度驱动'
  const raw = Buffer.from(text)

  // 1 单个 gzip
  let r = await push(factory, {}, { headers: { 'content-encoding': 'gzip' }, parts: [zlib.gzipSync(raw)] })
  ok('gzip 解压出原文', Buffer.concat(r.chunks).toString() === text && r.ended, r.err && String(r.err.message))

  // 2 分块（两段各一半压缩流）
  const gz = zlib.gzipSync(raw)
  const cut = Math.floor(gz.length / 2)
  r = await push(factory, {}, { headers: { 'content-encoding': 'gzip' }, parts: [gz.subarray(0, cut), gz.subarray(cut)] })
  ok('压缩流分两段也能拼出来', Buffer.concat(r.chunks).toString() === text && r.ended, r.err && String(r.err.message))

  // 3 多重编码：content-encoding: gzip, br  → 先 br 解再 gzip 解（逆序）
  const multi = zlib.brotliCompressSync(zlib.gzipSync(raw))
  r = await push(factory, {}, { headers: { 'content-encoding': 'gzip, br' }, parts: [multi] })
  ok('多重编码按逆序解码', Buffer.concat(r.chunks).toString() === text, r.err && String(r.err.message))

  // 4 identity 透传
  r = await push(factory, {}, { headers: { 'content-encoding': 'identity' }, parts: [raw] })
  ok('identity 原样透传', Buffer.concat(r.chunks).toString() === text)

  // 5 无 content-encoding 头也透传
  r = await push(factory, {}, { headers: {}, parts: [raw] })
  ok('没有 content-encoding 时透传', Buffer.concat(r.chunks).toString() === text)

  // 6 默认抹掉 content-encoding / content-length
  r = await push(factory, {}, { headers: { 'content-encoding': 'gzip', 'content-length': '40' }, parts: [zlib.gzipSync(raw)] })
  const h = r.headers || {}
  const hasEnc = Object.keys(h).some((k) => k.toLowerCase() === 'content-encoding')
  const hasLen = Object.keys(h).some((k) => k.toLowerCase() === 'content-length')
  ok('默认抹掉 content-encoding 与 content-length', r.started === true && !hasEnc && !hasLen, { started: r.started, hasEnc, hasLen })

  // 7 preserveHeaders: true 保留头
  r = await push(factory, { preserveHeaders: true }, { headers: { 'content-encoding': 'gzip', 'content-length': '40' }, parts: [zlib.gzipSync(raw)] })
  const h2 = r.headers || {}
  ok('preserveHeaders=true 保留 content-encoding', Object.keys(h2).some((k) => k.toLowerCase() === 'content-encoding'), h2)

  // 8 maxSize 超限要报错（不能静默截断）
  r = await push(factory, { maxSize: 4 }, { headers: { 'content-encoding': 'gzip' }, parts: [zlib.gzipSync(raw)] })
  const overErr = r.err || (r.chunks.length ? null : new Error('既没报错也没数据'))
  ok('maxSize 超限会报错且不是随便一个错', !!r.err && r.chunks.length === 0 && /maxSize|exceeded|exceed/i.test(String(r.err.message)), r.err ? 'err=' + String(r.err.message).slice(0, 60) : 'no-err chunks=' + r.chunks.length)

  // 9 204 不解压也不报错
  r = await push(factory, {}, { status: 204, headers: { 'content-encoding': 'gzip' }, parts: [] })
  ok('204 无 body 不报错', !r.err && r.ended, r.err && String(r.err.message))

  console.log('  ' + pass + ' 通过 / ' + fail + ' 失败')
  process.exit(fail ? 1 : 0)
}

main().catch((e) => { console.log('  FAIL 驱动自身异常  ' + (e && e.message)); process.exit(1) })
