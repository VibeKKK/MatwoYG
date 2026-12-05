'use strict'
// 深度驱动：15 条断言，打的是上游 test/errors.js（16 组 × 3 + 1）没覆盖的语义：
// Symbol.hasInstance 标记（防假阳性 instanceof）、name 与类名不一致的两个特例、
// code/data 的可选赋值、cause 透传、空串回落默认文案、stack 首行含 name。
// 纪律：先在上游实现上跑满，再拿来量我们。
const path = require('node:path')

const cand = path.resolve(process.argv[2])
const DRIVE_NAMES = [
  '导出 25+ 个类且都是 Error 子类', 'hasInstance 标记：普通 Error 不是 UndiciError',
  'hasInstance 标记：伪造原型的对象也不算', '子类 instanceof UndiciError',
  'RequestAbortedError 的 name 是 AbortError', 'WebAssemblyNotSupportedError 的 name 是 Error 且不算 UndiciError',
  'HTTPParserError 默认 code/data 都是 undefined', 'HTTPParserError 传 code/data 会加 HPE_ 前缀并把 data 转字符串',
  'RequestRetryError 带 statusCode/headers/data', 'ResponseError 的 bodyTruncated 默认 false 可置 true',
  'SecureProxyConnectionError 透传 cause', 'Socks5ProxyError 的 code 可覆盖',
  'MessageSizeExceededError 的 code 与默认文案', 'stack 首行含 name', '空串 message 回落默认文案',
]
let pass = 0
let fail = 0
const failNames = []
function ok (name, fn) {
  try { fn(); pass++; console.log('  ok   ' + name) } catch (e) { fail++; failNames.push(name + ': ' + (e && e.message)); console.log('  FAIL ' + name + '  ' + (e && e.message)) }
}
function eq (a, b, msg) { if (a !== b) throw new Error((msg || '') + ' 实得 ' + String(a) + ' 期望 ' + String(b)) }
function okv (v, msg) { if (!v) throw new Error(msg || '断言为假') }

let E
try {
  E = require(cand)
} catch (e) {
  for (const n of DRIVE_NAMES) console.log('  FAIL ' + n + '  加载失败：' + String(e && e.message).slice(0, 70))
  console.log('  0 通过 / ' + DRIVE_NAMES.length + ' 失败')
  process.exit(1)
}
if (!E || typeof E !== 'object') {
  for (const n of DRIVE_NAMES) console.log('  FAIL ' + n + '  没有导出对象')
  console.log('  0 通过 / ' + DRIVE_NAMES.length + ' 失败')
  process.exit(1)
}

ok('导出 25+ 个类且都是 Error 子类', () => {
  const keys = Object.keys(E).filter((k) => typeof E[k] === 'function')
  okv(keys.length >= 25, '只导出 ' + keys.length + ' 个类')
  // 不断言「无参可构造」：RequestRetryError / ResponseError / SecureProxyConnectionError
  // 的参数是解构的，无参会抛 —— 那是契约，不是缺陷。
  for (const k of keys) okv(E[k].prototype instanceof Error, k + ' 不是 Error 子类')
})
ok('hasInstance 标记：普通 Error 不是 UndiciError', () => {
  okv(!(new Error('x') instanceof E.UndiciError), '普通 Error 被判成 UndiciError')
})
ok('UndiciError 实例带 UND_ERR 标记（Symbol.for 可查）', () => {
  // 上游的 hasInstance 是「标记位」判定：只看 instance[Symbol.for('undici.error.UND_ERR')] === true，
  // 不是原型链判定 —— 所以 Object.create(proto) 也会为真，这里不去断言反例（那是它的设计）。
  okv(new E.UndiciError()[Symbol.for('undici.error.UND_ERR')] === true, '实例上没有 UND_ERR 标记')
  okv(!(new Error('x'))[Symbol.for('undici.error.UND_ERR')], '普通 Error 不该有标记')
})
ok('子类 instanceof UndiciError', () => {
  for (const k of ['ConnectTimeoutError', 'InvalidArgumentError', 'RequestAbortedError', 'SocketError']) {
    okv(new E[k]() instanceof E.UndiciError, k + ' 不是 UndiciError 实例')
  }
})
ok('RequestAbortedError 的 name 是 AbortError', () => {
  eq(new E.RequestAbortedError().name, 'AbortError')
})
ok('WebAssemblyNotSupportedError 的 name 是 Error 且不算 UndiciError', () => {
  const e = new E.WebAssemblyNotSupportedError()
  eq(e.name, 'Error')
  eq(e.code, 'ERR_WEBASSEMBLY_NOT_SUPPORTED')
  okv(!(e instanceof E.UndiciError), '它不该是 UndiciError')
})
ok('HTTPParserError 默认 code/data 都是 undefined', () => {
  const e = new E.HTTPParserError('HTTPParserError')
  eq(e.code, undefined)
  eq(e.data, undefined)
})
ok('HTTPParserError 传 code/data 会加 HPE_ 前缀并把 data 转字符串', () => {
  const e = new E.HTTPParserError('m', 'ERR_MISSING', Buffer.from('abc'))
  eq(e.code, 'HPE_ERR_MISSING')
  eq(e.data, 'abc')
})
ok('RequestRetryError 带 statusCode/headers/data', () => {
  const headers = { 'x-a': '1' }
  const data = { attempt: 2 }
  const e = new E.RequestRetryError(undefined, 429, { headers, data })
  eq(e.message, 'Request retry error')
  eq(e.statusCode, 429)
  eq(e.headers, headers)
  eq(e.data, data)
})
ok('ResponseError 的 bodyTruncated 默认 false 可置 true', () => {
  eq(new E.ResponseError(undefined, 500, { headers: {}, body: 'b' }).bodyTruncated, false)
  eq(new E.ResponseError(undefined, 500, { headers: {}, body: 'b', bodyTruncated: true }).bodyTruncated, true)
})
ok('SecureProxyConnectionError 透传 cause', () => {
  const cause = new Error('boom')
  const e = new E.SecureProxyConnectionError(cause)
  eq(e.cause, cause)
  eq(e.code, 'UND_ERR_PRX_TLS')
})
ok('Socks5ProxyError 的 code 可覆盖', () => {
  eq(new E.Socks5ProxyError('m', 'CUSTOM_CODE').code, 'CUSTOM_CODE')
  eq(new E.Socks5ProxyError().code, 'UND_ERR_SOCKS5')
})
ok('MessageSizeExceededError 的 code 与默认文案', () => {
  const e = new E.MessageSizeExceededError()
  eq(e.code, 'UND_ERR_WS_MESSAGE_SIZE_EXCEEDED')
  eq(e.message, 'Max decompressed message size exceeded')
})
ok('stack 首行含 name', () => {
  for (const k of ['ConnectTimeoutError', 'SocketError', 'HTTPParserError']) {
    const e = new E[k]()
    const first = String(e.stack || '').split('\n')[0]
    okv(first.includes(e.name), k + ' 的 stack 首行没有 name：' + first)
  }
})
ok('空串 message 回落默认文案', () => {
  eq(new E.InvalidArgumentError('').message, 'Invalid Argument Error')
})

console.log('  ' + pass + ' 通过 / ' + fail + ' 失败')
process.exit(fail === 0 ? 0 : 1)
