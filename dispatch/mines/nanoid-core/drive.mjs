// 深度驱动：11 条断言，打的是上游 test/index.test.js + non-secure.test.js（43 条）没钉的语义：
// urlAlphabet 的「64 个且互不相同 + 全部 URL-safe」、random() 本身（上游从没直接测它）、
// customRandom 的确定性映射与「超界字节必须丢弃重试」、size=0 与默认长度。
// 纪律：先在候选目录（上游）上跑满，再拿来量我们。
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const DIR = path.resolve(process.argv[2])
const NAMES = [
  'urlAlphabet 长度 64 且 64 个字符互不相同', 'urlAlphabet 全部是 URL-safe 字符',
  'non-secure 的 alphabet 与主包相同', 'random(n) 返回 n 个字节', 'random(0) 返回空',
  'random 两次取到不同区间（不是同一引用）', 'customRandom 的字节到字符映射是确定的',
  'customRandom 丢弃超界字节并重试', 'customRandom 的 size=0 返回空串',
  'customAlphabet 默认长度 21', 'id 长度精确等于请求的 size',
]
let pass = 0
let fail = 0
const failNames = []
function ok (name, fn) {
  try { fn(); pass++; console.log('  ok   ' + name) } catch (e) { fail++; failNames.push(name + ': ' + (e && e.message)); console.log('  FAIL ' + name + '  ' + (e && e.message)) }
}
function eq (a, b, msg) { if (a !== b) throw new Error((msg || '') + ' 实得 ' + String(a) + ' 期望 ' + String(b)) }
function okv (v, msg) { if (!v) throw new Error(msg || '断言为假') }

let M, NS, UA
try {
  M = await import(pathToFileURL(path.join(DIR, 'index.js')).href)
  NS = await import(pathToFileURL(path.join(DIR, 'non-secure', 'index.js')).href)
  UA = await import(pathToFileURL(path.join(DIR, 'url-alphabet', 'index.js')).href)
} catch (e) {
  for (const n of NAMES) console.log('  FAIL ' + n + '  加载失败：' + String(e && e.message).slice(0, 80))
  console.log('  0 通过 / ' + NAMES.length + ' 失败')
  process.exit(1)
}

const { nanoid, random, customRandom, customAlphabet, urlAlphabet } = M

ok('urlAlphabet 长度 64 且 64 个字符互不相同', () => {
  eq(String(urlAlphabet).length, 64)
  eq(new Set(String(urlAlphabet)).size, 64, '有重复字符')
  eq(String(UA.urlAlphabet), String(urlAlphabet), 'url-alphabet/index.js 与主包导出的不是同一个串')
})
ok('urlAlphabet 全部是 URL-safe 字符', () => {
  okv(/^[A-Za-z0-9_-]{64}$/.test(String(urlAlphabet)), '含非 URL-safe 字符：' + String(urlAlphabet))
})
ok('non-secure 的 alphabet 与主包相同', () => {
  // non-secure 不导出 urlAlphabet，只能从它生成 id 反查；这里改用「同 alphabet 生成只含该集合」的等价判定
  const id = NS.customAlphabet('ab', 20)()
  okv(/^[ab]{20}$/.test(id), 'non-secure 自定义 alphabet 不可用：' + id)
  const rnd = NS.nanoid()
  // 变异审计 2026-12-07：non-secure/index.js 里那个默认 21 改成 20/22 时全部断言仍绿 —— 深度驱动没钉它的默认长度。
  eq(rnd.length, 21, 'non-secure 的 nanoid() 默认长度必须是 21，实得 ' + rnd.length)
  const rnd7 = NS.nanoid(7)
  eq(rnd7.length, 7, 'non-secure 的 nanoid(7) 长度必须是 7，实得 ' + rnd7.length)
  // customAlphabet 自己那个 defaultSize=21 是另一处（non-secure:4），不显式传 size 时才走到
  eq(NS.customAlphabet('ab')().length, 21, 'customAlphabet 的 defaultSize 默认必须是 21，实得 ' + NS.customAlphabet('ab')().length)
  eq(NS.customAlphabet('ab', 9)().length, 9, 'customAlphabet 显式 defaultSize 不生效')
  for (const ch of rnd) okv(String(urlAlphabet).includes(ch), 'non-secure 产出了主包 alphabet 外的字符：' + ch)
})
ok('random(n) 返回 n 个字节', () => {
  const b = random(5)
  eq(b.length, 5)
  okv(b instanceof Uint8Array, '不是 Uint8Array/Buffer')
})
ok('random(0) 返回空', () => eq(random(0).length, 0))
ok('random 两次取到不同区间（不是同一引用）', () => {
  const a = random(4)
  const b = random(4)
  okv(!(a.buffer === b.buffer && a.byteOffset === b.byteOffset), '两次拿到同一区间')
})
ok('customRandom 的字节到字符映射是确定的', () => {
  // 只钉「同一批假字节 → 同一个 id」这一层契约。
  // 不钉具体字符串：上游是**从 step 倒着读字节**、且跳过 `alphabet[byte]` 为假的下标，
  // 断言 'ababab' 会把实现细节写死（实测得 'ababaa'，正是倒读所致）。
  const seq = [0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1]
  const mk = () => customRandom('ab', 6, (n) => Uint8Array.from({ length: n }, (_, k) => seq[k % seq.length]))
  const a = mk()()
  const b = mk()()
  eq(a.length, 6)
  okv(/^[ab]{6}$/.test(a), '含 alphabet 外字符：' + a)
  eq(a, b, '同一批假字节生成了不同 id（不确定）')
})
ok('customRandom 丢弃超界字节并重试', () => {
  // alphabet 长度 10 → mask 15；0xFF(255) 超界必须丢；第二批全 0 → 全 '0'
  let calls = 0
  const gen = customRandom('0123456789', 4, (n) => {
    calls++
    return calls === 1 ? new Uint8Array(n).fill(255) : new Uint8Array(n).fill(0)
  })
  eq(gen(), '0000')
  okv(calls >= 2, '没有重试（calls=' + calls + '）')
})
ok('customRandom 的 size=0 返回空串', () => {
  const gen = customRandom('ab', 5, (n) => new Uint8Array(n))
  eq(gen(0), '')
})
ok('customAlphabet 默认长度 21', () => {
  const gen = customAlphabet('ab')
  eq(gen().length, 21)
})
ok('id 长度精确等于请求的 size', () => {
  eq(nanoid(7).length, 7)
  eq(nanoid(64).length, 64)
})

console.log('  ' + pass + ' 通过 / ' + fail + ' 失败')
process.exit(fail === 0 ? 0 : 1)
