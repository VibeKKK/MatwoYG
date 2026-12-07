// 深度驱动：10 条断言，专打上游 test/utils/date.js（6 例）覆盖不到的地方。
// 上游 parseHttpDate 的契约是「合法返回 Date，非法返回 undefined」——注意不是 NaN，
// 也不是 null。这条边界正是我第一版实现搞错的地方。
// 纪律：先在上游实现上跑满，再拿来量我们。
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const cand = path.resolve(process.argv[2])
const NAMES = [
  '导出 parseHttpDate',
  'RFC 7231 IMF-fixdate',
  'RFC 850 两位年份（94 → 1994）',
  'RFC 850 两位年份边界（99 → 1999）',
  'asctime 格式（Sun Nov  6）',
  '非补零日期被拒（严格形状）',
  'epoch 零点',
  '非法输入返回 undefined（不是 NaN/null）',
  '尾部多余空白被拒',
  '时区不是 GMT 视为非法',
  '月份名区分大小写',
]

let M
try {
  if (cand.endsWith(".mjs")) { M = await import(pathToFileURL(cand).href) } else { const { createRequire } = await import("node:module"); M = createRequire(pathToFileURL(cand).href)(cand) }
  if (typeof M.parseHttpDate !== 'function' && typeof M.default === 'function') M = { parseHttpDate: M.default }
} catch (e) {
  for (const n of NAMES) console.log('  FAIL ' + n + '  加载失败：' + String(e && e.message).slice(0, 70))
  console.log('  0 通过 / 10 失败')
  process.exit(1)
}

let pass = 0
let fail = 0
const failNames = []
function ok (name, fn) {
  try { fn(); pass++; console.log('  ok   ' + name) } catch (e) { fail++; failNames.push(name + ': ' + (e && e.message)); console.log('  FAIL ' + name + '  ' + (e && e.message)) }
}
function iso (v) { return v instanceof Date ? v.toISOString() : String(v) }
function eq (a, b, msg) { if (a !== b) throw new Error((msg || '') + ' 实得 ' + a + ' 期望 ' + b) }

if (typeof M.parseHttpDate !== 'function') {
  for (const n of NAMES) console.log('  FAIL ' + n + '  没有导出 parseHttpDate')
  console.log('  0 通过 / 10 失败')
  process.exit(1)
}
const P = M.parseHttpDate

ok('导出 parseHttpDate', () => { if (typeof P !== 'function') throw new Error('不是函数') })
ok('RFC 7231 IMF-fixdate', () => eq(iso(P('Sun, 06 Nov 1994 08:49:37 GMT')), '1994-11-06T08:49:37.000Z'))
ok('RFC 850 两位年份（94 → 1994）', () => eq(iso(P('Sunday, 06-Nov-94 08:49:37 GMT')), '1994-11-06T08:49:37.000Z'))
// 两位年份的上界：99 必须映射到 1999。只测 94 测不出 `<= 99` 与 `< 99` 的差别，
// 变异审计（exp/mutate.mjs）正是靠这条把 boundary@L27 抓出来的。
ok('RFC 850 两位年份边界（99 → 1999）', () => eq(iso(P('Saturday, 06-Nov-99 08:49:37 GMT')), '1999-11-06T08:49:37.000Z'))
ok('asctime 格式（Sun Nov  6）', () => eq(iso(P('Sun Nov  6 08:49:37 1994')), '1994-11-06T08:49:37.000Z'))
ok('非补零日期被拒（严格形状）', () => { if (P('Sun, 6 Nov 1994 08:49:37 GMT') !== undefined) throw new Error('上游只认两位日期，非补零应返回 undefined') })
ok('epoch 零点', () => eq(iso(P('Thu, 01 Jan 1970 00:00:00 GMT')), '1970-01-01T00:00:00.000Z'))
ok('非法输入返回 undefined（不是 NaN/null）', () => {
  const v = P('garbage')
  if (v !== undefined) throw new Error('实得 ' + String(v) + '（' + typeof v + '）')
})
ok('尾部多余空白被拒', () => { if (P('Sun, 06 Nov 1994 08:49:37 GMT ') !== undefined) throw new Error('上游不接受尾随空白') })
ok('时区不是 GMT 视为非法', () => {
  const v = P('Sun, 06 Nov 1994 08:49:37 UTC')
  if (v instanceof Date) throw new Error('UTC 不该被当 GMT 接受')
})
ok('月份名区分大小写', () => {
  const v = P('Sun, 06 nov 1994 08:49:37 GMT')
  if (v instanceof Date) throw new Error('小写 nov 不该被接受')
})

console.log('  ' + pass + ' 通过 / ' + fail + ' 失败')
process.exit(fail === 0 ? 0 : 1)
