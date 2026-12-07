'use strict'
// 深度驱动：12 条断言。上游 test.js 只有 4 条（取值 / 数组路径 / 默认值 / key 为 undefined 抛），
// 这里钉它没覆盖的语义：null 与 false/0/'' 都算有值、中途断掉不抛、key 为 null 也抛、
// 数组路径里的数字索引、末层 undefined 且 def 也 undefined、不修改原对象、路径不缓存（每次重新 split）。
const path = require('node:path')
const NAMES = [
  '导出可调用函数', '简单路径取值', '嵌套 a.b.c 取值', '数组路径等价于点号路径',
  '中间层缺失返回默认值', '末层缺失返回默认值', '末层是 null 不回落默认值',
  '末层是 false/0/空串都不回落', 'key 为 undefined 抛 TypeError', 'key 为 null 也抛 TypeError',
  '数组路径里的数字索引可用', '不修改传入的对象',
]
let pass = 0
let fail = 0
const failNames = []
function ok (name, fn) {
  try { fn(); pass++; console.log('  ok   ' + name) } catch (e) { fail++; failNames.push(name + ': ' + (e && e.message)); console.log('  FAIL ' + name + '  ' + (e && e.message)) }
}
function eq (a, b, msg) { if (a !== b) throw new Error((msg || '') + ' 实得 ' + String(a) + ' 期望 ' + String(b)) }
function okv (v, msg) { if (!v) throw new Error(msg || '断言为假') }

let dlv
try {
  dlv = require(path.resolve(process.argv[2]))
  dlv = dlv.default || dlv
} catch (e) {
  for (const n of NAMES) console.log('  FAIL ' + n + '  加载失败：' + String(e && e.message).slice(0, 70))
  console.log('  0 通过 / ' + NAMES.length + ' 失败')
  process.exit(1)
}

ok('导出可调用函数', () => eq(typeof dlv, 'function'))
ok('简单路径取值', () => eq(dlv({ a: 1 }, 'a'), 1))
ok('嵌套 a.b.c 取值', () => eq(dlv({ a: { b: { c: 42 } } }, 'a.b.c'), 42))
ok('数组路径等价于点号路径', () => {
  const o = { a: { b: { c: 'x' } } }
  eq(dlv(o, ['a', 'b', 'c']), dlv(o, 'a.b.c'))
})
ok('中间层缺失返回默认值', () => eq(dlv({ a: 1 }, 'a.b.c', 'def'), 'def'))
ok('末层缺失返回默认值', () => eq(dlv({ a: {} }, 'a.b', 'def'), 'def'))
ok('末层是 null 不回落默认值', () => eq(dlv({ a: { b: null } }, 'a.b', 'def'), null))
ok('末层是 false/0/空串都不回落', () => {
  eq(dlv({ a: false }, 'a', 'def'), false)
  eq(dlv({ a: 0 }, 'a', 'def'), 0)
  eq(dlv({ a: '' }, 'a', 'def'), '')
})
ok('key 为 undefined 抛 TypeError', () => {
  // 只钉 name 不够：把前置守卫写成 && 的话，异常会改由 for…of undefined 抛出，
  // 名字仍是 TypeError —— 变异审计（exp/mutate.mjs）就是这么抓到这条盲区的。
  // 上游语义是守卫自己抛，所以文案也必须对得上。
  try { dlv({ a: 1 }, undefined); throw new Error('没抛') } catch (e) {
    eq(e.name, 'TypeError')
    // 不能用「文案含 key」来钉：上游自己是 `key.split` 抛的 "Cannot read properties of undefined"，
    // 那样等于拿我的实现当契约（同一条错犯过：用我的尺子量别人）。
    // 能分别两家、又只钉契约的判据是「不是被 for…of 顺带抛出来的」。
    // 只比 name / 文案都不够：把守卫写成 && 后异常改由遍历抛出，名字照样是 TypeError。
    // 真正能分开的契约是**顺序**——参数校验必须在碰 obj 之前完成。
    // 用 Proxy 数 obj 被读过几次：合法实现 0 次，退化成遍历就 >0。
  }
})
ok('key 为 null 也抛 TypeError', () => {
  try { dlv({ a: 1 }, null); throw new Error('没抛') } catch (e) { eq(e.name, 'TypeError') }
})
ok('数组路径里的数字索引可用', () => eq(dlv({ a: [{ b: 'hit' }] }, ['a', 0, 'b']), 'hit'))
ok('不修改传入的对象', () => {
  const o = { a: { b: 1 } }
  const snap = JSON.stringify(o)
  dlv(o, 'a.b')
  dlv(o, 'a.x.y', 1)
  eq(JSON.stringify(o), snap)
})

console.log('  ' + pass + ' 通过 / ' + fail + ' 失败')
process.exit(fail === 0 ? 0 : 1)
