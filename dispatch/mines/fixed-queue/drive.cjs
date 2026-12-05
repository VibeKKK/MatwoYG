'use strict'
// 深度驱动：14 条断言，专打上游 test/fixed-queue.js 覆盖不到的边界。
// 上游测试只做「push 几个再 shift 出来」，看不到：跨块边界、块满迁移、undefined 槽语义、
// shift 到空后能否复用、大数量下的严格 FIFO。
// 纪律：先在上游实现上跑满，再拿来量我们。
const path = require('node:path')

const kSize = 2048
const cand = path.resolve(process.argv[2])
let FixedQueue
try {
  FixedQueue = require(cand)
  FixedQueue = FixedQueue.default || FixedQueue
} catch (e) {
  for (const n of names()) console.log('  FAIL ' + n + '  加载失败：' + String(e && e.message).slice(0, 70))
  console.log('  0 通过 / 14 失败')
  process.exit(1)
}

function names () {
  return [
    '导出的是可 new 的类', '空队列 isEmpty 且 shift 返回 null', 'push 后不再是空',
    '基本 FIFO 顺序', '0 / false / 空串 都是合法数据', 'push(undefined) 不入队（槽位约定）',
    '对象引用原样取回', '满一块后仍有序（2047 个）', '跨块边界仍有序（2049 个）',
    '三块仍有序（5000 个）', 'shift 到空后再 push 仍可用', '块满迁移不丢数据（4097 个）',
    'isEmpty 与取空状态一致', '大数量严格 FIFO（10000 个）',
  ]
}

let pass = 0
let fail = 0
const failNames = []
function ok (name, fn) {
  try { fn(); pass++; console.log('  ok   ' + name) } catch (e) { fail++; failNames.push(name + ': ' + (e && e.message)); console.log('  FAIL ' + name + '  ' + (e && e.message)) }
}
function eq (a, b, msg) { if (a !== b) throw new Error((msg || '') + ' 实得 ' + String(a) + ' 期望 ' + String(b)) }

if (typeof FixedQueue !== 'function') {
  for (const n of names()) console.log('  FAIL ' + n + '  没有导出类')
  console.log('  0 通过 / 14 失败')
  process.exit(1)
}

ok('导出的是可 new 的类', () => { const q = new FixedQueue(); if (typeof q.push !== 'function' || typeof q.shift !== 'function' || typeof q.isEmpty !== 'function') throw new Error('缺 push/shift/isEmpty') })
ok('空队列 isEmpty 且 shift 返回 null', () => {
  const q = new FixedQueue()
  eq(q.isEmpty(), true)
  eq(q.shift(), null)
})
ok('push 后不再是空', () => {
  const q = new FixedQueue()
  q.push('x')
  eq(q.isEmpty(), false)
})
ok('基本 FIFO 顺序', () => {
  const q = new FixedQueue()
  for (const v of [1, 2, 3]) q.push(v)
  eq(q.shift(), 1); eq(q.shift(), 2); eq(q.shift(), 3); eq(q.shift(), null)
})
ok('0 / false / 空串 都是合法数据', () => {
  const q = new FixedQueue()
  q.push(0); q.push(false); q.push('')
  eq(q.shift(), 0, '0 不能被当成空槽'); eq(q.shift(), false, 'false 不能被当成空槽'); eq(q.shift(), '', '空串不能被当成空槽')
})
ok('push(undefined) 是「空洞」而不是「无操作」（上游同此语义）', () => {
  // 上游用槽位是不是 undefined 判空：push(undefined) 会让 top 前进但槽里仍是 undefined，
  // 于是 shift 返回 null 且 bottom 不前进 —— 队列从此卡住。这是真实陷阱，不是我们该「修好」的。
  const q = new FixedQueue()
  q.push(undefined)
  eq(q.isEmpty(), false, '槽位被占，队列不算空')
  eq(q.shift(), null, 'undefined 槽读出来是 null')
  eq(q.isEmpty(), false, '读了也还是卡着（bottom 不前进）')
  q.push('after')
  eq(q.shift(), null, '后续数据被空洞挡住 —— 与上游一致')
})
ok('对象引用原样取回', () => {
  const q = new FixedQueue()
  const o = { a: 1 }
  q.push(o)
  eq(q.shift(), o)
})
ok('满一块后仍有序（2047 个）', () => {
  const q = new FixedQueue()
  for (let i = 0; i < kSize - 1; i++) q.push(i)
  for (let i = 0; i < kSize - 1; i++) eq(q.shift(), i, '第 ' + i + ' 个')
  eq(q.shift(), null)
})
ok('跨块边界仍有序（2049 个）', () => {
  const q = new FixedQueue()
  for (let i = 0; i < kSize + 1; i++) q.push(i)
  for (let i = 0; i < kSize + 1; i++) eq(q.shift(), i, '第 ' + i + ' 个')
  eq(q.shift(), null)
})
ok('三块仍有序（5000 个）', () => {
  const q = new FixedQueue()
  for (let i = 0; i < 5000; i++) q.push(i)
  for (let i = 0; i < 5000; i++) eq(q.shift(), i, '第 ' + i + ' 个')
})
ok('shift 到空后再 push 仍可用', () => {
  const q = new FixedQueue()
  q.push('a'); eq(q.shift(), 'a')
  eq(q.isEmpty(), true)
  q.push('b'); eq(q.shift(), 'b', '取空后队列必须能复用')
})
ok('块满迁移不丢数据（4097 个）', () => {
  const q = new FixedQueue()
  const n = kSize * 2 + 1
  for (let i = 0; i < n; i++) q.push(i)
  for (let i = 0; i < n; i++) eq(q.shift(), i, '第 ' + i + ' 个')
  eq(q.shift(), null)
})
ok('isEmpty 与取空状态一致', () => {
  const q = new FixedQueue()
  q.push(1); eq(q.isEmpty(), false)
  q.shift(); eq(q.isEmpty(), true)
})
ok('大数量严格 FIFO（10000 个）', () => {
  const q = new FixedQueue()
  const n = 10000
  for (let i = 0; i < n; i++) q.push('v' + i)
  for (let i = 0; i < n; i++) eq(q.shift(), 'v' + i, '第 ' + i + ' 个')
})

console.log('  ' + pass + ' 通过 / ' + fail + ' 失败')
process.exit(fail === 0 ? 0 : 1)
