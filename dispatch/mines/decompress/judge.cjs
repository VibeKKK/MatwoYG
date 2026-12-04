'use strict'
// decompress 判官 —— 无需网络：假 dispatcher 把响应事件推给 interceptor 返回的 handler。
// 候选落地 lib/interceptor/decompress.js；lib 其余用 junction 指真仓，避免猜依赖。
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const zlib = require('node:zlib')
const { execFileSync } = require('node:child_process')

const HERE = __dirname
const REPO = path.resolve(HERE, '..', '..', '..')
const UPLIB = path.join(REPO, '_external', 'undici', 'lib')

function sandbox (cand) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dec-'))
  fs.mkdirSync(path.join(dir, 'lib', 'interceptor'), { recursive: true })
  for (const d of fs.readdirSync(UPLIB)) {
    if (d === 'interceptor') continue
    fs.symlinkSync(path.join(UPLIB, d), path.join(dir, 'lib', d), 'junction')
  }
  fs.copyFileSync(path.join(UPLIB, 'interceptor', 'decompress.js'), path.join(dir, 'lib', 'interceptor', 'decompress.js')) // 占位，下面覆盖
  fs.copyFileSync(cand, path.join(dir, 'lib', 'interceptor', 'decompress.js'))
  return dir
}

const CASES = [
  { name: 'gzip', enc: 'gzip', make: () => zlib.gzipSync(Buffer.from('hello decompress world')) },
  { name: 'deflate', enc: 'deflate', make: () => zlib.deflateSync(Buffer.from('deflate payload 12345')) },
  { name: 'br', enc: 'br', make: () => zlib.brotliCompressSync(Buffer.from('brotli payload abc')) },
  { name: 'identity-skip', enc: 'identity', make: () => Buffer.from('plain bytes') }
]

async function run (cand) {
  const dir = sandbox(cand)
  const out = { tests: 0, passed: 0, failed: 0, fail: [] }
  const mod = require(path.join(dir, 'lib', 'interceptor', 'decompress.js'))
  const factory = typeof mod === 'function' ? mod : mod.default
  if (typeof factory !== 'function') {
    out.fail.push('候选没有导出可调用的 createDecompressInterceptor')
    out.tests = CASES.length; out.failed = out.tests
    return out
  }
  for (const c of CASES) {
    out.tests++
    const body = c.make()
    const got = []
    let ended = false
    try {
      const wrapped = factory()((opts, handler) => handler)
      if (typeof wrapped !== 'function') throw new Error('interceptor 没返回 dispatch 函数')
      const inner = {
        onResponseStart () {},
        onResponseData (_c, chunk) { got.push(Buffer.from(chunk)) },
        onResponseEnd () { ended = true },
        onError () {}
      }
      const handler = wrapped({ method: 'GET', path: '/', headers: { 'content-encoding': c.enc } }, inner)
      if (!handler || typeof handler.onResponseStart !== 'function') throw new Error('dispatch 没返回 handler')
      const ctrl = { paused: false, target: null, rawHeaders: null }
      handler.onResponseStart(ctrl, 200, { 'content-encoding': c.enc }, 'OK')
      handler.onResponseData(ctrl, body)
      handler.onResponseEnd(ctrl, {})
      // 解压是异步流（zlib），给事件循环一点时间
      const deadline = Date.now() + 3000
      while (!ended && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 20))
      }
      const text = Buffer.concat(got).toString('utf8')
      const want = c.enc === 'identity' ? body.toString('utf8') : body.length >= 0 ? text : ''
      if (c.enc === 'identity') {
        if (text !== want) throw new Error(`identity 应原样透传，得到 ${JSON.stringify(text.slice(0, 20))}`)
      } else {
        // 期望：解压后是可读原文（非压缩字节）
        if (!/decompress|payload/.test(text)) throw new Error(`没解压出来，得到 ${JSON.stringify(text.slice(0, 24))}`)
      }
      out.passed++
    } catch (e) {
      out.failed++
      out.fail.push(`${c.name}: ${String(e && e.message).slice(0, 120)}`)
    }
  }
  return out
}

const cand = process.argv[2]
const mode = process.argv[3] || 'json'
if (!cand) {
  console.error('用法：node judge.cjs <候选文件> [json|text]')
  process.exit(2)
}
run(cand).then((r) => {
  if (mode === 'json') console.log(JSON.stringify(r))
  else console.log(`decompress 判官：${r.passed}/${r.tests} 通过` + (r.fail.length ? '\n  ' + r.fail.join('\n  ') : ''))
  process.exit(r.failed === 0 ? 0 : 4)
}).catch((e) => {
  console.error('判官自身出错：' + String(e && e.message))
  process.exit(5)
})
