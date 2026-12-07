'use strict'

// 判官（source: self）：上游 _external/undici/test/retry-handler.js 1916 行依赖真服务器 / tspl /
// fake-timers，在本沙箱不可绑定，因此这里的 16 条断言钉的是「重试策略的可观测行为」。
// 纪律：空壳必须 0 分（拿分就说明断言太弱）；驱动跑不起来按全红记，绝不按满分兜底。
const path = require('node:path')
const { spawnSync } = require('node:child_process')
// 判官自己 spawn `node --test` 时必须先清掉这个变量：我们的回归闸本身就是 node --test，
// 它会把 NODE_TEST_CONTEXT 传给子进程，子进程再跑 --test 就「跳过一切并退 0」，
// 判官于是恒报「没读到汇总行」——同一坑第五次，这次一次性在全部判官里堵掉。
delete process.env.NODE_TEST_CONTEXT
if (typeof process.env.NODE_OPTIONS === 'string') {
  process.env.NODE_OPTIONS = process.env.NODE_OPTIONS.replace(/--testS*/g, '').trim()
}


const HERE = __dirname
const DRIVE = path.join(HERE, 'drive.cjs')
const CASE_COUNT = 16

function score (out) {
  const lines = String(out || '').split(/\r?\n/).filter((s) => s.trim())
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim()
    if (!line.startsWith('{')) continue
    try {
      const j = JSON.parse(line)
      // 驱动吐的是 tests，判官内部统一叫 total —— 两种都认（曾经只认 total，
      // 结果驱动明明满分被判「没吐 JSON」，全红兜底把成功判成失败，2026-12-06 实测踩到）
      if (typeof j.total === 'number') return j
      if (typeof j.tests === 'number') return { ...j, total: j.tests }
    } catch { /* 不是 JSON 行，继续往前找 */ }
  }
  return null
}

function run (cand, { driveOnly = false } = {}) {
  const candAbs = path.resolve(cand || '')
  const r = spawnSync(process.execPath, [DRIVE, candAbs], {
    cwd: HERE, encoding: 'utf8', timeout: 120_000,
  })
  const out = (r.stdout || '') + (r.stderr || '')
  const j = score(out)
  if (!j) {
    return {
      tests: CASE_COUNT, passed: 0, failed: CASE_COUNT,
      failNames: ['驱动没吐出 JSON（跑不起来按全红记）：' + out.slice(-300)],
      raw: out.slice(-800),
      driveOnly,
    }
  }
  const res = {
    tests: j.tests, passed: j.passed, failed: j.failed,
    failNames: j.failNames || [],
    driveOnly,
  }
  if (j.tests !== CASE_COUNT) {
    res.failNames = ['驱动声明 ' + j.tests + ' 条，判官期望 ' + CASE_COUNT + ' 条'].concat(res.failNames)
    res.failed = Math.max(res.failed, 1)
  }
  return res
}

if (require.main === module) {
  const args = process.argv.slice(2)
  const cand = args.find((a) => !a.startsWith('--'))
  const out = run(cand, { driveOnly: args.includes('--drive-only') || !args.includes('--no-drive') })
  process.stdout.write(JSON.stringify({
    tests: out.tests, passed: out.passed, failed: out.failed, failNames: out.failNames,
  }) + '\n')
  process.exit(out.failed === 0 ? 0 : 1)
}

module.exports = { run, score, CASE_COUNT }
