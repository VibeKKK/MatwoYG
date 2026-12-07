'use strict'
// 深度驱动：上游那 20 条覆盖不到的边界。跑法 node drive.cjs <候选文件>
// 输出最后一行固定为 "N 通过 / M 失败"，供 judge 的 --drive 合并。
// 纪律：所有断言都是「契约级」，不锁具体实现（例如不断言内部 Map 结构）。
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { EventEmitter } = require('node:events')

// 候选是「要放进 undici 树里」的模块（它 require('../util/cache.js')），所以驱动也必须把它
// 放进一棵同样的树里加载 —— 直接在仓里 require 会报 Cannot find module '../util/cache.js'。
const UNDICI = path.resolve(__dirname, '..', '..', '..', '_external', 'undici')
const cand = path.resolve(process.argv[2] || '')
let MemoryCacheStore
let sandbox = ''
try {
  sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'drive-cache-'))
  fs.cpSync(path.join(UNDICI, 'lib'), path.join(sandbox, 'lib'), { recursive: true })
  fs.copyFileSync(cand, path.join(sandbox, 'lib', 'cache', 'memory-cache-store.js'))
  MemoryCacheStore = require(path.join(sandbox, 'lib', 'cache', 'memory-cache-store.js'))
} catch (e) {
  console.log('FAIL 加载候选：' + String(e.message).slice(0, 120))
  console.log('0 通过 / 12 失败')
  process.exit(0)
}
process.on('exit', () => { try { fs.rmSync(sandbox, { recursive: true, force: true }) } catch {} })

let pass = 0
let fail = 0
function ok (name, cond, extra) {
  if (cond) { pass++; console.log('ok   ' + name); return }
  fail++
  console.log('FAIL ' + name + (extra === undefined ? '' : ' —— ' + String(extra).slice(0, 160)))
}
function throws (name, fn, re) {
  try { fn(); ok(name, false, '没有抛错') } catch (e) { ok(name, re.test(String(e.message)), String(e.message).slice(0, 80)) }
}
function write (store, key, val, chunks) {
  return new Promise((resolve) => {
    const w = store.createWriteStream(key, val)
    if (!w) return resolve('no-stream')
    w.on('error', () => resolve('error'))
    w.on('close', () => resolve('close'))
    for (const c of chunks) {
      try { w.write(c) } catch { /* destroy 之后写会抛，忽略 */ }
    }
    try { w.end() } catch { /* 同上 */ }
    setTimeout(() => resolve('timeout'), 50)
  })
}
const val = (over) => ({
  statusCode: 200,
  statusMessage: 'OK',
  headers: {},
  cachedAt: Date.now(),
  staleAt: Date.now() + 60000,
  deleteAt: Date.now() + 60000,
  ...over
})
const keyOf = (over) => ({ origin: 'test', path: '/x', method: 'GET', ...over })

async function main () {
  ok('导出是 class', typeof MemoryCacheStore === 'function', typeof MemoryCacheStore)
  ok('继承 EventEmitter（要能 emit maxSizeExceeded）', new MemoryCacheStore() instanceof EventEmitter)
  ok('默认 maxSize/maxCount 很宽：新建即 isFull()===false', new MemoryCacheStore().isFull() === false)
  throws('maxCount 非数字必须抛 TypeError', () => new MemoryCacheStore({ maxCount: '1' }), /options\.maxCount/)
  throws('maxCount 负数必须抛 TypeError', () => new MemoryCacheStore({ maxCount: -1 }), /non-negative/)
  throws('maxSize 非整数必须抛 TypeError', () => new MemoryCacheStore({ maxSize: 1.5 }), /options\.maxSize/)

  // 单条上限：11 字节超 10 → 整条丢弃；正好 10 字节 → 存进去（边界是「等于算过」）
  const big = new MemoryCacheStore({ maxEntrySize: 10 })
  await write(big, keyOf(), val(), [Buffer.from('0123456789X')])
  ok('单条超上限整条丢弃', big.get(keyOf()) === undefined, 'size=' + big.size)
  ok('丢弃后 size 归零', big.size === 0, big.size)
  const edge = new MemoryCacheStore({ maxEntrySize: 10 })
  await write(edge, keyOf(), val(), [Buffer.from('0123456789')])
  const got = edge.get(keyOf())
  ok('正好等于上限可以存', got !== undefined && Buffer.concat(got.body).toString() === '0123456789')

  // 返回形状：没设 vary 时而是 undefined（不是 null，也不是 {}）
  ok('返回值字段齐全', got && got.statusCode === 200 && got.statusMessage === 'OK' && Buffer.isBuffer(got.body[0]))
  ok('无 vary 时 vary===undefined', got && got.vary === undefined, got && JSON.stringify(got.vary))

  // Vary：同 URL 同 method、不同请求头 → 两条独立记录
  const varyStore = new MemoryCacheStore()
  const kEn = keyOf({ headers: { 'accept-language': 'en' } })
  const kZh = keyOf({ headers: { 'accept-language': 'zh' } })
  await write(varyStore, kEn, val({ vary: { 'accept-language': 'en' } }), [Buffer.from('en')])
  await write(varyStore, kZh, val({ vary: { 'accept-language': 'zh' } }), [Buffer.from('zh')])
  const en = varyStore.get(kEn)
  const zh = varyStore.get(kZh)
  ok('Vary 不同的两条记录互不覆盖', en && zh && Buffer.concat(en.body).toString() === 'en' && Buffer.concat(zh.body).toString() === 'zh',
    (en && Buffer.concat(en.body).toString()) + '/' + (zh && Buffer.concat(zh.body).toString()))
  ok('两条记录各 2 字节都计进 size（不是覆盖成 1 条）', varyStore.size === 4, varyStore.size)

  // 变异审计挖出来的两条盲区（2026-12-07）：判决头值相等时 null 的语义
  // headerValueEquals(null, null) 必须 true —— 请求没带该头、存的时候也没有 → 要命中
  const nullStore = new MemoryCacheStore()
  const kNoHdr = keyOf({ headers: {} })
  await write(nullStore, kNoHdr, val({ vary: { 'accept-encoding': null } }), [Buffer.from('plain')])
  ok('请求没带头、存的也没有 → 必须命中（null 与 null 相等）',
    !!nullStore.get(keyOf({ headers: {} })),
    JSON.stringify(nullStore.get(keyOf({ headers: {} })) && 'hit'))
  // 反过来：存的时候没这个头，来的请求带了 → 不许当命中（空值不是「匹配一切」）
  ok('存的没有、请求带了 → 不许命中（null 不是通配符）',
    nullStore.get(keyOf({ headers: { 'accept-encoding': 'gzip' } })) === undefined,
    String(nullStore.get(keyOf({ headers: { 'accept-encoding': 'gzip' } }))))

  // isFull 的边界：写满正好等于 maxSize 时就必须报满（>= 不是 >）
  const exactStore = new MemoryCacheStore({ maxSize: 5 })
  await write(exactStore, keyOf(), val({}), [Buffer.from('12345')])
  ok('size 正好等于 maxSize 时 isFull() 必须 true', exactStore.isFull() === true, exactStore.size + '/' + 5)

  // 过期：deleteAt 已过 → 取不到
  const expStore = new MemoryCacheStore()
  await write(expStore, keyOf(), val({ deleteAt: Date.now() - 1 }), [Buffer.from('stale')])
  ok('deleteAt 过期取不到', expStore.get(keyOf()) === undefined)

  // isFull 与 delete
  const one = new MemoryCacheStore({ maxCount: 1 })
  await write(one, keyOf(), val(), [Buffer.from('a')])
  ok('maxCount=1 写一条后 isFull()', one.isFull() === true)
  one.delete(keyOf())
  ok('delete 后 size 归零、isFull 复位', one.size === 0 && one.isFull() === false, one.size)
  throws('delete 非对象抛 TypeError', () => one.delete('nope'), /expected key to be object/)

  console.log(`${pass} 通过 / ${fail} 失败`)
}

main().catch((e) => {
  console.log('FAIL 驱动异常：' + String(e && e.message).slice(0, 140))
  console.log('0 通过 / 12 失败')
})
