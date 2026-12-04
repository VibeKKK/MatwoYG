// proxy-agent dispatch 段驱动断言 —— 必须在矿脉沙箱根跑（require('./lib/...') 指向候选实现）。
// 假 client 只截参数、不联网；每条断言盯一个上游可观测语义。
const path = require('node:path')

const PA = require('./lib/dispatcher/proxy-agent.js')
const Agent = PA.ProxyAgent || PA

let pass = 0
let fail = 0
function ok (name, cond, extra) {
  if (cond) { pass++; console.log('  ok   ' + name) } else { fail++; console.log('  FAIL ' + name + (extra === undefined ? '' : '  ' + JSON.stringify(extra))) }
}

function mkAgent ({ token, headers, uri } = {}) {
  const seen = []
  const state = { injected: null, sent: null }
  const fake = {
    origin: 'http://proxy.local',
    dispatch (o, h) { state.sent = { o, h }; return 'SENTINEL' },
    close () { return Promise.resolve() },
    destroy (e) { return Promise.resolve(e) },
  }
  const opts = { uri: uri || 'http://127.0.0.1:9999', clientFactory: (origin, o) => { state.injected = { origin, o }; return fake } }
  if (token) opts.token = token
  if (headers) opts.headers = headers
  const a = new Agent(opts)
  return { a, state, seen }
}

const idx = (flat, name) => flat.findIndex((x) => String(x).toLowerCase() === name)

// 1) connect 回调被注入给 clientFactory
{
  const { state } = mkAgent({ token: 'T' })
  ok('clientFactory 收到 connect 回调', state.injected && typeof state.injected.o.connect === 'function')
}

// 2) 没有 host 时用 origin 的 host 补上
{
  const { a, state } = mkAgent({ token: 'T' })
  a.dispatch({ origin: 'http://target.local:81', path: '/p', method: 'GET', headers: ['a', 'b'] }, null)
  const flat = state.sent.o.headers
  ok('缺 host 时按 origin 补上', flat[idx(flat, 'host') + 1] === 'target.local:81', flat)
}

// 3) 已带 host 时不许覆盖（hasHostHeader）
{
  const { a, state } = mkAgent({ token: 'T' })
  a.dispatch({ origin: 'http://target.local', path: '/p', method: 'GET', headers: ['host', 'keep.local', 'a', 'b'] }, null)
  const flat = state.sent.o.headers
  ok('已有 host 时保持原值', flat[idx(flat, 'host') + 1] === 'keep.local', flat)
}

// 4) 不原地改动调用方传进来的 headers 数组
{
  const { a } = mkAgent({ token: 'T' })
  const mine = ['a', 'b']
  a.dispatch({ origin: 'http://target.local', path: '/p', method: 'GET', headers: mine }, null)
  ok('调用方的 headers 数组没被追加 host', idx(mine, 'host') === -1 && mine.length === 2, mine)
}

// 5) 配了 token 就带 proxy-authorization: Bearer
{
  const { a, state } = mkAgent({ token: 'T0K' })
  a.dispatch({ origin: 'http://target.local', path: '/p', method: 'GET', headers: ['a', 'b'] }, null)
  const flat = state.sent.o.headers
  ok('token 变成 Bearer', flat[idx(flat, 'proxy-authorization') + 1] === 'Bearer T0K', flat)
}

// 6) agent 级 headers 会合并进来，且调用方同名头优先
{
  const { a, state } = mkAgent({ token: 'T', headers: { 'x-agent': 'A', 'x-both': 'agent' } })
  a.dispatch({ origin: 'http://target.local', path: '/p', method: 'GET', headers: ['x-both', 'caller', 'a', 'b'] }, null)
  const flat = state.sent.o.headers
  ok('agent headers 合并', flat[idx(flat, 'x-agent') + 1] === 'A', flat)
  ok('调用方同名头优先', flat[idx(flat, 'x-both') + 1] === 'caller', flat)
}

// 7) 自己带 proxy-authorization 头时必须被拒（throwIfProxyAuthIsSent）
{
  const { a } = mkAgent({ token: 'T' })
  let threw = null
  try {
    a.dispatch({ origin: 'http://target.local', path: '/p', method: 'GET', headers: ['proxy-authorization', 'Basic x'] }, null)
  } catch (e) { threw = e }
  ok('自己带 proxy-authorization 会被拒', !!threw && /proxy-?authorization/i.test(String(threw.message)), threw && threw.message)
}

// 8) 其余字段透传不丢，且 origin/path 不被改写
{
  const { a, state } = mkAgent({ token: 'T' })
  a.dispatch({ origin: 'http://target.local', path: '/deep/p?q=1', method: 'POST', body: 'BODY', headers: ['a', 'b'] }, null)
  const o = state.sent.o
  ok('origin 与 path 原样透传', o.origin === 'http://target.local' && o.path === '/deep/p?q=1', { origin: o.origin, path: o.path })
  ok('method 与 body 原样透传', o.method === 'POST' && o.body === 'BODY', { method: o.method, body: o.body })
}

// 9) handler 原样给到 client，dispatch 返回值原样回给调用方
{
  const { a, state } = mkAgent({ token: 'T' })
  const handler = { onResponseStart () {} }
  const ret = a.dispatch({ origin: 'http://target.local', path: '/p', method: 'GET', headers: ['a', 'b'] }, handler)
  ok('handler 原样传下去', state.sent.h === handler)
  ok('dispatch 返回值透传', ret === 'SENTINEL', ret)
}

console.log('  ' + pass + ' 通过 / ' + fail + ' 失败')
process.exit(fail ? 1 : 0)
