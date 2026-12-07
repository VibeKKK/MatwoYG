// worktree 垃圾回收：这个仓库跑 regress / probe / patch 会建大量临时 worktree，
// 跑完不清理就会堆到一百多个（2026-12-07 实测 133 个，其中一半标了 prunable）。
//
// 清理只做两件有把握的事：
//   1. prunable —— 目录已经不在了，git 还记着（`git worktree prune` 就能收）。
//   2. 超龄的临时树 —— 路径里带约定前缀（atwo-wt- / regress-live- / probe）且 mtime 早于阈值。
//
// 绝不碰：主工作区、当前 cwd 所在的那棵、显式 --keep 里的、以及任何不在临时目录下的树。
// 判据宁可漏也不要误删 —— 删错一棵树等于毁掉别人正在跑的活。
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

import { listWorktrees } from './worktree.mjs'

export const GC_CONTRACT = 'atwo-worktree-gc/1'

// 只认这三种来历，别的一概不动。
const TMP_PATTERNS = [/atwo-wt-/, /regress-live-/, /\.probe[\\/]wt-/, /mg-head-audit/, /tmp-flaky/]

const isTempish = (p) => TMP_PATTERNS.some((re) => re.test(String(p).replace(/\\/g, '/')))

const ageHoursOf = (p) => {
  try {
    const st = fs.statSync(p)
    return (Date.now() - st.mtimeMs) / 3600000
  } catch {
    return null // 目录不在了 —— 那是 prunable 那一类，不走这条
  }
}

export function planGc(srcDir, { maxAgeHours = 24, keep = [], cwd = process.cwd() } = {}) {
  const listed = listWorktrees(srcDir)
  if (!listed.ok) return { ok: false, contract: GC_CONTRACT, reason: listed.reason, prune: [], remove: [], keep: [] }

  const root = path.resolve(srcDir || '.')
  const selfDir = path.resolve(cwd)
  const keepSet = new Set((keep || []).map((p) => path.resolve(p)))

  const prune = []
  const remove = []
  const kept = []

  for (const entry of listed.entries) {
    const p = String(entry.path).replace(/\//g, path.sep)
    const abs = path.resolve(p)

    if (abs === root) { kept.push({ path: p, why: '主工作区' }); continue }
    if (abs === selfDir) { kept.push({ path: p, why: '当前目录所在' }); continue }
    if (keepSet.has(abs)) { kept.push({ path: p, why: '--keep 指定' }); continue }
    if (!isTempish(abs)) { kept.push({ path: p, why: '不是临时树（没命中约定前缀）' }); continue }

    if (!fs.existsSync(abs)) { prune.push({ path: p, ref: entry.ref }); continue }

    const age = ageHoursOf(abs)
    if (age === null) { prune.push({ path: p, ref: entry.ref }); continue }
    if (age >= maxAgeHours) remove.push({ path: p, ref: entry.ref, ageHours: Math.round(age) })
    else kept.push({ path: p, why: `还没超龄（${age.toFixed(1)}h < ${maxAgeHours}h）` })
  }

  return {
    ok: true,
    contract: GC_CONTRACT,
    reason: null,
    prune,
    remove,
    keep: kept,
    total: listed.entries.length,
  }
}

const runGit = (cwd, args) =>
  spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 120000 })

export function applyGc(srcDir, plan) {
  if (!plan || plan.ok !== true) return { ok: false, pruned: 0, removed: [], failed: [], reason: '计划的 ok 不是 true' }

  const root = path.resolve(srcDir || '.')
  const failed = []
  const removed = []
  let pruned = 0

  if (plan.prune.length) {
    const r = runGit(root, ['worktree', 'prune'])
    if (r.status === 0) pruned = plan.prune.length
    else failed.push({ what: 'prune', why: String(r.stderr || r.stdout || '').slice(0, 200) })
  }

  for (const item of plan.remove) {
    const r = runGit(root, ['worktree', 'remove', '--force', '--force', item.path])
    if (r.status === 0) removed.push(item.path)
    else failed.push({ what: item.path, why: String(r.stderr || r.stdout || '').slice(0, 200) })
  }

  return { ok: failed.length === 0, pruned, removed, failed }
}

export function formatGcPlan(plan, { applied = null, limit = 6 } = {}) {
  if (!plan || plan.ok !== true) return `worktree gc：算不出来（${plan && plan.reason}）`
  const lines = []
  lines.push(`worktree gc${applied ? '（已执行）' : ' · 只是计划'}`)
  lines.push(`  一共 ${plan.total} 棵 · 目录已不在 ${plan.prune.length} · 超龄可删 ${plan.remove.length} · 保留 ${plan.keep.length}`)
  const show = (arr, fmt) => arr.slice(0, limit).map(fmt).forEach((l) => lines.push('  ' + l))
  show(plan.prune, (x) => `× 已失效（目录不在）：${x.path}`)
  show(plan.remove, (x) => `× 超龄 ${x.ageHours}h：${x.path}`)
  if (plan.remove.length > limit) lines.push(`  …还有 ${plan.remove.length - limit} 棵超龄的`)
  if (applied) {
    lines.push(`  结果：prune ${applied.pruned} · 删掉 ${applied.removed.length} · 失败 ${applied.failed.length}`)
    applied.failed.slice(0, 3).forEach((f) => lines.push(`  ! ${f.what}：${f.why}`))
  } else if (plan.remove.length || plan.prune.length) {
    lines.push('  真要清：node atwo.mjs worktree gc --apply')
  }
  return lines.join('\n')
}
