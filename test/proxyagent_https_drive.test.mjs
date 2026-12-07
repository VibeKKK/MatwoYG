// 真链路尺子的回归闸：本地 net 假代理 + 真 TLS 源站（openssl 现签自签证书）。
// 钉四件：
//   ① 我们的实现走 CONNECT→TLS 能真拿到源站正文（19/19，PA_OURS_ONLY=1）
//   ② 上游 undici 在**共同 8 条**上满分（不许用「只有本实现成立」的断言把别人判死）
//   ③ 代理凭据不许泄漏进隧道（这条是真踩出来的：dispatch 把 proxy-authorization 塞进了请求头）
//   ④ 空壳拿不到分
import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DRIVER = path.join(ROOT, 'exp', 'proxyagent', 'run-drive-real.cjs')

function run (cand, extraEnv = {}) {
  const r = spawnSync(process.execPath, [DRIVER, path.join(ROOT, cand)], {
    cwd: ROOT, encoding: 'utf8', timeout: 120000,
    env: { ...process.env, PA_INSECURE: '1', ...extraEnv },
  })
  const out = String(r.stdout || '') + String(r.stderr || '')
  const m = out.match(/(\d+)\s*通过\s*\/\s*(\d+)\s*失败/)
  return { code: r.status, pass: m ? Number(m[1]) : -1, fail: m ? Number(m[2]) : -1, out }
}

test('我们的实现：真隧道 19/19（含 5 条仅本实现成立的断言）', () => {
  const r = run('exp/proxyagent/proxy-agent.cjs', { PA_OURS_ONLY: '1' })
  assert.equal(r.fail, 0, r.out.slice(-500))
  assert.equal(r.pass, 19, r.out.slice(-500))
})

test('上游 undici：共同 12 条满分 —— 尺子不能在别人身上红', () => {
  const r = run('_external/undici/lib/dispatcher/proxy-agent.js')
  assert.equal(r.fail, 0, r.out.slice(-500))
  assert.equal(r.pass, 12, r.out.slice(-500))
})

test('代理凭据不出现在隧道内请求里', () => {
  const r = run('exp/proxyagent/proxy-agent.cjs', { PA_OURS_ONLY: '1' })
  assert.match(r.out, /ok\s+代理凭据没有泄漏进隧道/, r.out.slice(-500))
})

test('空壳拿不到分', () => {
  const r = run('dispatch/mines/proxy-agent/stub.cjs')
  assert.notEqual(r.fail, 0, '空壳居然没红：' + r.out.slice(-300))
})
