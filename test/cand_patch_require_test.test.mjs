// 候选判官：`--require-test` 裸写必须当用法错拒掉（对应 ee0b9aaa）。
//
// 为什么这条能当判官：`takeOpt` 对「不带值的开关」给的是 `''`、只有开关完全没出现才是 `null`，
// 所以按真值判会让裸写静默失效 —— 用户以为「这次必须验收」，实际一条测试都没跑就合了补丁。
// 断言走 CLI 副作用（真派一下），但**不赌退出码**：钉的是那句人话有没有说清「缺 --test」，
// 且必须发生在派活之前（--dry-run 下不该出现任何派活日志）。
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const cleanEnv = () => {
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  if (typeof env.NODE_OPTIONS === 'string') env.NODE_OPTIONS = env.NODE_OPTIONS.replace(/--test\S*/g, '').trim()
  return env
}

const run = (args) => spawnSync(process.execPath, [path.join(ROOT, 'atwo.mjs'), ...args], {
  cwd: ROOT, encoding: 'utf8', timeout: 120000, env: cleanEnv(),
})

test('裸写 --require-test 必须报「缺 --test」，且在派活之前就停', () => {
  const r = run(['patch', '把注释里的错字改一下', '--require-test', '--dry-run'])
  const out = (r.stdout || '') + (r.stderr || '')
  assert.match(out, /--require-test/, '提示里要点名那个开关：' + out.slice(-400))
  assert.match(out, /没给 --test|要求必须验收/, '要说清缺什么：' + out.slice(-400))
  // 只禁「真的派出去了」的痕迹；用法说明里本来就有「派另一条通道审 diff」这种话，禁词放宽会自欺。
  assert.ok(!/派活|派给|\[patch\] 派|用时 \d/.test(out), '这一步不该发生派活：' + out.slice(-400))
})

test('带了 --test 就不拦（只看它有没有在用法错上被拒）', () => {
  const r = run(['patch', '把注释里的错字改一下', '--require-test', '--test', 'node -e 0', '--dry-run'])
  const out = (r.stdout || '') + (r.stderr || '')
  assert.ok(!/没给 --test/.test(out), '给了 --test 就不该报缺命令：' + out.slice(-400))
})

test('alignEolToMain 这个自造整文件 diff 的函数已删除', async () => {
  const wb = await import('../lib/writeback.mjs')
  assert.equal(wb.alignEolToMain, undefined, '它自己造成整文件 diff，不该再被导出')
})
