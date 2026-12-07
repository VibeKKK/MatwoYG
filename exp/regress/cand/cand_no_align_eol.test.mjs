// 归档：不可判（2026-12-07）。理由见 docs/KNOWN-LIMITS.md §5 —— 这条判据量的是 git 的 diff 规模，
// 而 Windows 上 core.autocrlf 会先把 EOL 归一，空改动的副本本身就出非空 diff（实测 2/2 红）。
// 判据被环境吃掉，不是代码不对。留着是为了下次有人想「顺手修一下它」时先看见这句。
// 候选判官（regress 第 24 条靶子）：ee0b9aaa「删掉 alignEolToMain —— 它自己造成了整文件 diff」
//
// 修复前的行为：`diffOf()` 先把副本里的文件统一改成主仓的 EOL，于是**只改了一行的文件**
// 在 diff 里整文件都变成改动（CRLF↔LF 每行都算一次），人读出口看到的是几百行红绿噪声，
// 真正那一行埋在里面。删掉 alignEolToMain 之后，副本保留原 EOL，diff 就该只剩那一行。
//
// 判据钉的是「diff 的规模」而不是实现细节：
//   1. 只改一行 → diff 里新增/删除行合计 ≤ 2（一行删、一行加）
//   2. 那一行确实是改动的内容
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { diffOf } from '../../../lib/writeback.mjs'

const mk = (text) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cand-eol-'))
  const repo = path.join(root, 'main')
  fs.mkdirSync(repo)
  const g = (...args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8' })
  g('init', '-q')
  g('config', 'user.email', 'a@b.c')
  g('config', 'user.name', 'a')
  fs.writeFileSync(path.join(repo, 'x.mjs'), text, 'utf8')
  g('add', '-A')
  g('commit', '-qm', 'init')
  const work = path.join(root, 'work')
  fs.cpSync(repo, work, { recursive: true })
  return { root, repo, work }
}

test('改一行就只出一行 diff（EOL 不许把整文件染红）', () => {
  const crlf = ['const a = 1', 'const b = 2', 'const c = 3', 'const d = 4', ''].join('\r\n')
  const { repo, work } = mk(crlf)
  // 只动第三行，且保持 CRLF（这正是人用编辑器改一行的样子）
  fs.writeFileSync(path.join(work, 'x.mjs'), crlf.replace('const c = 3', 'const c = 33'), 'utf8')

  const r = diffOf(work, repo)
  assert.equal(r.ok, true, 'diffOf 应成功')
  const lines = String(r.diff).split('\n')
  const changed = lines.filter((l) => /^[+-]/.test(l) && !/^(\+\+\+|---)/.test(l))
  assert.ok(changed.length <= 2, '只改一行却产生了 ' + changed.length + ' 行改动：\n' + r.diff.slice(0, 400))
  assert.ok(changed.some((l) => l.includes('const c = 33')), 'diff 里应有那一行的新内容：\n' + r.diff.slice(0, 400))
})

test('没改动时 diff 为空（别自己造噪声）', () => {
  const crlf = ['const a = 1', 'const b = 2', ''].join('\r\n')
  const { repo, work } = mk(crlf)
  const r = diffOf(work, repo)
  assert.equal(String(r.diff).trim(), '', '一个字节都没改，diff 必须是空的：\n' + String(r.diff).slice(0, 300))
})
