'use strict'
// 深度驱动：上游 17 条测试覆盖不到的边界（变异审计 2026-12-07 指出 headerValueEquals(null,null) 是唯一真盲区）。
// 用法：node drive.cjs <候选文件>
// 输出契约：最后一行 "N 通过 / M 失败"，失败行以 FAIL 开头（judge 按这个汇总）。
//
// 为什么要在沙箱里跑：候选实现 require('../util/cache.js')（undici 的断言工具），
// 在仓库里直接 require 会 MODULE_NOT_FOUND。所以整棵 lib/ 复制过去，只替换 lib/cache/sqlite-cache-store.js，
// 这样「读的是候选」和「依赖齐全」同时成立，且红只可能是候选的错。
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const HERE = __dirname
const UNDICI = path.resolve(HERE, '..', '..', '..', '_external', 'undici')
const cand = path.resolve(process.argv[2] || path.join(HERE, 'stub.cjs'))

let pass = 0
let fail = 0
const names = []
const ok = (name, cond, note) => {
  if (cond) { pass++; console.log('  ok   ' + name) } else { fail++; names.push(name); console.log('FAIL  ' + name + (note === undefined ? '' : '  ' + JSON.stringify(note))) }
}
const throws = (name, fn, re) => {
  try { fn(); ok(name, false, '没有抛') } catch (e) { ok(name, re.test(String(e && e.message)), String(e && e.message)) }
}

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'sqlite-drive-'))
const dbdir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqlite-drive-db-'))
try {
  fs.cpSync(path.join(UNDICI, 'lib'), path.join(sandbox, 'lib'), { recursive: true })
  fs.writeFileSync(path.join(sandbox, 'package.json'), JSON.stringify({ name: 'sqlite-drive', private: true }))
  fs.copyFileSync(cand, path.join(sandbox, 'lib', 'cache', 'sqlite-cache-store.js'))
  try { fs.symlinkSync(path.join(UNDICI, 'node_modules'), path.join(sandbox, 'node_modules'), 'junction') } catch { /* 用不上就算了 */ }

  const M = require(path.join(sandbox, 'lib', 'cache', 'sqlite-cache-store.js'))
  const Store = M.SqliteCacheStore || M.default || M

  const seq = { n: 0 }
  const mk = (opts) => new Store({ path: path.join(dbdir, 'c' + (++seq.n) + '.db'), ...opts })
  // 上游 #findValue 直接读 key.headers[h]，缺 headers 会抛 —— 所以默认带上（也更接近真实调用形状）
  const keyOf = (over) => ({ origin: 'test', path: '/x', method: 'GET', headers: {}, ...over })
  const val = (over) => ({
    statusCode: 200,
    statusMessage: 'OK',
    headers: {},
    cachedAt: Date.now(),
    staleAt: Date.now() + 60000,
    deleteAt: Date.now() + 60000,
    body: Buffer.from('hi'),
    ...over
  })

  ok('导出是 class', typeof Store === 'function', typeof Store)

  // 基本读写
  const s = mk()
  ok('set 成功且不返回 false（上游返回 undefined，我们返回 true，共同契约只到「不是 false」）', s.set(keyOf(), val()) !== false)
  const got = s.get(keyOf())
  ok('set 之后 get 命中', !!got, got && Object.keys(got))
  const bodyOf = (v) => (Buffer.isBuffer(v) ? v : Buffer.concat(Array.isArray(v) ? v : [Buffer.from(String(v))])).toString()
  ok('读回正文一致', !!got && bodyOf(got.body) === 'hi', got && bodyOf(got.body))
  s.delete(keyOf())
  ok('delete 之后 get 不再命中', s.get(keyOf()) === undefined)

  // ① null 相等语义：存的时候该头没有值（null），请求也没带（undefined）→ 必须命中。
  // 这是 headerValueEquals(null,null) 的唯一观测面；变异成 false 后整条记录被判「不匹配」。
  const s2 = mk()
  s2.set(keyOf({ path: '/null-null' }), val({ vary: { 'x-a': null }, body: Buffer.from('n') }))
  const hitNullNull = s2.get(keyOf({ path: '/null-null' }))
  ok('存的头没有值 + 请求没带 → 命中（headerValueEquals(null,null) 必须 true）', !!hitNullNull,
    hitNullNull && String(bodyOf(hitNullNull.body)))

  // ② null 不是通配符：存的没有、请求带了值 → 不许命中
  const s3 = mk()
  s3.set(keyOf({ path: '/null-wildcard' }), val({ vary: { 'x-a': null }, body: Buffer.from('w') }))
  ok('存的头没有值 + 请求带了值 → 不许命中（null 不是通配符）',
    s3.get(keyOf({ path: '/null-wildcard', headers: { 'x-a': 'v' } })) === undefined)

  // ③ 两条互斥 Vary 变体共存
  const s4 = mk()
  s4.set(keyOf({ path: '/vary', headers: { 'accept-language': 'en' } }), val({ vary: { 'accept-language': 'en' }, body: Buffer.from('en') }))
  s4.set(keyOf({ path: '/vary', headers: { 'accept-language': 'zh' } }), val({ vary: { 'accept-language': 'zh' }, body: Buffer.from('zh') }))
  const en = s4.get(keyOf({ path: '/vary', headers: { 'accept-language': 'en' } }))
  const zh = s4.get(keyOf({ path: '/vary', headers: { 'accept-language': 'zh' } }))
  ok('Vary 不同的两条记录互不覆盖', !!en && !!zh && bodyOf(en.body).toString() === 'en' && bodyOf(zh.body).toString() === 'zh',
    (en && String(bodyOf(en.body))) + '/' + (zh && String(bodyOf(zh.body))))

  // ④ 无 Vary 的行被新写入顶掉
  const s5 = mk()
  s5.set(keyOf({ path: '/plain' }), val({ body: Buffer.from('old') }))
  s5.set(keyOf({ path: '/plain' }), val({ body: Buffer.from('new') }))
  const plain = s5.get(keyOf({ path: '/plain' }))
  ok('无 Vary 时后写覆盖前写', !!plain && bodyOf(plain.body).toString() === 'new', plain && String(bodyOf(plain.body)))

  // ⑤ 非法入参必须抛
  const s6 = mk()
  throws('key 缺 origin 必须抛', () => s6.set({ path: '/x', method: 'GET' }, val()), /origin/i)
  // 上游抛的是 sqlite 绑定错误（「Provided value cannot be bound to SQLite parameter 3」），
  // 我们抛的是更友好的 TypeError —— 共同契约只到「必须抛，不许静默存成半条」。
  throws('value 缺 statusCode 必须抛（上游抛绑定错误，我们抛 TypeError，共同契约是「必须抛」）', () => s6.set(keyOf(), {}), /[sS]/)
} catch (e) {
  fail++
  names.push('驱动自身异常：' + String(e && e.message).slice(0, 120))
  console.log('FAIL  驱动自身异常  ' + String((e && e.stack) || e).slice(0, 300))
} finally {
  try { fs.rmSync(sandbox, { recursive: true, force: true }) } catch {}
  try { fs.rmSync(dbdir, { recursive: true, force: true }) } catch {}
}

console.log('  ' + pass + ' 通过 / ' + fail + ' 失败')
process.exit(fail === 0 ? 0 : 1)
