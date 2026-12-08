// 会话隔离：给每个改这个仓的对话一条自己的 worktree。
//
// 为什么需要：2026-12-07 多个会话同时改同一个工作区，撞了两次真事故 ——
// 临时 worktree 泄漏到 139 棵、以及我把对端 git add 进索引的 hunk 一起签了名。
// 闸门（atwo worktree gc / atwo commit）只能兜底，根治是「别在同一个目录里改」。
//
// 设计上的两个硬选择：
//
// 1) 会话树放系统临时目录，**不放 <repo>/.atw/sessions/**。放仓里会让 walk()
//    把同一份源码数第二遍（密度、seam、grep 全部重复计数），而这类污染是静默的。
//    代价是目录名要自带仓库指纹，否则不同仓的同名会话会撞。
//
// 2) 身份来自环境变量 ATWO_SESSION，不认识就诚实地退化成「共享工作区」。
//    宁可让 selfcheck 说「本会话没隔离」，也不假装隔离了 ——
//    假装隔离的后果是两个人以为各改各的，实际还在同一个目录里互相覆盖。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { releaseWorktree } from './worktree.mjs'

// worktree.mjs 的 runGit 没有导出，而且它连超时都不带 —— 这里自己包一层，省得两处行为不一样的 git。
function git (cwd, args) {
  return spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 30000 })
}

export const SESSION_CONTRACT = 'atwo-session/1'
export const SESSION_ENV = 'ATWO_SESSION'
const REGISTRY = path.join('.atw', 'sessions.json')

// 会话名要能进目录名：只留字母数字与 _-.，别的一律换成 -。
// 空名 / 全是分隔符 / 含 .. → 视为没有身份（返回空串），不做「猜一个」。
export function normalizeId (raw) {
  const s = String(raw == null ? '' : raw).trim()
  if (!s) return ''
  const safe = s.replace(/[^A-Za-z0-9_.-]+/g, '-').replace(/^[-.]+/, '').replace(/[-.]+$/, '')
  if (!safe || safe.includes('..')) return ''
  return safe.slice(0, 48)
}

export function sessionId (env = process.env) {
  return normalizeId(env && env[SESSION_ENV])
}

export function repoKey (repoRoot) {
  // 用真实路径的 sha1 前 8 位：同一个仓换相对路径进来也应算同一个 key。
  const real = (() => {
    try { return fs.realpathSync(path.resolve(repoRoot)) } catch { return path.resolve(repoRoot) }
  })()
  return crypto.createHash('sha1').update(real).digest('hex').slice(0, 8)
}

export function sessionDir (repoRoot, id) {
  const name = normalizeId(id)
  if (!name) return ''
  return path.join(os.tmpdir(), `atwo-session-${repoKey(repoRoot)}-${name}`)
}

function readRegistry (repoRoot) {
  const file = path.join(repoRoot, REGISTRY)
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) || {} } catch { return {} }
}

function writeRegistry (repoRoot, data) {
  const file = path.join(repoRoot, REGISTRY)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n')
}

export function sessionInfo (repoRoot, env = process.env) {
  const id = sessionId(env)
  const dir = id ? sessionDir(repoRoot, id) : ''
  const exists = !!dir && fs.existsSync(dir)
  return {
    contract: SESSION_CONTRACT,
    id,
    isolated: !!id,
    dir,
    exists,
    // 当前进程是不是已经在会话树里干活 —— 「隔离了」和「正在用隔离树」是两件事。
    cwdInside: !!dir && path.resolve(process.cwd()).toLowerCase().startsWith(path.resolve(dir).toLowerCase()),
    cwd: process.cwd(),
  }
}

// 幂等：已存在就返回 exists，不重复 add（重复 add 会撞名失败，看起来像 bug）。
export function createSession (repoRoot, { id, ref = 'HEAD' } = {}) {
  const name = normalizeId(id)
  if (!name) return { ok: false, reason: 'no-id', dir: '' }
  const root = path.resolve(repoRoot)
  const dir = sessionDir(root, name)

  const probe = git(root, ['rev-parse', '--git-dir'])
  if (probe.status !== 0) return { ok: false, reason: 'not-a-git-repo', dir }

  if (fs.existsSync(dir)) {
    writeRegistry(root, { ...readRegistry(root), [name]: { dir, ref, createdAt: new Date().toISOString() } })
    return { ok: true, reason: 'exists', dir }
  }

  // 行尾钉死：Windows 上 core.autocrlf 默认 true，检出写 CRLF 会让「副本与工作区字节一致」不成立。
  const add = git(root, ['-c', 'core.autocrlf=false', '-c', 'core.eol=lf', 'worktree', 'add', '--detach', dir, ref])
  if (add.status !== 0) {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* 不存在是常态 */ }
    return { ok: false, reason: `add-failed: ${String(add.stderr || add.stdout || '').trim().split('\n')[0]}`, dir }
  }
  writeRegistry(root, { ...readRegistry(root), [name]: { dir, ref, createdAt: new Date().toISOString() } })
  return { ok: true, reason: 'created', dir }
}

export async function dropSession (repoRoot, { id } = {}) {
  const name = normalizeId(id)
  if (!name) return { ok: false, reason: 'no-id' }
  const root = path.resolve(repoRoot)
  const reg = readRegistry(root)
  const dir = (reg[name] && reg[name].dir) || sessionDir(root, name)
  const res = await releaseWorktree(dir, { repo: root })
  delete reg[name]
  writeRegistry(root, reg)
  return { ok: res.ok !== false, reason: res.reason || (res.removed ? 'removed' : 'absent'), dir }
}

export function listSessions (repoRoot, env = process.env) {
  const reg = readRegistry(path.resolve(repoRoot))
  return Object.entries(reg).map(([id, v]) => ({
    id,
    dir: v.dir,
    ref: v.ref,
    createdAt: v.createdAt,
    exists: !!v.dir && fs.existsSync(v.dir),
    current: id === sessionId(env),
  }))
}

export function formatSession (info, { sessions = [] } = {}) {
  if (!info.isolated) {
    return [
      'session · 未隔离（共享工作区）',
      '  没设 ' + SESSION_ENV + '，所以你现在和别人改的是同一个目录。',
      '  开一条自己的：atwo session new --id <名字> 然后把这个会话的 ' + SESSION_ENV + ' 设成 <名字>。',
      '  这条会一直这样显示，直到环境变量真的生效 —— 我不会假装隔离了。',
    ].join('\n')
  }
  const lines = ['session · 已隔离 · ' + info.id]
  lines.push('  目录：' + info.dir + (info.exists ? '' : '（不存在，先 atwo session new）'))
  lines.push('  当前 cwd ' + (info.cwdInside ? '在会话树里' : '不在会话树里（' + info.cwd + '）'))
  if (!info.cwdInside) lines.push('  ℹ 只是「有一条会话树」不等于「在这个树里干活」，cd 进去才算')
  if (sessions.length) {
    lines.push('  已登记 ' + sessions.length + ' 条：')
    for (const s of sessions.slice(0, 6)) {
      lines.push('    ' + (s.current ? '→ ' : '  ') + s.id + '  ' + (s.exists ? '' : '(目录已不在) ') + s.dir)
    }
  }
  return lines.join('\n')
}
