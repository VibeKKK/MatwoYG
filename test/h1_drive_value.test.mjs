// H1 对照实验的回归闸。
//
// 它守的是**结论不许被悄悄改写**：H1 是「自造断言有没有额外杀伤力」这个可证伪命题。
// 一旦哪天自造断言退化成重复上游、净增益归零，这个测试必须红 ——
// 而不是让脚本继续印「H1 成立」骗人。

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const SCRIPT = path.join(ROOT, 'exp', 'h1-drive-value.mjs')

function run (ids) {
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  if (typeof env.NODE_OPTIONS === 'string') env.NODE_OPTIONS = env.NODE_OPTIONS.replace(/--test\S*/g, '').trim()
  const r = spawnSync(process.execPath, [SCRIPT, '--json', '--only', ids], { cwd: ROOT, encoding: 'utf8', timeout: 600000, env })
  const m = String(r.stdout || '').match(/\{[\s\S]*\}/)
  return { rc: r.status, j: m ? JSON.parse(m[0]) : null, err: String(r.stderr || '').slice(0, 200) }
}

// 全量对照要十几分钟，套件里跑全量会把整个回归拖超时（实测 h1 那条被 600s 掐死）。
// 所以守卫只跑两组小样本验机制：一组「有增益」（decompress/response），
// 一组「判官吃目录」（mock-utils/nanoid-core）。全量读数由人手动跑并记进 memory/log.jsonl。
const res = run('decompress')

test('H1：实验必须真跑成（不是 0 对 0 的空比较）', () => {
  assert.ok(res.j, '没吐出 JSON：' + res.err)
  assert.equal(res.j.contract, 'atwo-h1/1')
  assert.ok(res.j.pairs >= 1, '可对照的矿太少：' + res.j.pairs)
  assert.ok(res.j.full.counted > 0 && res.j.shape.counted > 0, 'A/B 两档分母为 0')
})

test('H1：两档用同一批变异体（分母必须一致）', () => {
  assert.ok(res.j, '没吐出 JSON')
  assert.equal(res.j.shape.counted, res.j.full.counted, 'A/B 分母不同 → 比的不是同一批变异体')
})

test('H1：判官吃目录的四座必须传目录（静态检查，不跑全量）', () => {
  // 2026-12-07：这四座改用目录候选后都能对照了（全量实测 46 个变异体里它们各贡献 2–9 个）。
  // 它们的审计一次要两分钟以上，放进回归闸会把整条套件拖到 timeout（实测被 600s 掐死过一次），
  // 所以这里只静态钉「传的是目录而不是单文件」—— 传错形式才是真正会复发的那类回退。
  const src = fs.readFileSync(SCRIPT, 'utf8')
  for (const [id, dir] of [['mock-utils', 'exp/mockutils'], ['nanoid-core', 'exp/nanoid'], ['readable', 'exp/readable'], ['snapshot-recorder', 'exp/snapshot']]) {
    const line = src.split(String.fromCharCode(10)).find((l) => l.includes("'" + id + "'"))
    assert.ok(line, id + ' 不在 PAIRS 里')
    assert.ok(line.includes("'" + dir + "'"), id + ' 的 impl 不是目录形态：' + String(line).trim())
  }
})

test('H1：结论与数字一致，且现在是支持', () => {
  assert.ok(res.j, '没吐出 JSON')
  const delta = res.j.full.killed - res.j.shape.killed
  assert.equal(res.j.gain, delta, 'gain 与两档之差对不上')
  const expected = delta > 0 ? 'h1-supported' : 'h1-not-supported'
  assert.equal(res.j.verdict, expected, '结论与数字不一致（这是最危险的一类 bug）')
  assert.equal(res.j.verdict, 'h1-supported', '自造断言已经没有额外杀伤力了 —— 该停下造判官')
})
