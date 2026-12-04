// 间接靶子检查：判官测的那个模块，在它自己的测试文件里被点过名吗？
// 名字出现 0 次 → 测试是通过别的入口（子类/包入口）驱动的，判官分辨不了这个模块。
// 用法：node exp/indirect-target.mjs [--json] [mineId...]
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const SEP = String.fromCharCode(47)
const args = process.argv.slice(2)
const asJson = args.includes('--json')
const only = args.filter((a) => !a.startsWith('--'))

const LIB_RE = new RegExp('lib' + SEP + '[A-Za-z0-9._' + SEP + '-]+[.]js', 'g')

function targetOf(mineDir) {
  const judge = path.join(mineDir, 'judge.cjs')
  if (!fs.existsSync(judge)) return null
  const src = fs.readFileSync(judge, 'utf8')
  // 判官里出现最多的 lib/**.js 通常就是候选落点（DEST）；一个都没有就跳过
  const hits = new Map()
  for (const m of src.match(LIB_RE) || []) hits.set(m, (hits.get(m) || 0) + 1)
  if (!hits.size) return null
  const rel = [...hits.entries()].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)[0][0]
  return { rel, base: path.basename(rel, path.extname(rel)) }
}

function testTexts(mineDir) {
  const dir = path.join(mineDir, 'upstream')
  if (!fs.existsSync(dir)) return []
  const out = []
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) { walk(p); continue }
      if (/[.](js|cjs|mjs)$/.test(e.name)) out.push(fs.readFileSync(p, 'utf8'))
    }
  }
  walk(dir)
  return out
}

const minesDir = path.join(ROOT, 'dispatch', 'mines')
const ids = only.length
  ? only
  : fs.readdirSync(minesDir).filter((d) => fs.statSync(path.join(minesDir, d)).isDirectory())

const rows = []
for (const id of ids) {
  const dir = path.join(minesDir, id)
  const t = targetOf(dir)
  if (!t) { rows.push({ id, verdict: 'skip', why: '判官里没出现 lib/**.js' }); continue }
  const texts = testTexts(dir)
  if (!texts.length) { rows.push({ id, target: t.rel, verdict: 'skip', why: '没有上游测试快照' }); continue }
  const re = new RegExp(t.base, 'g')
  const hits = texts.reduce((n, s) => n + (s.match(re) || []).length, 0)
  rows.push({ id, target: t.rel, hits, verdict: hits === 0 ? 'indirect' : 'direct' })
}

if (asJson) {
  console.log(JSON.stringify(rows, null, 2))
} else {
  for (const r of rows) {
    if (r.verdict === 'direct') console.log('  ok  ' + r.id + '　测试里点名 ' + r.hits + ' 次　' + r.target)
    else if (r.verdict === 'indirect') console.log('  BAD ' + r.id + '　测试里 0 次提到 ' + r.target + ' —— 间接靶子，判官分辨不了它')
    else console.log('  ..  ' + r.id + '　跳过（' + r.why + '）')
  }
  const bad = rows.filter((r) => r.verdict === 'indirect')
  console.log(bad.length ? '间接靶子 ' + bad.length + ' 个：' + bad.map((b) => b.id).join(', ') : '没有间接靶子')
}
process.exit(rows.some((r) => r.verdict === 'indirect') ? 4 : 0)
