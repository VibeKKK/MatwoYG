// 建沙箱跑 drive-real.cjs：真 net 假代理 + 真 Client，对上游实现同样成立。
const cp = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..')
const UND = path.join(ROOT, '_external', 'undici')
const cand = path.resolve(process.argv[2] || path.join(ROOT, 'exp', 'proxyagent', 'proxy-agent.cjs'))
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-real-'))

fs.writeFileSync(path.join(sandbox, 'package.json'), '{ "name": "pa-real", "private": true }\n')
fs.cpSync(path.join(UND, 'lib'), path.join(sandbox, 'lib'), {
  recursive: true,
  filter: (src) => path.basename(src) !== 'node_modules',
})
const target = 'lib/dispatcher/proxy-agent.js'
fs.mkdirSync(path.dirname(path.join(sandbox, target)), { recursive: true })
fs.copyFileSync(cand, path.join(sandbox, target))
fs.copyFileSync(path.join(ROOT, 'dispatch', 'mines', 'proxy-agent', 'drive-real.cjs'), path.join(sandbox, 'drive-real.cjs'))
try {
  fs.symlinkSync(path.join(UND, 'node_modules'), path.join(sandbox, 'node_modules'), 'junction')
} catch (e) {
  if (e.code !== 'EEXIST') throw e
}

const r = cp.spawnSync(process.execPath, [path.join(sandbox, 'drive-real.cjs')], { cwd: sandbox, encoding: 'utf8', timeout: 180000 })
process.stdout.write(r.stdout || '')
if (r.stderr) process.stderr.write('[stderr] ' + (r.stderr || '').slice(0, 1200) + '\n')
console.log('exit=' + r.status + '  sandbox=' + sandbox)
process.exit(r.status === 0 ? 0 : 1)
