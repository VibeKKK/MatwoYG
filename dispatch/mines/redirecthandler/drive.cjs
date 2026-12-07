'use strict'

// 自造判官（真值来源 'self'）：上游 undici 没有可绑定的 redirect 测试
// （test/redirect-request.js / redirect-stream.js / redirect-pipeline.js 全要真服务器），
// 所以这里按 RFC 7231 §6.4 + undici 源码语义自己写。
// 用法：node drive.cjs <candidate.cjs>
// 输出：最后一行 {"passed":N,"total":M,"fail":[...]}
// 22 条：19 条覆盖跳转语义 + 3 条覆盖 body 形态边界（变异审计抓出的盲区）

const path = require('node:path')

const CAND = path.resolve(process.argv[2] || path.join(__dirname, '..', '..', 'exp', 'redirect', 'redirect-handler.cjs'))
const RedirectHandler = require(CAND)

const results = []
function check (name, fn) {
  try {
    const ok = fn() === true
    results.push({ name, ok })
  } catch (err) {
    results.push({ name, ok: false, why: String(err && err.message || err) })
  }
}

function isInvalidArg (err) {
  return err && err.name === 'InvalidArgumentError'
}

function makeFake () {
  const calls = []
  const dispatch = (opts, handler) => { calls.push({ opts: { ...opts, headers: opts.headers }, handler }) }
  return { dispatch, calls }
}

function newHandler (opts, max, finalHandler) {
  const fake = makeFake()
  const h = new RedirectHandler(fake.dispatch, max, opts, finalHandler)
  return { h, fake }
}

const collect = () => {
  const seen = { start: null, data: [], end: 0 }
  return {
    seen,
    handler: {
      onResponseStart (c, status, headers) { seen.start = { status, headers } },
      onResponseData (c, chunk) { seen.data.push(chunk) },
      onResponseEnd () { seen.end++ },
      onResponseError () {}
    }
  }
}

// 1–3 构造期校验
check('buildDispatch 拒绝非整数 maxRedirections', () => {
  try { RedirectHandler.buildDispatch({ dispatch () {} }, 1.5); return false } catch (e) { return isInvalidArg(e) }
})
check('buildDispatch 拒绝负数 maxRedirections', () => {
  try { RedirectHandler.buildDispatch({ dispatch () {} }, -1); return false } catch (e) { return isInvalidArg(e) }
})
check('throwOnMaxRedirect 非布尔要抛', () => {
  try {
    new RedirectHandler(() => {}, 3, { method: 'GET', path: '/', origin: 'http://a.test', throwOnMaxRedirect: 'yes' }, {})
    return false
  } catch (e) { return isInvalidArg(e) }
})

// 4 302 + POST → GET，且 content-* 全剥
check('302 POST→GET 且剥掉 content-*', () => {
  const { seen, handler } = collect()
  const { h, fake } = newHandler({
    method: 'POST',
    path: '/from',
    origin: 'http://a.test',
    headers: { host: 'a.test', 'content-type': 'application/json', 'content-length': '2', accept: '*/*' }
  }, 3, handler)
  h.onResponseStart({}, 302, { location: '/to' })
  h.onResponseEnd({})
  const next = fake.calls[0].opts
  const names = next.headers.map((x) => String(x).toLowerCase())
  return next.method === 'GET' && next.body == null &&
    !names.includes('content-type') && !names.includes('content-length') &&
    names.includes('accept') && next.path === '/to'
})

// 5 303 + PUT → GET
check('303 PUT→GET 且剥 content-*', () => {
  const { handler } = collect()
  const { h, fake } = newHandler({ method: 'PUT', path: '/a', origin: 'http://a.test', headers: { 'content-type': 'text/plain', 'x-keep': '1' } }, 3, handler)
  h.onResponseStart({}, 303, { location: '/b' })
  h.onResponseEnd({})
  const o = fake.calls[0].opts
  return o.method === 'GET' && o.headers.map(String).map((s) => s.toLowerCase()).includes('x-keep')
})

// 6 303 + HEAD 保持 HEAD
check('303 HEAD 保持 HEAD', () => {
  const { handler } = collect()
  const { h, fake } = newHandler({ method: 'HEAD', path: '/a', origin: 'http://a.test', headers: {} }, 3, handler)
  h.onResponseStart({}, 303, { location: '/b' })
  h.onResponseEnd({})
  return fake.calls[0].opts.method === 'HEAD'
})

// 7 307 保留方法与 body
check('307 保留方法与 body', () => {
  const { handler } = collect()
  const { h, fake } = newHandler({ method: 'POST', path: '/a', origin: 'http://a.test', headers: { 'content-type': 'text/plain' }, body: 'payload' }, 3, handler)
  h.onResponseStart({}, 307, { location: '/b' })
  h.onResponseEnd({})
  const o = fake.calls[0].opts
  return o.method === 'POST' && o.body === 'payload' &&
    o.headers.map(String).map((s) => s.toLowerCase()).includes('content-type')
})

// 8 跨源剥凭据头与 host
check('跨源重定向剥 authorization/cookie/proxy-authorization/host', () => {
  const { handler } = collect()
  const { h, fake } = newHandler({
    method: 'GET',
    path: '/a',
    origin: 'http://a.test',
    headers: { host: 'a.test', authorization: 'Bearer x', cookie: 's=1', 'proxy-authorization': 'Basic y', 'x-keep': '1' }
  }, 3, handler)
  h.onResponseStart({}, 302, { location: 'http://b.test/b' })
  h.onResponseEnd({})
  const names = fake.calls[0].opts.headers.map(String).map((s) => s.toLowerCase())
  return !names.includes('authorization') && !names.includes('cookie') &&
    !names.includes('proxy-authorization') && !names.includes('host') && names.includes('x-keep')
})

// 9 同源保留 authorization（只剥 host）
check('同源重定向保留 authorization，只剥 host', () => {
  const { handler } = collect()
  const { h, fake } = newHandler({ method: 'GET', path: '/a', origin: 'http://a.test', headers: { host: 'a.test', authorization: 'Bearer x' } }, 3, handler)
  h.onResponseStart({}, 302, { location: '/b' })
  h.onResponseEnd({})
  const names = fake.calls[0].opts.headers.map(String).map((s) => s.toLowerCase())
  return names.includes('authorization') && !names.includes('host')
})

// 10 stripHeadersOnRedirect
check('stripHeadersOnRedirect 指定的头被剥', () => {
  const { handler } = collect()
  const { h, fake } = newHandler({ method: 'GET', path: '/a', origin: 'http://a.test', headers: { 'x-secret': '1', 'x-keep': '1' }, stripHeadersOnRedirect: ['x-secret'] }, 3, handler)
  h.onResponseStart({}, 302, { location: '/b' })
  h.onResponseEnd({})
  const names = fake.calls[0].opts.headers.map(String).map((s) => s.toLowerCase())
  return !names.includes('x-secret') && names.includes('x-keep')
})

// 11 stripHeadersOnCrossOriginRedirect 只在跨源生效
check('stripHeadersOnCrossOriginRedirect 只在跨源剥', () => {
  const mk = (loc) => {
    const { handler } = collect()
    const { h, fake } = newHandler({ method: 'GET', path: '/a', origin: 'http://a.test', headers: { 'x-c': '1' }, stripHeadersOnCrossOriginRedirect: ['x-c'] }, 3, handler)
    h.onResponseStart({}, 302, { location: loc })
    h.onResponseEnd({})
    return fake.calls[0].opts.headers.map(String).map((s) => s.toLowerCase()).includes('x-c')
  }
  return mk('/b') === true && mk('http://b.test/b') === false
})

// 12 maxRedirections=0 → 不跟，直接转发
check('maxRedirections=0 时 3xx 原样转发', () => {
  const { seen, handler } = collect()
  const { h, fake } = newHandler({ method: 'GET', path: '/a', origin: 'http://a.test', headers: {} }, 0, handler)
  h.onResponseStart({}, 302, { location: '/b' })
  h.onResponseEnd({})
  return fake.calls.length === 0 && seen.start && seen.start.status === 302
})

// 13 到上限 + throwOnMaxRedirect → MaxRedirectsError
check('到上限且 throwOnMaxRedirect 抛 MaxRedirectsError', () => {
  const { handler } = collect()
  const { h } = newHandler({ method: 'GET', path: '/a', origin: 'http://a.test', headers: {}, throwOnMaxRedirect: true }, 0, handler)
  try { h.onResponseStart({}, 302, { location: '/b' }); return false } catch (e) { return e && e.name === 'MaxRedirectsError' }
})

// 14 3xx 无 Location → 转发
check('3xx 没有 Location 时转发', () => {
  const { seen, handler } = collect()
  const { h, fake } = newHandler({ method: 'GET', path: '/a', origin: 'http://a.test', headers: {} }, 3, handler)
  h.onResponseStart({}, 301, {})
  h.onResponseEnd({})
  return fake.calls.length === 0 && seen.start && seen.start.status === 301
})

// 15 200 带 Location 不是重定向
check('200 带 Location 不重定向', () => {
  const { seen, handler } = collect()
  const { h, fake } = newHandler({ method: 'GET', path: '/a', origin: 'http://a.test', headers: {} }, 3, handler)
  h.onResponseStart({}, 200, { location: '/b' })
  h.onResponseEnd({})
  return fake.calls.length === 0 && seen.start.status === 200
})

// 16 中间跳的 body 被吞，end 触发重新 dispatch
check('中间跳 body 不转发，onResponseEnd 重新 dispatch', () => {
  const { seen, handler } = collect()
  const { h, fake } = newHandler({ method: 'GET', path: '/a', origin: 'http://a.test', headers: {} }, 3, handler)
  h.onResponseStart({}, 302, { location: '/b' })
  h.onResponseData({}, Buffer.from('IGNORED'))
  h.onResponseEnd({})
  return seen.data.length === 0 && seen.end === 0 && fake.calls.length === 1
})

// 17 history 记录跳转 URL
check('history 记录每一跳的 URL', () => {
  const { handler } = collect()
  const { h } = newHandler({ method: 'GET', path: '/a?x=1', origin: 'http://a.test', headers: {} }, 3, handler)
  h.onResponseStart({}, 302, { location: '/b' })
  return h.history.length === 1 && h.history[0].toString() === 'http://a.test/a?x=1'
})

// 18 死循环检测（上游语义：history 先压入本跳，再比对 → 指回自身当场就抛）
check('指回当前 URL 立即报 Redirect loop', () => {
  const { handler } = collect()
  const { h } = newHandler({ method: 'GET', path: '/a', origin: 'http://a.test', headers: {} }, 3, handler)
  try { h.onResponseStart({}, 302, { location: '/a' }); return false } catch (e) {
    return isInvalidArg(e) && /Redirect loop detected/.test(e.message)
  }
})

// 19 头部用 [[n,v]] 形态时跨源剥离同样生效
check('数组对形态 [[k,v]] 的跨源剥离生效', () => {
  const { handler } = collect()
  const { h, fake } = newHandler({ method: 'GET', path: '/a', origin: 'http://a.test', headers: [['authorization', 'Bearer x'], ['x-keep', '1']] }, 3, handler)
  h.onResponseStart({}, 302, { location: 'http://b.test/b' })
  h.onResponseEnd({})
  const names = fake.calls[0].opts.headers.map(String).map((s) => s.toLowerCase())
  return !names.includes('authorization') && names.includes('x-keep')
})

// 20 POST 无 body（body 为 null）遇 301 不许炸：isStream(null) 必须是假，
//    写成 `v != null || …` 就会对 null 调 destroy 抛 TypeError —— 这是变异审计抓到的盲区。
check('POST 无 body（null）跟 301 不抛且改成 GET', () => {
  const { handler } = collect()
  const { h, fake } = newHandler({ method: 'POST', path: '/a', origin: 'http://a.test', body: null, headers: [] }, 3, handler)
  h.onResponseStart({}, 301, { location: '/b' })
  h.onResponseEnd({})
  return fake.calls.length === 1 && fake.calls[0].opts.method === 'GET'
})

// 21 非流对象作 body（没有 pipe、没有 destroy）遇 303 也不许炸
check('普通对象作 body 跟 303 不抛', () => {
  const { handler } = collect()
  const { h, fake } = newHandler({ method: 'POST', path: '/a', origin: 'http://a.test', body: { a: 1 }, headers: [] }, 3, handler)
  h.onResponseStart({}, 303, { location: '/b' })
  h.onResponseEnd({})
  return fake.calls.length === 1 && fake.calls[0].opts.method === 'GET'
})

// 22 已被读过（disturbed）的 body 不许再跟随：disturbed 判定写成 === false 就会跟
check('body 已 disturbed 时不跟随跳转', () => {
  let seen = 0
  const fake = { dispatch: () => { seen++ }, calls: [] }
  const body = { disturbed: true }
  const h = new RedirectHandler(fake.dispatch, 3, { method: 'POST', path: '/a', origin: 'http://a.test', body, headers: [] }, { onResponseStart () {}, onResponseData () {}, onResponseEnd () {} })
  h.onResponseStart({}, 307, { location: '/b' })
  h.onResponseEnd({})
  return seen === 0
})

const failed = results.filter((r) => !r.ok)
console.log(JSON.stringify({
  passed: results.length - failed.length,
  total: results.length,
  fail: failed.map((r) => r.name + (r.why ? ` ← ${r.why}` : ''))
}))
process.exit(failed.length ? 1 : 0)
