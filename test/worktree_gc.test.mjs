// 守卫：worktree gc 只清有把握的，绝不误删。
//
// 事故背景：这个仓库跑 regress / probe 会建大量临时 worktree，2026-12-07 实测堆到 133 棵
// （一半标 prunable），`git worktree list` 已经没法读了。清理本身简单，风险全在「删错」——
// 主工作区、别人正在跑的树、被 --keep 指定的，一个都不能动。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

import { planGc, applyGc } from '../lib/worktree-gc.mjs'

const sh = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8' })

function makeRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-gc-'))
  sh(root, 'init', '-q')
  sh(root, 'config', 'user.email', 'a@b.c')
  sh(root, 'config', 'user.name', 'a')
  fs.writeFileSync(path.join(root, 'x.txt'), 'x\n')
  sh(root, 'add', '-A')
  sh(root, 'commit', '-qm', 'init')
  return root
}

const mkTree = (root, name) => {
  const dir = path.join(os.tmpdir(), name)
  if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true })
  const r = sh(root, 'worktree', 'add', '-q', '--detach', dir, 'HEAD')
  assert.equal(r.status, 0, '建 worktree 失败：' + String(r.stderr || ''))
  return dir
}

test('目录已不在的临时树进 prune，主工作区永不进', () => {
  const root = makeRepo()
  const gone = mkTree(root, `atwo-wt-gc-gone-${Date.now()}`)
  fs.rmSync(gone, { recursive: true, force: true })

  const plan = planGc(root, { maxAgeHours: 24, cwd: root })
  assert.equal(plan.ok, true, plan.reason)
  assert.ok(plan.prune.some((x) => path.resolve(x.path) === path.resolve(gone)), '失效树应进 prune')
  assert.ok(plan.keep.some((x) => x.why === '主工作区'), '主工作区必须被保留')
  assert.ok(!plan.remove.some((x) => path.resolve(x.path) === path.resolve(root)))
})

test('超龄才删、没超龄保留；--keep 指定的绝不删', () => {
  const root = makeRepo()
  const fresh = mkTree(root, `atwo-wt-gc-fresh-${Date.now()}`)

  const planFresh = planGc(root, { maxAgeHours: 24, cwd: root })
  assert.ok(!planFresh.remove.some((x) => x.path === fresh), '刚建的树不该被删')
  assert.ok(planFresh.keep.some((x) => x.path === fresh && /还没超龄/.test(x.why)))

  // 把 mtime 拨回 48 小时前，模拟超龄
  const old = new Date(Date.now() - 48 * 3600 * 1000)
  fs.utimesSync(fresh, old, old)
  const planOld = planGc(root, { maxAgeHours: 24, cwd: root })
  assert.ok(planOld.remove.some((x) => x.path === fresh), '超龄树应进 remove')

  const planKeep = planGc(root, { maxAgeHours: 24, cwd: root, keep: [fresh] })
  assert.ok(!planKeep.remove.some((x) => x.path === fresh), '--keep 指定后不许删')
})

test('不命中临时前缀的树一律不动（宁可漏也不误删）', () => {
  const root = makeRepo()
  const normal = mkTree(root, `some-important-branch-${Date.now()}`)
  const old = new Date(Date.now() - 100 * 3600 * 1000)
  fs.utimesSync(normal, old, old)

  const plan = planGc(root, { maxAgeHours: 1, cwd: root })
  assert.ok(!plan.remove.some((x) => x.path === normal), '非临时树不许进 remove')
  assert.ok(plan.keep.some((x) => x.path === normal && /不是临时树/.test(x.why)))
})

test('applyGc 真删掉超龄树，且删完 git 不再列出它', () => {
  const root = makeRepo()
  const victim = mkTree(root, `atwo-wt-gc-del-${Date.now()}`)
  const old = new Date(Date.now() - 72 * 3600 * 1000)
  fs.utimesSync(victim, old, old)

  const plan = planGc(root, { maxAgeHours: 24, cwd: root })
  const applied = applyGc(root, plan)
  assert.equal(applied.ok, true, JSON.stringify(applied.failed))
  assert.ok(applied.removed.some((p) => path.resolve(p) === path.resolve(victim)))

  const after = sh(root, 'worktree', 'list', '--porcelain')
  assert.ok(!String(after.stdout).includes(victim), '删掉之后 git 不该再列出它')
})

test('gc 的记账真的能落地（appendLog 必须被导入，不是被 try/catch 吃掉）', () => {
  // 2026-12-07 事故：atwo.mjs 里写了 appendLog({taskId:'gc:worktree'})，
  // 但 atwo.mjs 从没 import 过 appendLog —— ReferenceError 被 `catch {}` 吞掉，
  // 于是「每次 gc 都记账」这句话在账本里查不到一行。静默吞错比不记账更坏。
  const src = fs.readFileSync(path.resolve('atwo.mjs'), 'utf8')
  assert.match(src, /import\s*\{[^}]*appendLog[^}]*\}\s*from\s*'\.\/lib\/memory\.mjs'/, 'atwo.mjs 必须导入 appendLog')
  assert.match(src, /taskId:\s*'gc:worktree'/, 'gc 的记账调用必须还在（别把功能删了来让测试绿）')
})
