// 提交前闸：只签字自己声明的那几个文件。
//
// 为什么要有：2026-12-07 我提交一份报告，索引里还躺着对端 `git add` 进去的
// `lib/fanout-run.mjs` hunk，`git commit` 不带路径就把那半截一起签了名 ——
// 两条既有契约因此变红一整轮，报告里的归因也写错了。
//
// 判据只有一条：索引里出现的每个文件，都必须在你的声明清单里。
// 声明了但没改动不算错（可能本就干净）；索引里有而没声明的，一律拒。

import { execFileSync } from 'node:child_process'

export const COMMIT_GUARD_CONTRACT = 'atwo-commit-guard/1'

function git (cwd, args) {
  try {
    return { ok: true, out: execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() }
  } catch (e) {
    return { ok: false, out: String((e.stderr || e.stdout || e.message || '')).trim() }
  }
}

// Windows 上路径大小写不敏感，分隔符也可能混用 —— 归一化后再比，否则会误判「多出」。
export function normPath (p) {
  return String(p || '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .toLowerCase()
}

export function stagedFiles (cwd = process.cwd()) {
  const r = git(cwd, ['diff', '--cached', '--name-only'])
  if (!r.ok) return { ok: false, files: [], why: r.out }
  return { ok: true, files: r.out ? r.out.split(/\r?\n/).filter(Boolean) : [], why: '' }
}

// 声明 vs 索引：extra 是危险的那一侧，missing 只是提醒。
export function planCommit ({ declared = [], staged = [] } = {}) {
  const want = new Set(declared.map(normPath).filter(Boolean))
  const have = staged.map((f) => ({ raw: f, key: normPath(f) }))
  const extra = have.filter((h) => !want.has(h.key)).map((h) => h.raw)
  const stagedKeys = new Set(have.map((h) => h.key))
  const missing = declared.filter((d) => !stagedKeys.has(normPath(d)))
  return {
    contract: COMMIT_GUARD_CONTRACT,
    ok: extra.length === 0 && declared.length > 0,
    declared: declared.slice(),
    staged: staged.slice(),
    extra,
    missing,
    adopted: [],
  }
}

// 反方向的事故：我声明了、但索引里没有 —— 因为**别人已经替我提交了**。
// 2026-12-08 实测：我的 lib/session.mjs 被对端的 `0880751 feat(lanes)` 一起带走，
// atwo.mjs / cli-spec / contract_freeze 的接线被 `d07d35b feat(lock)` 带走，
// 于是「提交归属」记错了人（代码没丢，但审计链断了）。
// 判据：文件在工作区干净（与 HEAD 一致）且最后碰它的提交不是 HEAD。
export function adoptedOf (cwd, files = []) {
  const out = []
  for (const f of files) {
    const clean = git(cwd, ['diff', '--quiet', 'HEAD', '--', f])
    if (!clean.ok) continue // 有未提交改动 → 不是被别人带走，是 add 没生效
    const sha = git(cwd, ['log', '-1', '--format=%h', '--', f])
    const head = git(cwd, ['rev-parse', '--short', 'HEAD'])
    if (!sha.ok || !head.ok) continue
    const s = String(sha.out || '').trim()
    if (!s) continue
    out.push({ file: f, sha: s, isHead: s === String(head.out || '').trim() })
  }
  return out
}

export function formatCommitPlan (p, { allowExtra = false } = {}) {
  const lines = ['commit guard · ' + (p.ok ? '可以提交' : allowExtra ? '可以提交（放行了多余文件）' : '拒绝提交')]
  lines.push('  声明 ' + p.declared.length + ' 个 · 索引 ' + p.staged.length + ' 个')
  if (p.extra.length) {
    lines.push('  ' + (allowExtra ? '放行' : '✗ 索引里还有没声明的文件') + '（' + p.extra.length + '）：')
    for (const f of p.extra.slice(0, 8)) lines.push('    · ' + f)
    if (p.extra.length > 8) lines.push('    …还有 ' + (p.extra.length - 8) + ' 个')
    if (!allowExtra) {
      lines.push('  这些不是你这次的改动，签上去等于替别人签字。三种处置：')
      lines.push('    1) 撤出索引：git restore --staged -- <上面那些路径>')
      lines.push('    2) 真要一起提交：加 --allow-extra（并写清理由）')
      lines.push('    3) 只想提交自己的：atwo commit --paths a,b --msg-file f.txt')
    }
  }
  if (p.missing.length) {
    lines.push('  ℹ 声明了但没有改动（不算错）：' + p.missing.slice(0, 6).join(', ') + (p.missing.length > 6 ? ' …' : ''))
  }
  // 被别处带走的那一侧：代码没丢，但「谁提交的」记错了人 —— 审计链断在这里。
  const adopted = (p.adopted || []).filter((x) => !x.isHead)
  if (adopted.length) {
    lines.push('  ⚠ 这些改动已经被别的提交带走了（不是你这次签的）：')
    for (const a of adopted.slice(0, 6)) lines.push('    · ' + a.file + '  ← ' + a.sha)
    lines.push('  代码不丢，但归属记错了人。下次改完先提交，别让并发窗口替你签。')
  }
  return lines.join('\n')
}
