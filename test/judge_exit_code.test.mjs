// 判官退出码约定：0 = 全过，1 = 候选失败（量到了），4 = 量不了，5 = 判官自身错。
//
// 为什么要有这条守卫：2026-12-07 查变异审计时发现，判官把「候选失败」也退 4，
// 而 mutate 把 4 当「量不了」——于是所有失败被算成 unknown、杀死率虚高。
// 现在用一条机械检查盯住：谁把分数退出码写回 4，这条就红。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')
const MINES = path.join(ROOT, 'dispatch', 'mines')

function judges() {
  const out = []
  for (const id of fs.readdirSync(MINES)) {
    for (const name of ['judge.cjs', 'judge.mjs']) {
      const p = path.join(MINES, id, name)
      if (fs.existsSync(p)) out.push({ id, file: p, src: fs.readFileSync(p, 'utf8') })
    }
  }
  return out
}

test('判官不许把「候选失败」的退出码写成 4', () => {
  const bad = []
  for (const j of judges()) {
    // 只看「带 passed/failed 的三元表达式」那一行，4 用作 unknown 的另说
    for (const line of j.src.split(/\r?\n/)) {
      if (!/process\.exit\(/.test(line)) continue
      if (!/(failed|passed)/.test(line)) continue
      if (/\? 0 : 4\b|\? 4 : 0\b/.test(line)) bad.push(`${j.id}: ${line.trim()}`)
    }
  }
  assert.deepEqual(bad, [], '这些判官仍把失败退成 4（mutate 会当成「量不了」）：\n' + bad.join('\n'))
})

test('至少有一半判官带分数退出码（否则约定形同不存在）', () => {
  const all = judges()
  const scored = all.filter((j) => /process\.exit\([^)]*(failed|passed)/.test(j.src))
  assert.ok(scored.length >= Math.ceil(all.length / 2), `只有 ${scored.length}/${all.length} 个判官带分数退出码`)
})

test('量不了仍退 4（约定里 4 留给 unknown）', () => {
  const some = judges().filter((j) => /exit\(4/.test(j.src))
  assert.ok(some.length > 0, '没有任何判官使用 4，检查约定是否被整体改写')
  for (const j of some) {
    // 4 必须和「没吐出/没数出/没有 JSON」这类措辞同时出现，不能是裸的候选失败
    assert.match(j.src, /没吐|没数出|没给出|no candidate|not json|不是 JSON/i,
      `${j.id} 用了 exit(4) 但没有「量不了」的措辞，可能又在拿 4 表示候选失败`)
  }
})
