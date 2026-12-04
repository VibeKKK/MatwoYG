// 整仓 junction 沙箱：解开「测试 require('..') 拿整个包」的障碍。
// 做法：在临时目录里镜像 undici 的目录形状，除目标文件所在那一层外全部用 junction 指回真仓，
// 目标文件用候选覆盖。这样 createServer 集成测试也能跑（服务器就是本机 localhost）。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import cp from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..')
const UD = path.join(REPO, '_external', 'undici')

function clone (srcDir, dstDir, relTarget) {
  fs.mkdirSync(dstDir, { recursive: true })
  for (const name of fs.readdirSync(srcDir)) {
    const src = path.join(srcDir, name)
    const dst = path.join(dstDir, name)
    const rel = path.relative(UD, src).split(path.sep).join('/')
    const isTarget = relTarget === rel
    const containsTarget = relTarget.startsWith(rel + '/')
    if (isTarget) {
      fs.copyFileSync(src, dst)
    } else if (containsTarget && fs.statSync(src).isDirectory()) {
      clone(src, dst, relTarget)
    } else if (!containsTarget) {
      try { fs.symlinkSync(src, dst, 'junction') } catch { fs.cpSync(src, dst, { recursive: true }) }
    }
  }
}

export function makeSandbox (candFile, targetRel) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'udsbx-'))
  // 目标文件用候选替换：先整体 clone（只展开目标所在路径）
  clone(path.join(UD, 'lib'), path.join(tmp, 'lib'), 'lib/' + targetRel.replace(/^lib\//, ''))
  const dstTarget = path.join(tmp, 'lib', targetRel.replace(/^lib\//, ''))
  fs.copyFileSync(candFile, dstTarget)
  for (const name of fs.readdirSync(UD)) {
    if (name === 'lib' || name === 'node_modules' || name === 'package.json') continue
    const src = path.join(UD, name)
    const dst = path.join(tmp, name)
    try { fs.symlinkSync(src, dst, 'junction') } catch { fs.cpSync(src, dst, { recursive: true }) }
  }
  try { fs.symlinkSync(path.join(UD, 'node_modules'), path.join(tmp, 'node_modules'), 'junction') } catch {}
  try { fs.rmSync(path.join(tmp, 'package.json'), { force: true }) } catch {}
  fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'undici', private: true }))
  return tmp
}


export function makeSandboxCopy (candFile, targetRel) {
  // 整棵复制（除 node_modules）：junction 会让 require('..') 走回真仓，候选永远用不上
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'udcpy-'))
  fs.cpSync(UD, tmp, { recursive: true, filter: (src) => path.basename(src) !== 'node_modules' })
  try { fs.symlinkSync(path.join(UD, 'node_modules'), path.join(tmp, 'node_modules'), 'junction') } catch {}
  fs.copyFileSync(candFile, path.join(tmp, targetRel))
  return tmp
}

export function runTest (tmp, testRel) {
  const r = cp.spawnSync(process.execPath, ['--test', testRel], { cwd: tmp, encoding: 'utf8', timeout: 600000 })
  const out = (r.stdout || '') + (r.stderr || '')
  const num = (re) => { const m = out.match(re); return m ? Number(m[1]) : 0 }
  const passed = num(/pass ([0-9]+)/)
  const failed = num(/fail ([0-9]+)/)
  const failNames = out.split(String.fromCharCode(10)).filter((s) => s.indexOf('\u2716') >= 0).slice(0, 8).map((s) => s.trim().slice(0, 100))
  return { tests: passed + failed, passed, failed, failNames, raw: out.slice(-1200) }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d }
  const targetRel = arg('--target', '')
  const testRel = arg('--test', '')
  const cand = arg('--cand', '')
  if (!targetRel || !testRel || !cand) {
    console.log('用法：node exp/sandbox-full.mjs --target lib/xxx/y.js --test test/y.js --cand <候选文件>')
    process.exit(3)
  }
  const tmp = process.argv.includes('--copy') ? makeSandboxCopy(cand, targetRel) : makeSandbox(cand, targetRel)
  const r = runTest(tmp, testRel)
  console.log(JSON.stringify({ target: targetRel, test: testRel, passed: r.passed, failed: r.failed, tests: r.tests, failNames: r.failNames }))
  if (process.argv.includes('--keep')) console.log('sandbox=' + tmp)
  else { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {} }
  process.exit(r.tests > 0 && r.failed === 0 ? 0 : 4)
}
