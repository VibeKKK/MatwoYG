// H1 对照实验的回归闸。
//
// 它守的是**结论不许被悄悄改写**：H1 是「自造断言有没有额外杀伤力」这个可证伪命题。
// 一旦哪天自造断言退化成重复上游、净增益归零，这个测试必须红 ——
// 而不是让脚本继续印「H1 成立」骗人。

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const SCRIPT = path.join(ROOT, 'exp', 'h1-drive-value.mjs')

function run () {
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  if (typeof env.NODE_OPTIONS === 'string') env.NODE_OPTIONS = env.NODE_OPTIONS.replace(/--test\S*/g, '').trim()
  const r = spawnSync(process.execPath, [SCRIPT, '--json'], { cwd: ROOT, encoding: 'utf8', timeout: 900000, env })
  const m = String(r.stdout || '').match(/\{[\s\S]*\}/)
  return { rc: r.status, j: m ? JSON.parse(m[0]) : null, err: String(r.stderr || '').slice(0, 200) }
}

const res = run()

test('H1：实验必须真跑成（不是 0 对 0 的空比较）', () => {
  assert.ok(res.j, '没吐出 JSON：' + res.err)
  assert.equal(res.j.contract, 'atwo-h1/1')
  assert.ok(res.j.pairs >= 10, '可对照的矿太少：' + res.j.pairs)
  assert.ok(res.j.full.counted > 0 && res.j.shape.counted > 0, 'A/B 两档分母为 0')
})

test('H1：两档用同一批变异体（分母必须一致）', () => {
  assert.ok(res.j, '没吐出 JSON')
  assert.equal(res.j.shape.counted, res.j.full.counted, 'A/B 分母不同 → 比的不是同一批变异体')
})

test('H1：判官吃目录的四座也必须进对照（传目录，不是单文件）', () => {
  assert.ok(res.j, '没吐出 JSON')
  assert.ok(Array.isArray(res.j.notComparable), '缺 notComparable 字段')
  // 2026-12-07：这四座改用目录候选后都能对照了。此前把它们记成「不可对照」是把
  // 「我没接好接口」说成「没法比」—— 现在要求它们必须真的出现在 rows 里且有分母。
  for (const id of ['mock-utils', 'nanoid-core', 'readable', 'snapshot-recorder']) {
    const row = res.j.rows.find((r) => r.id === id)
    assert.ok(row && row.full, id + ' 不在对照结果里')
    assert.ok(row.full.counted > 0, id + ' 的分母是 0（说明又退回单文件传参了）')
    assert.ok(!res.j.notComparable.includes(id), id + ' 不该再被标成不可对照')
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
