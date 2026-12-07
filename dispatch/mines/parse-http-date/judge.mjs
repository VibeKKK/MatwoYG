'use strict'
// 外部判官（undici 的 test/utils/date.js，作者不是我们）。
// 契约：node judge.mjs <artifact> → 最后一行 {"passed","total","fail"}
//
// 两件事必须做对，否则「0 分」是假的：
// 1) 每次调用都建自己的临时沙箱。早先的版本直接覆盖 __dir 里的 lib/util/date.js，
//    进化并行跑两个候选时它们互相踩，结果全被记成 0 —— 一个 5/6 的产物在谱系里成了 0 分。
// 2) 用 fileURLToPath 而不是 URL.pathname —— 仓库路径带空格（ai team work），
//    pathname 会给成 %20，spawn 的 cwd 找不到。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
// 判官自己 spawn `node --test` 时必须先清掉这个变量：我们的回归闸本身就是 node --test，
// 它会把 NODE_TEST_CONTEXT 传给子进程，子进程再跑 --test 就「跳过一切并退 0」，
// 判官于是恒报「没读到汇总行」——同一坑第五次，这次一次性在全部判官里堵掉。
delete process.env.NODE_TEST_CONTEXT
if (typeof process.env.NODE_OPTIONS === 'string') {
  process.env.NODE_OPTIONS = process.env.NODE_OPTIONS.replace(/--testS*/g, '').trim()
}


const HERE = path.dirname(fileURLToPath(import.meta.url))
const TEST_SRC = path.join(HERE, 'test', 'utils', 'date.js')
const FEAT_SRC = path.join(HERE, 'lib', 'util', 'runtime-features.js')
const CASE_COUNT = 6 // 题面声明的例数：分母用它，而不是实测，防止「崩在 3 条」被算成 3/3

// --drive 追加 10 条边界断言（RFC850 两位年 / asctime / 非补零与非 GMT 被拒 / 返回 undefined 而非 NaN）
function driveExtra (cand) {
  const r = spawnSync(process.execPath, [path.join(HERE, 'drive.mjs'), cand], { encoding: 'utf8', timeout: 180000 })
  const out = String(r.stdout || '')
  const m = out.match(new RegExp('([0-9]+) 通过 / ([0-9]+) 失败'))
  if (!m) return { pass: 0, fail: 10, names: ['深度驱动没跑起来：' + String(r.stderr || out).slice(0, 110)] }
  const lines = out.split(String.fromCharCode(10)).map((l) => l.split(String.fromCharCode(13)).join(''))
  return { pass: Number(m[1]), fail: Number(m[2]), names: lines.filter((l) => l.trim().startsWith('FAIL')).map((l) => l.trim().slice(0, 100)) }
}

const artifact = process.argv[2]
if (!artifact || !fs.existsSync(artifact)) {
  console.log(JSON.stringify({ passed: 0, total: CASE_COUNT, fail: ['artifact 不存在'], detail: { pass: 0, fail: CASE_COUNT } }))
  process.exit(0)
}

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'judge-date-'))
let out = ''
let err = ''
try {
  fs.mkdirSync(path.join(sandbox, 'lib', 'util'), { recursive: true })
  fs.mkdirSync(path.join(sandbox, 'test', 'utils'), { recursive: true })
  fs.writeFileSync(path.join(sandbox, 'package.json'), JSON.stringify({ name: 'slice', private: true, type: 'commonjs' }))
  fs.copyFileSync(TEST_SRC, path.join(sandbox, 'test', 'utils', 'date.js'))
  fs.copyFileSync(FEAT_SRC, path.join(sandbox, 'lib', 'util', 'runtime-features.js'))
  fs.writeFileSync(path.join(sandbox, 'lib', 'util', 'date.js'), fs.readFileSync(artifact))
  // 关键：本判官常常是在另一个 `node --test` 里被调起的（回归闸就是这么用的）。
  // 子进程会继承 NODE_TEST_CONTEXT，node 会打「run() is being called recursively ... skipping running files」
  // 然后**一条测试都不跑** —— 于是「没跑起来」被汇总行缺失的兜底算成满分（把失败判成成功）。
  // 所以这里必须清掉测试上下文，让子进程是一个普通的 node。
  const cleanEnv = { ...process.env }
  delete cleanEnv.NODE_TEST_CONTEXT
  if (cleanEnv.NODE_OPTIONS) {
    cleanEnv.NODE_OPTIONS = cleanEnv.NODE_OPTIONS.split(/\s+/).filter((t) => t && t !== '--test' && !t.startsWith('--test-')).join(' ')
    if (!cleanEnv.NODE_OPTIONS) delete cleanEnv.NODE_OPTIONS
  }
  const r = spawnSync(process.execPath, ['--test', path.join(sandbox, 'test', 'utils', 'date.js')], {
    cwd: sandbox,
    encoding: 'utf8',
    timeout: 120000,
    env: cleanEnv,
  })
  out = String(r.stdout || '')
  err = String(r.stderr || '')
} finally {
  try { fs.rmSync(sandbox, { recursive: true, force: true }) } catch { /* 删不掉不影响读数 */ }
}

// 留一条调用流水：判官被谁以什么参数叫过、给出了什么。没有它，『0 分』到底是谁的锅只能猜。
try { fs.appendFileSync(path.join(HERE, 'judge-calls.log'), JSON.stringify({ at: new Date().toISOString(), argv: process.argv.slice(2), cwd: process.cwd(), bytes: (()=>{try{return fs.statSync(artifact).size}catch{return -1}})() }) + String.fromCharCode(10)) } catch {}

const CROSS = String.fromCharCode(10006) // ✖
const NL = String.fromCharCode(10)
const lines = (out + NL + err).split(NL)

// describe 级也会打一条 ✖（名字就是 describe 标题），算进失败会让「全挂」变成 7 条。
const describeTitles = new Set()
for (const m of fs.readFileSync(TEST_SRC, 'utf8').matchAll(/describe\('([^']+)'/g)) describeTitles.add(m[1])

const fails = []
for (const raw of lines) {
  const t = raw.trim()
  if (!t.startsWith(CROSS)) continue
  const m = t.match(new RegExp('^' + CROSS + '\\s+(.+?)\\s+\\(\\d'))
  if (!m) continue
  const name = m[1].trim()
  if (!name || describeTitles.has(name) || fails.includes(name)) continue
  fails.push(name)
}

// 汇总行优先（node --test 自己算的，最准）；没有汇总才按叶子失败数倒推。
const sumPass = out.match(/pass (\d+)/)
const sumFail = out.match(/fail (\d+)/)
const passed = sumPass && sumFail ? Number(sumPass[1]) : Math.max(0, CASE_COUNT - fails.length)
// 「一条汇总行都没有」只能说明**这次没测成**，不能说明实现对了。
// 以往这里是「按叶子失败数倒推」的兜底，配上 note 就变成「没跑起来 = 满分」——
// 今天在 node --test 里被 NODE_TEST_CONTEXT 触发过一次，空壳拿了 6/6。
// 规矩：没汇总行 → 0 分 + 明确理由，绝不发满分。
const result = {
  passed,
  total: CASE_COUNT,
  fail: fails.slice(0, 12),
  detail: { pass: passed, fail: sumFail ? Number(sumFail[1]) : fails.length }
}
if (!sumPass || !sumFail) {
  result.passed = 0
  result.detail = { pass: 0, fail: CASE_COUNT }
  result.fail = fails.length ? fails.slice(0, 12) : ['没拿到汇总行（本次没测成）']
  result.note = '本次没测成（没有 pass/fail 汇总行）：' + (err || out).slice(-200)
}
if (!process.argv.includes('--no-drive')) {
  const d = driveExtra(artifact)
  result.passed += d.pass
  result.total += d.pass + d.fail
  result.fail.push(...d.names)
  result.detail = { pass: result.passed, fail: result.fail.length }
}
console.log(JSON.stringify(result))
