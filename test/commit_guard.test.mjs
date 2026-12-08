import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { planCommit, formatCommitPlan, normPath, stagedFiles, adoptedOf, COMMIT_GUARD_CONTRACT } from '../lib/commit-guard.mjs'
import { VERBS } from '../lib/cli-spec.mjs'

test('声明与索引一致时放行', () => {
  const p = planCommit({ declared: ['a.mjs', 'lib/b.mjs'], staged: ['a.mjs', 'lib/b.mjs'] })
  assert.equal(p.contract, COMMIT_GUARD_CONTRACT)
  assert.equal(p.ok, true)
  assert.deepEqual(p.extra, [])
  assert.deepEqual(p.missing, [])
})

test('索引里有没声明的文件必须拒，并列出是哪些', () => {
  // 这就是 2026-12-07 那次事故的形状：声明 1 个，索引里多出一个对端的文件。
  const p = planCommit({ declared: ['docs/report.md'], staged: ['docs/report.md', 'lib/fanout-run.mjs'] })
  assert.equal(p.ok, false, '多出别人的文件还放行，闸门等于没有')
  assert.deepEqual(p.extra, ['lib/fanout-run.mjs'])
  const txt = formatCommitPlan(p)
  assert.match(txt, /拒绝提交/)
  assert.match(txt, /lib\/fanout-run\.mjs/)
  assert.match(txt, /替别人签字/)
  assert.match(txt, /git restore --staged/)
})

test('--allow-extra 放行但仍要把多余文件摆在明面上', () => {
  const p = planCommit({ declared: ['a.mjs'], staged: ['a.mjs', 'b.mjs'] })
  const txt = formatCommitPlan(p, { allowExtra: true })
  assert.match(txt, /放行/)
  assert.match(txt, /b\.mjs/, '放行不等于隐身，必须打出来')
  assert.doesNotMatch(txt, /拒绝提交/)
})

test('路径归一：反斜杠、./ 前缀、大小写不同都算同一个文件', () => {
  const p = planCommit({ declared: ['Lib/A.mjs'], staged: ['.\\lib\\a.mjs'] })
  assert.equal(p.ok, true, 'Windows 上同一个文件换个写法就判「多出」，闸门会天天误报')
  assert.equal(normPath('.\\x\\Y.mjs'), 'x/y.mjs')
})

test('声明了却没改动不算错，但要提醒', () => {
  const p = planCommit({ declared: ['a.mjs', 'b.mjs'], staged: ['a.mjs'] })
  assert.equal(p.ok, true)
  assert.deepEqual(p.missing, ['b.mjs'])
  assert.match(formatCommitPlan(p), /没有改动（不算错）/)
})

test('空声明一律拒（防止「什么都不说就提交整个索引」）', () => {
  const p = planCommit({ declared: [], staged: ['a.mjs'] })
  assert.equal(p.ok, false)
})

test('真仓上 stagedFiles 能读出索引里的文件', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'commit-guard-'))
  const run = (args) => execFileSync('git', args, { cwd: tmp, encoding: 'utf8' })
  run(['init', '-q'])
  run(['config', 'user.email', 't@t'])
  run(['config', 'user.name', 't'])
  run(['config', 'commit.gpgsign', 'false'])
  fs.writeFileSync(path.join(tmp, 'a.txt'), 'a\n')
  fs.writeFileSync(path.join(tmp, 'b.txt'), 'b\n')
  run(['add', '--', 'a.txt', 'b.txt'])
  const r = stagedFiles(tmp)
  assert.equal(r.ok, true)
  assert.deepEqual(r.files.slice().sort(), ['a.txt', 'b.txt'])
  const p = planCommit({ declared: ['a.txt'], staged: r.files })
  assert.equal(p.ok, false, '真仓上也要拦住 b.txt')
  assert.deepEqual(p.extra, ['b.txt'])
})

test('commit 已登记成动词（否则 CLI 护栏先退 2，闸门等于不存在）', () => {
  assert.ok('commit' in VERBS, 'commit 必须进 cli-spec 的 VERBS —— --split 与 --require-test 都栽在「实现了但没登记」上')
  assert.ok(VERBS.commit.flags['--paths'], '--paths 必须有说明')
  assert.ok(VERBS.commit.flags['--msg-file'], '--msg-file 必须有说明')
  assert.ok(VERBS.commit.switches.includes('--allow-extra'), '逃生口必须显式存在，否则人只会去改代码')
})

test('CLI 缺参退 2 而不是崩（用法错必须可辨认）', () => {
  const r = spawnSync(process.execPath, ['atwo.mjs', 'commit', '--paths', 'a.mjs'], { cwd: path.resolve('.'), encoding: 'utf8' })
  assert.equal(r.status, 2, '缺 --msg-file 应退 2，实得 ' + r.status)
  assert.match(String(r.stderr || ''), /--msg-file|用法/)
})

test('CLI 拒绝把没声明的文件签上去（真仓实测，退 3）', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'commit-cli-'))
  const run = (a) => execFileSync('git', a, { cwd: tmp, encoding: 'utf8' })
  run(['init', '-q'])
  run(['config', 'user.email', 't@t'])
  run(['config', 'user.name', 't'])
  run(['config', 'commit.gpgsign', 'false'])
  fs.writeFileSync(path.join(tmp, 'mine.txt'), 'mine\n')
  fs.writeFileSync(path.join(tmp, 'theirs.txt'), 'theirs\n')
  fs.writeFileSync(path.join(tmp, 'msg.txt'), 'test commit\n')
  run(['add', '--', 'mine.txt', 'theirs.txt'])
  // 只声明 mine.txt，索引里却有 theirs.txt —— 必须被拦住，且不许留下提交。
  const atwoAbs = path.resolve('atwo.mjs')
  const r = spawnSync(process.execPath, [atwoAbs, 'commit', '--paths', 'mine.txt', '--msg-file', 'msg.txt'], { cwd: tmp, encoding: 'utf8' })
  assert.equal(r.status, 3, '应退 3（precondition），实得 ' + r.status + ' / ' + String(r.stdout || '').slice(0, 200))
  assert.match(String(r.stdout || ''), /theirs\.txt/)
  const log = spawnSync('git', ['log', '--oneline'], { cwd: tmp, encoding: 'utf8' })
  assert.equal(String(log.stdout || '').trim(), '', '拒绝了就不许留下任何提交')
})

test('decalred 文件已被别的提交带走时要指认出来（不是「没改动」那种含糊说法）', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'commit-adopted-'))
  const run = (a) => execFileSync('git', a, { cwd: tmp, encoding: 'utf8' })
  run(['init', '-q'])
  run(['config', 'user.email', 't@t'])
  run(['config', 'user.name', 't'])
  run(['config', 'commit.gpgsign', 'false'])
  fs.writeFileSync(path.join(tmp, 'theirs.txt'), 'v1\n')
  run(['add', '--', 'theirs.txt'])
  run(['commit', '-q', '-m', 'someone else lands it'])
  const sha = String(run(['rev-parse', '--short', 'HEAD'])).trim()

  // 工作区干净 + 最后碰它的提交不是 HEAD 之后的新提交 → 应报「被带走」
  fs.writeFileSync(path.join(tmp, 'later.txt'), 'x\n')
  run(['add', '--', 'later.txt'])
  run(['commit', '-q', '-m', 'later work'])

  const adopted = adoptedOf(tmp, ['theirs.txt', 'later.txt'])
  const t = adopted.find((x) => x.file === 'theirs.txt')
  assert.ok(t, 'theirs.txt 应被识别为被带走：' + JSON.stringify(adopted))
  assert.equal(t.sha, sha)
  assert.equal(t.isHead, false)
  const l = adopted.find((x) => x.file === 'later.txt')
  assert.equal(l.isHead, true, 'HEAD 自己提交的不算被带走')

  const txt = formatCommitPlan({ declared: [], staged: [], extra: [], missing: ['theirs.txt'], adopted })
  assert.match(txt, /已经被别的提交带走了/)
  assert.match(txt, new RegExp(sha))
})
