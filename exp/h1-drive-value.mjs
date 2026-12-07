#!/usr/bin/env node
// H1 对照实验：自造断言（drive）到底有没有额外的杀伤力？
//
// 这个实验要能证伪的命题是「我写的深度断言只是重复上游测试已有的东西」。
// 做法是同一把判官、同一批变异体，跑两次：
//   A 档 = 只有上游证据（判官加 --no-drive，只剩 shape 部分）
//   B 档 = 上游证据 + 自造驱动（默认口径）
// 两档杀死率之差，就是自造断言独有的贡献。差为 0 就说明 H1 不成立 ——
// 那时应该停止造判官，把力气花在别处，而不是自我安慰「多写点总没坏处」。
//
// 用法：node exp/h1-drive-value.mjs [--json]
// 退出码：0 实验跑完（无论结论）/ 4 一条都没跑成（数据不可用）

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { audit } from './mutate.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const JSON_OUT = process.argv.includes('--json')
// --only a,b,c：只跑这几座矿。全量对照要十几分钟，回归闸里跑全量会把整个套件拖超时，
// 所以守卫用子集验「机制对不对」，全量读数由人手动跑并记账。
const ONLY = (() => {
  const i = process.argv.indexOf('--only')
  if (i < 0) return null
  return new Set(String(process.argv[i + 1] || '').split(',').map((x) => x.trim()).filter(Boolean))
})()

// 只列「judge 支持 --no-drive」的矿：不支持的话 A/B 两档完全一样，比了等于没比。
const PAIRS = [
  ['coreutil', 'exp/coreutil/util.js', 'dispatch/mines/coreutil/judge.cjs'],
  ['decompress', 'exp/decompress/decompress.js', 'dispatch/mines/decompress/judge.cjs'],
  ['decorator-handler', 'exp/decorator/handler.js', 'dispatch/mines/decorator-handler/judge.cjs'],
  ['dispatcher', 'exp/dispatcher/dispatcher.cjs', 'dispatch/mines/dispatcher/judge.cjs'],
  ['dlv', 'exp/dlv/dlv.cjs', 'dispatch/mines/dlv/judge.cjs'],
  ['errors', 'exp/errors/errors.cjs', 'dispatch/mines/errors/judge.cjs'],
  ['fixed-queue', 'exp/fixedqueue/fixed-queue.cjs', 'dispatch/mines/fixed-queue/judge.cjs'],
  ['memory-cache-store', 'exp/cache/memory-cache-store.cjs', 'dispatch/mines/memory-cache-store/judge.cjs'],
  // 这四座判官吃目录：传目录才比得了；传单文件基线就跑不起来（曾被我记成「不可对照」）。
  ['mock-utils', 'exp/mockutils', 'dispatch/mines/mock-utils/judge.cjs'],
  ['nanoid-core', 'exp/nanoid', 'dispatch/mines/nanoid-core/judge.mjs'],
  ['parse-http-date', 'exp/date/date.cjs', 'dispatch/mines/parse-http-date/judge.mjs'],
  ['readable', 'exp/readable', 'dispatch/mines/readable/judge.cjs'],
  ['redirecthandler', 'exp/redirect/redirect-handler.cjs', 'dispatch/mines/redirecthandler/judge.cjs'],
  ['response', 'exp/response/response.js', 'dispatch/mines/response/judge.cjs'],
  ['retryhandler', 'exp/retry/retry-handler.cjs', 'dispatch/mines/retryhandler/judge.cjs'],
  ['snapshot-recorder', 'exp/snapshot', 'dispatch/mines/snapshot-recorder/judge.cjs'],
  ['socks5-utils', 'exp/socks5/socks5.js', 'dispatch/mines/socks5-utils/judge.cjs'],
  ['sqlite-cache-store', 'exp/cache/sqlite-cache-store.cjs', 'dispatch/mines/sqlite-cache-store/judge.cjs'],
]

const rows = []
for (const [id, impl, judge] of PAIRS) {
  if (ONLY && !ONLY.has(id)) continue
  if (!fs.existsSync(path.join(ROOT, impl))) { rows.push({ id, skipped: '实现文件不在' }); continue }
  try {
    const shape = audit({ impl, judge, judgeArgs: ['--no-drive'] })
    const full = audit({ impl, judge })
    rows.push({
      id,
      shape: { killed: shape.killed, counted: shape.total, killRate: shape.killRate, survivors: shape.survivors.length },
      full: { killed: full.killed, counted: full.total, killRate: full.killRate, survivors: full.survivors.length },
      gain: full.killed - shape.killed,
    })
  } catch (e) {
    rows.push({ id, skipped: String(e && e.message).slice(0, 90) })
  }
}

// 注意两类「0」不是一回事：
//   counted === 0 → 不可对照（判官吃目录，这里传的是单文件，基线就跑不起来），必须单列；
//   killed === 0   → 真·零杀伤（有变异体、一个都没抓住）。
// 混在一起会把「没比成」算成「没增益」。
const live = rows.filter((r) => !r.skipped && r.full.counted > 0)
const notComparable = rows.filter((r) => !r.skipped && r.full.counted === 0).map((r) => r.id)
const sK = live.reduce((n, r) => n + r.shape.killed, 0)
const sT = live.reduce((n, r) => n + r.shape.counted, 0)
const fK = live.reduce((n, r) => n + r.full.killed, 0)
const fT = live.reduce((n, r) => n + r.full.counted, 0)
const gained = live.filter((r) => r.gain > 0)
const wasted = live.filter((r) => r.gain === 0)

const summary = {
  contract: 'atwo-h1/1',
  pairs: live.length,
  shape: { killed: sK, counted: sT, killRate: sT ? Math.round((sK / sT) * 1000) / 1000 : null },
  full: { killed: fK, counted: fT, killRate: fT ? Math.round((fK / fT) * 1000) / 1000 : null },
  gain: fK - sK,
  minesWithGain: gained.map((r) => r.id),
  notComparable,
  minesWithoutGain: wasted.map((r) => r.id),
  verdict: (fK - sK) > 0 ? 'h1-supported' : 'h1-not-supported',
  rows,
}

if (JSON_OUT) {
  console.log(JSON.stringify(summary, null, 2))
} else {
  console.log('H1 对照：自造断言有没有额外杀伤力\n')
  console.log('矿'.padEnd(22) + 'A 上游-only'.padEnd(14) + 'B 加驱动'.padEnd(14) + '净增')
  for (const r of rows) {
    if (r.skipped) { console.log(r.id.padEnd(22) + '跳过：' + r.skipped); continue }
    const fmt = (x) => `${String(Math.round((x.killRate ?? 0) * 100)).padStart(3)}% ${x.killed}/${x.counted}`
    console.log(r.id.padEnd(22) + fmt(r.shape).padEnd(14) + fmt(r.full).padEnd(14) + (r.gain > 0 ? '+' + r.gain : String(r.gain)))
  }
  console.log('')
  console.log(`A 档 上游-only  杀死 ${sK}/${sT}`)
  console.log(`B 档 加自造驱动  杀死 ${fK}/${fT}`)
  console.log(`净增 ${fK - sK} 处；有增益的矿 ${gained.length} 座，零增益 ${wasted.length} 座`)
  console.log(`结论：${summary.verdict === 'h1-supported' ? 'H1 成立（自造断言带来了上游证据看不到的杀伤力）' : 'H1 不成立（自造断言没有额外贡献，应停造判官）'}`)
  if (wasted.length) console.log(`零增益的矿（自造断言与上游重复）：${wasted.map((r) => r.id).join(', ')}`)
  if (notComparable.length) console.log(`不可对照（判官吃目录，需目录候选）：${notComparable.join(', ')}`)
}

if (!live.length) process.exit(4)
