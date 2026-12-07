#!/usr/bin/env node
// 五大缺口的「能不能验」检查器。
//
// 为什么要有这个文件：五大缺口此前各有单测，但没有任何一个地方能回答
// 「这五条现在到底成立几条、依据是什么」。单测绿了不等于缺口堵了 ——
// 它只证明代码按我写的方式跑。这个脚本只做一件事：
// 对每条缺口给出**可复算的证据行**，能算就算、算不出就如实说算不出。
//
// 用法：
//   node exp/gaps-check.mjs            人读
//   node exp/gaps-check.mjs --json     机器读（字段：gap, ok, evidence, numbers）
// 退出码：0 五条全成立 / 1 至少一条不成立 / 4 环境坏到算不出来

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const JSON_OUT = process.argv.includes('--json')

const rows = []
const add = (gap, ok, evidence, numbers) => rows.push({ gap, ok, evidence, numbers })

function readJson (p, dflt) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return dflt }
}

// ── ① 判官密度：真值/千行必须能算，且外部与自造不许混算 ──────────────
{
  const { densityOf } = await import(pathToFileURL(path.join(ROOT, 'lib', 'oracle-density.mjs')).href)
  const d = densityOf(ROOT)
  const j = d.judges || {}
  // 字段形状是 density:{assertsPerKLines, externalPerKLines, externalShare}，不是扁平的 density 数字。
  const perK = d.density && d.density.assertsPerKLines
  const extPerK = d.density && d.density.externalPerKLines
  const mu = j.mutation || null
  // 三种「占比」不是一回事，必须分开说：密度质量占比（断言数加权）、例数占比、矿数占比。
  // 只报一个数会让人以为外部真值有 75%，实际上按密度只占 9% —— 那才是要改的地方。
  const hasAxes = typeof j.externalCases === 'number' && typeof j.selfCases === 'number'
  const ok = typeof perK === 'number' && perK > 0 && hasAxes
  add('①判官密度', ok,
    ok
      ? `密度 ${perK}/千行（外部 ${extPerK}/千行，占密度 ${Math.round((d.density.externalShare || 0) * 100)}%）；例数外部 ${Math.round((j.externalCases / Math.max(1, j.externalCases + j.selfCases)) * 100)}%；有牙 ${mu && mu.measuredMines ? mu.measuredMines + ' 座 ' + Math.round((mu.killRate || 0) * 100) + '%（' + mu.killed + '/' + mu.counted + '）' : '未测'}`
      : '密度或分轴字段算不出来（说明口径回退了）',
    { assertsPerKLines: perK, externalPerKLines: extPerK, externalShare: d.density.externalShare, externalCases: j.externalCases, selfCases: j.selfCases, mutation: mu })
}

// ── ② 跨模块记忆：每个模块都必须登记 exports，否则子会话读不到接口 ──────
{
  const p = readJson(path.join(ROOT, 'memory', 'project.json'), null)
  const mods = (p && p.modules) || []
  const missing = mods.filter((m) => !(m.exports || []).length).map((m) => m.id)
  const done = mods.filter((m) => m.status === 'done').length
  const ok = mods.length > 0 && missing.length === 0
  add('②跨模块记忆', ok,
    ok
      ? `${mods.length} 个模块全部登记了 exports（done ${done}），子会话能读到接口契约`
      : `有 ${missing.length} 个模块没有 exports：${missing.join(', ')}`,
    { modules: mods.length, done, missing: missing.length })
}

// ── ③ 设计层：规格文本必须能转成骨架（不打印代码，只验形状）───────────
{
  const { parseSpec, scaffoldOf } = await import(pathToFileURL(path.join(ROOT, 'lib', 'projectmem.mjs')).href)
  const spec = [
    '- demo | exp/demo/demo.js | 演示模块 | exports: alpha, beta | deps: —',
  ].join('\n')
  const parsed = parseSpec(spec)
  const first = (parsed.modules || [])[0]
  const skel = first ? scaffoldOf(first) : null
  const ok = !!(first && skel && /export function alpha/.test(skel) && /export function beta/.test(skel))
  add('③设计层', ok,
    ok
      ? '一行规格 → 模块账 → 骨架（alpha/beta 两个抛「未实现」的导出），人与机器读同一份'
      : '规格解析或骨架生成失败（' + JSON.stringify(parsed.problems || []) + '）',
    { parsedModules: (parsed.modules || []).length, skeletonBytes: skel ? skel.length : 0 })
}

// ── ④ 信誉账本不再自杀：时间窗内的连败才计数，窗口外不计 ──────────────
{
  const { tailStreak, penalizedLanes } = await import(pathToFileURL(path.join(ROOT, 'lib', 'reputation.mjs')).href)
  const now = Date.now()
  const H = 3600 * 1000
  const rowsIn = [
    { at: new Date(now - 10 * H).toISOString(), lane: 'laneA', verdict: 'revise' },
    { at: new Date(now - 9 * H).toISOString(), lane: 'laneA', verdict: 'revise' },
    { at: new Date(now - 8 * H).toISOString(), lane: 'laneA', verdict: 'revise' },
    { at: new Date(now - 1 * H).toISOString(), lane: 'laneA', verdict: 'accept' },
  ]
  const old = [
    { at: new Date(now - 100 * H).toISOString(), lane: 'laneB', verdict: 'revise' },
    { at: new Date(now - 99 * H).toISOString(), lane: 'laneB', verdict: 'revise' },
    { at: new Date(now - 98 * H).toISOString(), lane: 'laneB', verdict: 'revise' },
  ]
  const afterSuccess = tailStreak(rowsIn, 'laneA', { windowHours: 72 })
  const outsideWindow = tailStreak(old, 'laneB', { windowHours: 72 })
  const ok = afterSuccess === 0 && outsideWindow === 0
  const pen = typeof penalizedLanes === 'function' ? penalizedLanes([...rowsIn, ...old], { windowHours: 72, limit: 3 }) : null
  add('④信誉账本', ok,
    ok
      ? '三天前连败 + 之后一次成功 → 连败计数归零；窗口外的连败不计（长项目不会把所有通道拉黑）'
      : `窗口/复位不成立：成功后的 streak=${afterSuccess}、窗口外 streak=${outsideWindow}`,
    { afterSuccess, outsideWindow, penalized: pen ? (pen.size ?? pen.length ?? null) : null })
}

// ── ⑤ 长期路线图：必须有一份跨会话的账，且能回答「下一件事」─────────
{
  const p = readJson(path.join(ROOT, 'memory', 'project.json'), null)
  const logPath = path.join(ROOT, 'memory', 'roadmap.log')
  const hasLog = fs.existsSync(logPath) && fs.statSync(logPath).size > 0
  const lastLine = hasLog ? fs.readFileSync(logPath, 'utf8').trim().split('\n').pop() : ''
  const pending = ((p && p.modules) || []).filter((m) => m.status !== 'done').length
  // 「能回答下一件事」有两种合法形态：还有 pending（该报 id）或全做完（该说没有）。
  const answered = hasLog && /下一个|没有 pending/.test(lastLine)
  const ok = answered && pending === 0
  add('⑤路线图记忆', ok,
    ok
      ? `memory/roadmap.log 存在，最后一次规划如实说「${lastLine.split('下一个：').pop()}」`
      : `路线图不成立：log=${hasLog}、最后一行是否回答「下一件事」=${answered}、pending=${pending}`,
    { hasLog, pending, lastLine: lastLine.slice(0, 80) })
}

const bad = rows.filter((r) => !r.ok)
if (JSON_OUT) {
  console.log(JSON.stringify({ ok: bad.length === 0, rows }, null, 2))
} else {
  console.log('五大缺口 · 逐条证据\n')
  for (const r of rows) {
    console.log((r.ok ? '✓ ' : '✗ ') + r.gap + '  ' + r.evidence)
  }
  console.log('\n' + (bad.length === 0 ? '五条全部成立（证据行如上，可逐条复算）' : bad.length + ' 条不成立'))
}
process.exit(bad.length === 0 ? 0 : 1)
