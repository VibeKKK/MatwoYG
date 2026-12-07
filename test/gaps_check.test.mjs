// 五大缺口检查器的回归闸。
//
// 这个文件守的不是「gaps-check 能跑」，而是**它不许把缺口算成成立**：
// 缺口检查器自己是最容易变成自夸仪表盘的东西 —— 只要它永远印 ✓，人就以为缺口堵了。
// 所以这里至少钉死三件：五条都被检查到、每条都带数字、数字本身不是零/空。

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const SCRIPT = path.join(ROOT, 'exp', 'gaps-check.mjs')

function run () {
  // 我们的回归闸本身就是 node --test，会把 NODE_TEST_CONTEXT 传给子进程；
  // 子进程里再跑 node --test 相关的任何东西都会「跳过一切并退 0」—— 这里直接清掉。
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  if (typeof env.NODE_OPTIONS === 'string') env.NODE_OPTIONS = env.NODE_OPTIONS.replace(/--test\S*/g, '').trim()
  const r = spawnSync(process.execPath, [SCRIPT, '--json'], { cwd: ROOT, encoding: 'utf8', timeout: 300000, env })
  const m = String(r.stdout || '').match(/\{[\s\S]*\}/)
  return { rc: r.status, out: r.stdout || '', j: m ? JSON.parse(m[0]) : null }
}

test('五大缺口：五条都要被检查到（少一条就是漏检）', () => {
  const { j } = run()
  assert.ok(j, '没吐出 JSON')
  const names = j.rows.map((r) => r.gap)
  assert.equal(names.length, 5, '检查条数不是 5：' + names.join(','))
  for (const need of ['①', '②', '③', '④', '⑤']) {
    assert.ok(names.some((n) => n.startsWith(need)), '缺口 ' + need + ' 没有被检查')
  }
})

test('五大缺口：每一条都必须带可复算的数字', () => {
  const { j } = run()
  for (const r of j.rows) {
    assert.ok(r.numbers && typeof r.numbers === 'object', r.gap + ' 没有 numbers');
    assert.ok(Object.keys(r.numbers).length > 0, r.gap + ' 的 numbers 是空的')
  }
})

test('五大缺口：现在是全成立，且依据不许是「零/空」', () => {
  const { j, rc } = run()
  assert.equal(rc, 0, '检查器退出码不是 0（有缺口不成立）')
  assert.equal(j.ok, true)
  const by = Object.fromEntries(j.rows.map((r) => [r.gap[0], r]))
  // ① 密度必须是正数，且三种占比都要在场
  assert.ok(by['①'].numbers.assertsPerKLines > 0)
  assert.equal(typeof by['①'].numbers.externalShare, 'number')
  assert.ok(by['①'].numbers.mutation, '① 缺 mutation 汇总（有牙指标）')
  // ② 一个都不能缺 exports
  assert.equal(by['②'].numbers.missing, 0)
  assert.ok(by['②'].numbers.modules >= 21)
  // ③ 骨架必须真生成出字节
  assert.ok(by['③'].numbers.skeletonBytes > 0)
  // ④ 两个窗口判定都必须是 0（成功复位 + 窗口外不计）
  assert.equal(by['④'].numbers.afterSuccess, 0)
  assert.equal(by['④'].numbers.outsideWindow, 0)
  // ⑤ 路线图日志必须真有内容
  assert.equal(by['⑤'].numbers.hasLog, true)
})
