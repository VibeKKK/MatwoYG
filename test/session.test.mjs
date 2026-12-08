import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import {
  normalizeId, sessionId, sessionDir, repoKey, sessionInfo,
  createSession, dropSession, listSessions, formatSession, SESSION_CONTRACT, SESSION_ENV,
} from '../lib/session.mjs'

const tmpRepo = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-test-'))
  const run = (a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' })
  run(['init', '-q'])
  run(['config', 'user.email', 't@t'])
  run(['config', 'user.name', 't'])
  run(['config', 'commit.gpgsign', 'false'])
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n')
  run(['add', '--', 'a.txt'])
  run(['commit', '-q', '-m', 'init'])
  return dir
}

test('会话名要能安全进目录名：空 / 只有分隔符 / 含 .. 一律视为没有身份', () => {
  assert.equal(normalizeId(''), '')
  assert.equal(normalizeId('   '), '')
  assert.equal(normalizeId('..'), '')
  assert.equal(normalizeId('../../etc'), 'etc', '斜杠被换成 - 后不该留下 .. 能穿出去')
  assert.equal(normalizeId('work a/b'), 'work-a-b')
  assert.equal(normalizeId('-.-'), '')
  assert.equal(normalizeId('x'.repeat(120)).length, 48)
})

test('身份只来自 ATWO_SESSION，没有就返回空串（不猜）', () => {
  assert.equal(sessionId({}), '')
  assert.equal(sessionId({ [SESSION_ENV]: '  ' }), '')
  assert.equal(sessionId({ [SESSION_ENV]: 'work-a' }), 'work-a')
})

test('会话树放系统临时目录、目录名带仓库指纹（放仓里会把源码数两遍）', () => {
  const repo = tmpRepo()
  const dir = sessionDir(repo, 'work-a')
  assert.ok(dir.startsWith(os.tmpdir()), '必须在 tmp 下，实得 ' + dir)
  assert.ok(!dir.toLowerCase().startsWith(repo.toLowerCase()), '不能落在仓里')
  assert.ok(dir.includes(repoKey(repo)), '目录名要带仓库指纹，否则不同仓同名会话会撞')
  // 同一个仓换个写法进来必须还是同一个 key
  const alt = path.join(repo, '.', 'sub', '..')
  assert.equal(repoKey(alt), repoKey(repo))
})

test('默认未隔离；设了环境变量才算隔离，且要区分「有树」与「在树里」', () => {
  const repo = tmpRepo()
  const off = sessionInfo(repo, {})
  assert.equal(off.contract, SESSION_CONTRACT)
  assert.equal(off.isolated, false)
  assert.equal(off.dir, '')
  assert.match(formatSession(off), /未隔离/)

  const on = sessionInfo(repo, { [SESSION_ENV]: 'work-a' })
  assert.equal(on.isolated, true)
  assert.equal(on.exists, false, '还没建就不该说存在')
  assert.equal(on.cwdInside, false, '当前进程没 cd 进去就不该说在树里')
  const txt = formatSession(on, { sessions: [] })
  assert.match(txt, /不在会话树里/)
  assert.match(txt, /不等于「在这个树里干活」/)
})

test('new 幂等：第二次返回 exists 而不是撞名失败', () => {
  const repo = tmpRepo()
  const a = createSession(repo, { id: 'work-a' })
  assert.equal(a.ok, true, JSON.stringify(a))
  assert.equal(a.reason, 'created')
  assert.ok(fs.existsSync(a.dir))
  const list = execFileSync('git', ['worktree', 'list'], { cwd: repo, encoding: 'utf8' })
  assert.ok(list.includes(a.dir.replace(/\\/g, '/')) || list.toLowerCase().includes(a.dir.toLowerCase()), 'git 应列出这棵树')

  const b = createSession(repo, { id: 'work-a' })
  assert.equal(b.ok, true)
  assert.equal(b.reason, 'exists')
  assert.equal(b.dir, a.dir)

  const rows = listSessions(repo, { [SESSION_ENV]: 'work-a' })
  assert.equal(rows.length, 1)
  assert.equal(rows[0].current, true)
  assert.equal(rows[0].exists, true)
})

test('drop 真的删掉目录并从登记表里消失', async () => {
  const repo = tmpRepo()
  const a = createSession(repo, { id: 'work-b' })
  const r = await dropSession(repo, { id: 'work-b' })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(fs.existsSync(a.dir), false, '目录应被删')
  assert.deepEqual(listSessions(repo, {}), [])
})

test('没有 id 时 new/drop 只报用法，不动盘', () => {
  const repo = tmpRepo()
  assert.equal(createSession(repo, {}).ok, false)
  assert.equal(createSession(repo, {}).reason, 'no-id')
})

test('账本要按会话切开：appendLog 必须补 session 列（静态守卫）', () => {
  // 这一条防的是「写了字段但没接上」—— 2026-12-07 appendLog 没被导入、
  // 报错被 catch{} 吞掉，于是「每次 gc 都记账」在账本里查不到一行。
  const src = fs.readFileSync(path.resolve('lib/memory.mjs'), 'utf8')
  assert.match(src, /process\.env\.ATWO_SESSION/, 'appendLog 必须读 ATWO_SESSION')
  assert.match(src, /row\.session\s*=\s*session/, '必须真的写进这一行')
})
