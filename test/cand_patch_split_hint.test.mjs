// 候选判官：多文件任务在派活前就提醒拆，--dry-run 也看得到（对应 d313a9aa）。
//
// 为什么这条能当判官：这条铁律（一个任务一个文件）以前只在 docs 里，人在派活的那一刻看不到。
// 修复前 `atwo patch "改 lib/a.mjs 和 lib/b.mjs" --dry-run` 什么都不提示就往下走。
// 断言走 CLI 输出，**不赌退出码**：钉的是三句话在不在（建议拆 / 为什么 / 怎么真拆）。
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

const patch = (args) => spawnSync(process.execPath, [path.join(ROOT, 'atwo.mjs'), 'patch', ...args], {
  cwd: ROOT, encoding: 'utf8', timeout: 120000, env: cleanEnv(),
})

test('多文件 + --dry-run：必须提示建议拆、给理由、给出 --split 出路', () => {
  const r = patch(['改 lib/a.mjs 和 lib/b.mjs', '--dry-run'])
  const out = (r.stdout || '') + (r.stderr || '')
  assert.match(out, /建议/, '要在派活前提示：' + out.slice(0, 300))
  assert.match(out, /拆成 2/, '要说清会拆成几个')
  assert.match(out, /24 回合|超 24/, '要给理由（回合上限），不然人以为是风格建议')
  assert.match(out, /--split/, '要给出真拆的开关')
})

test('单文件任务不提示拆（否则提示会变成噪声）', () => {
  const r = patch(['只改 lib/a.mjs 里的注释', '--dry-run'])
  const out = (r.stdout || '') + (r.stderr || '')
  assert.ok(!/拆成 2/.test(out), '单文件任务不该出现拆分建议：' + out.slice(0, 300))
})

// 第三条本来想钉「--split 遇上没点名文件的任务要明说无效」，
// 实测发现 **`--split` 在 CLI 上根本不可达**：patch-cli 自己的过滤器认它，
// 但 `lib/cli-spec.mjs` 的 patch.switches 里没有它 → atwo.mjs 的未知参数护栏先把它拒了
// （「不认识的参数：--split（atwo patch 不认它）」）。
// 与 ee0b9aaa 那次同源：能力写了、入口没接。已记进 KNOWN-LIMITS，不在这里断言死代码。

