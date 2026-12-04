// 在临时沙箱里用「我们的实现」跑 proxy-agent 的驱动断言。
// 用法：node exp/proxyagent/run-drive.cjs <候选文件>
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..', '..')
const U = path.join(ROOT, '_external', 'undici')
const cand = path.resolve(process.argv[2] || path.join(ROOT, 'exp', 'proxyagent', 'proxy-agent.cjs'))
const drive = path.join(ROOT, 'dispatch', 'mines', 'proxy-agent', 'drive.cjs')

const box = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-drive-'))
fs.writeFileSync(path.join(box, 'package.json'), JSON.stringify({ name: 'pa-drive', private: true }), 'utf8')
fs.cpSync(path.join(U, 'lib'), path.join(box, 'lib'), { recursive: true, filter: (s) => !s.includes('node_modules') })
fs.copyFileSync(cand, path.join(box, 'lib', 'dispatcher', 'proxy-agent.js'))
fs.copyFileSync(drive, path.join(box, 'drive.cjs'))
try {
  fs.symlinkSync(path.join(U, 'node_modules'), path.join(box, 'node_modules'), 'junction')
} catch (e) {
  console.log('  （node_modules 链接失败，多半用不上：' + e.code + '）')
}

const r = spawnSync(process.execPath, ['drive.cjs'], { cwd: box, encoding: 'utf8', timeout: 120000 })
console.log(r.stdout || '')
if (r.stderr) console.log('[stderr] ' + String(r.stderr).slice(0, 800))
console.log('exit=' + r.status + '  sandbox=' + box)
