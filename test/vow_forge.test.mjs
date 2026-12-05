// VOW 锻造炉的判官：铸出来的断言必须**有梯度** —— 好树绿、坏树红。
// 只验「能生成文件」等于给许愿机发免检章，所以这里造两棵树：
//   good：6 个文件各在各的分组里，没有重名
//   bad ：把其中一个文件复制进第二个分组 → 同一文件名出现在两处
// 同时守两条底线：①铸不出来的条目必须标 skeleton（不许拿空断言冒充判官）②生成物必须能在 node --test 下真跑。
import { test } from 'node:test'
import assert from 'node:assert'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const { forge, writeForged, FORGE_CONTRACT } = await import('../lib/vow-forge.mjs')
const { parseWish } = await import('../lib/vow.mjs')

function mkTree (bad = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vow-forge-'))
  const days = ['2026-01-01', '2026-01-02', '2026-01-03']
  let n = 0
  for (const d of days) {
    fs.mkdirSync(path.join(dir, d), { recursive: true })
    for (let i = 0; i < 2; i += 1) {
      n += 1
      fs.writeFileSync(path.join(dir, d, 'p' + n + '.jpg'), 'x')
    }
  }
  if (bad) {
    // 把 p1 再放一份到另一个分组 → 同一文件名出现在两处
    fs.copyFileSync(path.join(dir, '2026-01-01', 'p1.jpg'), path.join(dir, '2026-01-02', 'p1.jpg'))
  }
  return dir
}

function cleanEnv () {
  // 在 node:test 里再起 node --test 会继承 NODE_TEST_CONTEXT → 子进程直接跳过所有用例并退出 0，
  // 于是「坏树」被判成绿（同一个坑在 parse-http-date 判官上踩过，2026-12-06）。
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  if (env.NODE_OPTIONS) {
    env.NODE_OPTIONS = env.NODE_OPTIONS.split(/\s+/).filter((s) => s && !s.startsWith('--test')).join(' ')
  }
  return env
}

function runForged (dir, outDir) {
  const wish = parseWish('把 6 个文件按日期分文件夹，模糊的挑出来，原文件一个不能少')
  const r = forge(wish, { root: dir })
  const file = writeForged(r, outDir)
  const run = spawnSync(process.execPath, ['--test', file], { encoding: 'utf8', timeout: 120_000, env: cleanEnv() })
  return { r, file, run, out: (run.stdout || '') + (run.stderr || '') }
}

test('契约与计数：铸出来的条目 + skeleton = 全部条目', () => {
  const dir = mkTree()
  const wish = parseWish('把 6 个文件按日期分文件夹，模糊的挑出来，原文件一个不能少，再跑一次不能重复整理')
  const r = forge(wish, { root: dir })
  assert.equal(r.contract, FORGE_CONTRACT)
  assert.equal(r.forged + r.skeleton, wish.items.length)
  assert.ok(r.forged >= 2, '至少应铸出 2 条（分组 + 计数），实得 ' + r.forged)
  assert.ok(r.skeleton >= 1, '幂等那类必须老实标 skeleton，实得 ' + r.skeleton)
})

test('好树必绿：铸出来的断言能真跑过', () => {
  const dir = mkTree(false)
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'vow-out-'))
  const { run, out: text } = runForged(dir, out)
  assert.equal(run.status, 0, '好树上铸出来的判官应绿，实得 exit ' + run.status + '：' + text.slice(-500))
})

test('坏树必红：同一文件名出现在两个分组，判官必须报错', () => {
  const dir = mkTree(true)
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'vow-out-'))
  const { run, out: text } = runForged(dir, out)
  assert.notEqual(run.status, 0, '坏树上居然绿了 —— 这把尺子没有梯度：' + text.slice(-500))
  assert.ok(/出现在多处|实得/.test(text), '失败理由应说清哪一条挂了：' + text.slice(-400))
})

test('skeleton 不许冒充判官（不能出现永远通过的空 test）', () => {
  const dir = mkTree(false)
  const wish = parseWish('再跑一次不能重复整理')
  const r = forge(wish, { root: dir })
  assert.equal(r.forged, 0, '幂等条目不该被铸成可跑断言')
  assert.equal(r.skeleton, wish.items.length)
  assert.ok(r.text.includes('test.skip('), 'skeleton 必须用 test.skip 标出来')
  assert.ok(!/^test\(.*=> \{\}\);$/m.test(r.text), '不许生成空体 test')
})
