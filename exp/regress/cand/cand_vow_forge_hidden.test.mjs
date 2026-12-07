// 候选判官：vow forge 铸出来的 walkAt 必须跳过隐藏目录（对应 526aea4e）。
//
// 为什么这条能当判官：铸出的测试里有一段自带的 walkAt，它去数「目标目录里有多少文件」。
// 修复前它把产物目录（.vow/）和任何点开头的目录都算进去 → 好树也变红（期望 6 实得 7）。
// 所以这里造一棵「命中愿望 + 多一个隐藏目录」的树：
//   修复前：count 断言把隐藏目录里的文件也算进总数 → 铸出的测试红；
//   修复后：隐藏目录被跳过 → 绿。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

import { forge, writeForged } from '../lib/vow-forge.mjs'

const cleanEnv = () => {
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  if (typeof env.NODE_OPTIONS === 'string') env.NODE_OPTIONS = env.NODE_OPTIONS.replace(/--test\S*/g, '').trim()
  return env
}

test('铸出的 walkAt 跳过隐藏目录：好树必须绿', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vow-hidden-'))
  // 6 个可见文件，分 3 个日期目录 —— 愿望是「6 个文件分 3 个日期目录」
  for (const [day, mk] of [['2026-01-01', 0], ['2026-01-02', 2], ['2026-01-03', 4]]) {
    const d = path.join(root, day)
    fs.mkdirSync(d, { recursive: true })
    for (let i = 0; i < 2; i++) fs.writeFileSync(path.join(d, `${day}-${i}.jpg`), 'x')
  }
  // 隐藏目录：修复前会被 walkAt 数进去
  const hidden = path.join(root, '.vow')
  fs.mkdirSync(hidden, { recursive: true })
  fs.writeFileSync(path.join(hidden, 'vow-forged.test.mjs'), '// 产物，不该被计入\n')

  const wish = `${root} 里的 6 个文件按日期分成 3 个目录`
  const r = forge(wish)
  assert.equal(r.contract, 'atwo-vow-forge/1')
  const w = writeForged(r, path.join(root, '.vow'))
  assert.ok(fs.existsSync(w.file), '没铸出测试文件')

  const run = spawnSync(process.execPath, ['--test', w.file], { encoding: 'utf8', timeout: 120000, env: cleanEnv() })
  const out = (run.stdout || '') + (run.stderr || '')
  assert.equal(run.status, 0, '铸出的测试在好树上必须绿（隐藏目录被计入就是这条红）：' + out.slice(-400))
})
