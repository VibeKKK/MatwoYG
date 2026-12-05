'use strict'
// 深度驱动：12 条断言，打的是上游 test/dispatcher.js（2 组 13 断言）看不到的 compose 语义：
// 中间件顺序、origin 透传、kOriginless、缺 origin 时补全、cache 必须排在 redirect 之后。
// 纪律：先在上游实现上跑满，再拿来量我们。
//
// 符号是两家各自的：上游用 lib/core/symbols.js 的自有 Symbol，我们用 Symbol.for('atwo.dispatcher.*')。
// 驱动两套都设，谁的实现读哪套就哪套生效 —— 这是为了让同一份断言能同时量两边。
const path = require('node:path')

const cand = path.resolve(process.argv[2])
const UP_SYMBOLS = path.resolve(__dirname, '..', '..', '..', '_external', 'undici', 'lib', 'core', 'symbols.js')

const NAMES = [
  '导出可 new 的类', '三个基类方法都 throw（含子类继承）', 'compose 返回新对象且方法透传',
  '中间件可传数组', 'null 中间件被跳过', '非函数中间件抛 TypeError',
  '中间件返回单参函数抛 TypeError', '中间件返回 undefined 抛 TypeError',
  '中间件按声明顺序应用', '中间件拿到 origin（kUrl 有值时）',
  'kOriginless 时中间件收到 null', 'dispatch 缺 origin 时自动补上',
  'cache 排在 redirect 之前要 fail-fast', 'redirect 在 cache 之前正常',
]
let pass = 0
let fail = 0
const failNames = []
function ok (name, fn) {
  try { fn(); pass++; console.log('  ok   ' + name) } catch (e) { fail++; failNames.push(name + ': ' + (e && e.message)); console.log('  FAIL ' + name + '  ' + (e && e.message)) }
}
function eq (a, b, msg) { if (a !== b) throw new Error((msg || '') + ' 实得 ' + String(a) + ' 期望 ' + String(b)) }

let Dispatcher
try {
  Dispatcher = require(cand)
  Dispatcher = Dispatcher.Dispatcher || Dispatcher.default || Dispatcher
} catch (e) {
  for (const n of NAMES) console.log('  FAIL ' + n + '  加载失败：' + String(e && e.message).slice(0, 70))
  console.log('  0 通过 / 14 失败')
  process.exit(1)
}
if (typeof Dispatcher !== 'function') {
  for (const n of NAMES) console.log('  FAIL ' + n + '  没有导出类')
  console.log('  0 通过 / 14 失败')
  process.exit(1)
}

// 两套符号都设，谁的实现读哪套就哪套生效
function sym (name) { return [Symbol.for('atwo.dispatcher.' + name)] }
function setUp (obj, name, value) {
  for (const s of sym(name)) obj[s] = value
  try {
    const US = require(UP_SYMBOLS)
    const key = { kUrl: 'kUrl', kOriginless: 'kOriginless', kInterceptorKind: 'kInterceptorKind' }[name]
    if (US && US[key]) obj[US[key]] = value
  } catch (e) { /* 上游符号表不可用时只用本家符号 */ }
}

ok('导出可 new 的类', () => { const d = new Dispatcher(); if (typeof d.compose !== 'function') throw new Error('缺 compose') })
ok('三个基类方法都 throw（含子类继承）', () => {
  class Poor extends Dispatcher {}
  for (const d of [new Dispatcher(), new Poor()]) {
    for (const m of ['dispatch', 'close', 'destroy']) {
      let threw = false
      try { d[m]() } catch (e) { threw = true }
      if (!threw) throw new Error(m + ' 没有 throw')
    }
  }
})
ok('compose 返回新对象且方法透传', () => {
  const d = new Dispatcher()
  const c = d.compose(() => (opts, handler) => 'ok')
  if (c === d) throw new Error('compose 不该返回同一个对象')
  eq(typeof c.dispatch, 'function')
  eq(typeof c.close, 'function')
  eq(typeof c.destroy, 'function')
})
ok('中间件可传数组', () => {
  const d = new Dispatcher()
  const c = d.compose([() => (o, h) => { throw new Error('inner') }])
  eq(typeof c.dispatch, 'function')
})
ok('null 中间件被跳过', () => {
  const d = new Dispatcher()
  const c = d.compose(null, () => (o, h) => 'x')
  eq(typeof c.dispatch, 'function')
})
ok('非函数中间件抛 TypeError', () => {
  const d = new Dispatcher()
  try { d.compose('not-a-fn'); throw new Error('没抛') } catch (e) {
    if (e.name !== 'TypeError') throw new Error('抛的是 ' + e.name)
    if (!/invalid interceptor/.test(e.message)) throw new Error('文案不符：' + e.message)
  }
})
ok('中间件返回单参函数抛 TypeError', () => {
  const d = new Dispatcher()
  try { d.compose(() => (opts) => 'one-arg'); throw new Error('没抛') } catch (e) {
    if (e.name !== 'TypeError') throw new Error('抛的是 ' + e.name)
  }
})
ok('中间件返回 undefined 抛 TypeError', () => {
  const d = new Dispatcher()
  try { d.compose(() => undefined); throw new Error('没抛') } catch (e) {
    if (e.name !== 'TypeError') throw new Error('抛的是 ' + e.name)
  }
})
ok('中间件按声明顺序应用', () => {
  const d = new Dispatcher()
  const seen = []
  const mk = (tag) => (inner) => {
    seen.push('apply:' + tag)
    return (opts, handler) => { seen.push('call:' + tag); return inner(opts, handler) }
  }
  const c = d.compose(mk('a'), mk('b'))
  eq(seen.join(','), 'apply:a,apply:b', '外层应先装 a 再装 b')
  void c
})
ok('中间件拿到 origin（kUrl 有值时）', () => {
  const d = new Dispatcher()
  setUp(d, 'kUrl', new URL('http://example.test:8080/x'))
  let got = 'unset'
  d.compose((inner, origin) => { got = origin; return (o, h) => inner(o, h) })
  eq(got, 'http://example.test:8080')
})
ok('kOriginless 时中间件收到 null', () => {
  const d = new Dispatcher()
  setUp(d, 'kUrl', new URL('http://example.test/x'))
  setUp(d, 'kOriginless', true)
  let got = 'unset'
  d.compose((inner, origin) => { got = origin; return (o, h) => inner(o, h) })
  eq(got, null)
})
ok('dispatch 缺 origin 时自动补上', () => {
  const d = new Dispatcher()
  setUp(d, 'kUrl', new URL('http://example.test:9090/x'))
  const captured = []
  // 用子类覆写 dispatch 才能看到包装后的 opts：compose 的 wrapper 调的是 this.dispatch.bind(this)
  class Probe extends Dispatcher {
    dispatch (opts) { captured.push(opts); return 'done' }
  }
  const p = new Probe()
  setUp(p, 'kUrl', new URL('http://example.test:9090/x'))
  // Probe 覆写了 dispatch，compose 的 wrapper 会包住它
  const c = p.compose(() => (opts, handler) => opts)
  void c
  const c2 = Object.getPrototypeOf(c) === Object.getPrototypeOf(p) ? c : c
  const out = c2.dispatch({ path: '/a' })
  if (!out || out.origin !== 'http://example.test:9090') throw new Error('没有补 origin，实得 ' + JSON.stringify(out))
})
ok('cache 排在 redirect 之前要 fail-fast', () => {
  const d = new Dispatcher()
  const cache = (inner) => (o, h) => inner(o, h)
  const redirect = (inner) => (o, h) => inner(o, h)
  setUp(cache, 'kInterceptorKind', 'cache')
  setUp(redirect, 'kInterceptorKind', 'redirect')
  let threw = false
  try { d.compose(cache, redirect) } catch (e) { threw = /cache interceptor must be composed after/.test(e.message) }
  if (!threw) throw new Error('反序没有 fail-fast')
})
ok('redirect 在 cache 之前正常', () => {
  const d = new Dispatcher()
  const cache = (inner) => (o, h) => inner(o, h)
  const redirect = (inner) => (o, h) => inner(o, h)
  setUp(cache, 'kInterceptorKind', 'cache')
  setUp(redirect, 'kInterceptorKind', 'redirect')
  const c = d.compose(redirect, cache)
  eq(typeof c.dispatch, 'function')
})

console.log('  ' + pass + ' 通过 / ' + fail + ' 失败')
process.exit(fail === 0 ? 0 : 1)
