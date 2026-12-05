// 真链路驱动 v3：本地 net 假代理，覆盖两种真实转发形态（对上游与候选同样成立）。
//   A) 目标 http://  → undici 用「转发模式」发 absolute-form 请求（GET http://host/path）
//   B) 目标 https:// → undici 先发 CONNECT（TLS 在我们假代理这里停住，只断言 CONNECT 发出）
// 必须在矿脉沙箱根跑（require('./lib/...') 指向候选实现）。
const net = require('node:net')
const tls = require('node:tls')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const PA = require('./lib/dispatcher/proxy-agent.js')
const Agent = PA.ProxyAgent || PA

let pass = 0
let fail = 0
function ok (name, cond, extra) {
  if (cond) { pass++; console.log('  ok   ' + name) } else { fail++; console.log('  FAIL ' + name + (extra === undefined ? '' : '  ' + JSON.stringify(extra))) }
}
const dbg = (m) => { if (process.env.PA_DEBUG) console.error('[dbg] ' + m) }

// 真正的 TLS 源站（自签）：隧道只有接到它上面才算「能干活」。
// 证书用 openssl 现生成 —— 只用 Node 没法造证书，而这是本机已有的工具（Git Bash 自带）。
function startTlsBackend () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-tls-'))
  const key = path.join(dir, 'k.pem')
  const cert = path.join(dir, 'c.pem')
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=secure.test', '-keyout', key, '-out', cert], { stdio: 'ignore' })
  const seen = { lines: [], raw: '' }
  return new Promise((resolve) => {
    const srv = tls.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (socket) => {
      let buf = ''
      socket.on('error', () => {})
      socket.on('data', (chunk) => {
        buf += chunk.toString('latin1')
        seen.raw += chunk.toString('latin1')
        const i = buf.indexOf('\r\n\r\n')
        if (i < 0 || seen.lines.length) return
        const head = buf.slice(0, i)
        seen.lines.push(head.split('\r\n')[0])
        seen.headers = head
        const body = 'tls-ok'
        socket.write('HTTP/1.1 200 OK\r\ncontent-type: text/plain\r\ncontent-length: ' + body.length + '\r\n\r\n' + body)
      })
    })
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port, seen, dir }))
  })
}

function startFakeProxy (tlsPort) {
  return new Promise((resolve) => {
    const seen = { forward: [], connect: [], hits: 0, tunnelRaw: '' }
    const srv = net.createServer((socket) => {
      dbg('client connected')
      let buf = ''
      socket.on('data', function onData (chunk) {
        buf += chunk.toString('latin1')
        dbg('recv ' + JSON.stringify(chunk.toString('latin1').slice(0, 50)))
        for (;;) {
          const i = buf.indexOf('\r\n\r\n')
          if (i < 0) return
          const head = buf.slice(0, i)
          buf = buf.slice(i + 4)
          const first = head.slice(0, head.indexOf('\r\n'))
          seen.hits++
          if (first.startsWith('CONNECT')) {
            seen.connect.push(first.trim())
            // 真隧道：把这条连接接到 TLS 源站上，两边原样转发（只看不挡）
            const up = net.connect(tlsPort, '127.0.0.1', () => {
              socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
              if (buf.length) { seen.tunnelRaw += buf; up.write(Buffer.from(buf, 'latin1')); buf = '' }
              socket.removeListener('data', onData)
              socket.on('data', (c) => { seen.tunnelRaw += c.toString('latin1'); up.write(c) })
              up.on('data', (c) => socket.write(c))
              up.on('error', () => socket.destroy())
              socket.on('error', () => up.destroy())
            })
            up.on('error', () => {})
            return
          }
          seen.forward.push(first.trim())
          const body = 'hi'
          socket.write('HTTP/1.1 200 OK\r\ncontent-type: text/plain\r\ncontent-length: ' + body.length + '\r\n\r\n' + body)
        }
      })
      socket.on('error', () => {})
    })
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port, seen }))
  })
}

function request (agent, url, ms = 6000) {
  return new Promise((resolve, reject) => {
    const events = { status: null, chunks: [], ended: false }
    const guard = setTimeout(() => reject(new Error('timeout: status=' + events.status + ' chunks=' + events.chunks.length)), ms)
    const done = (fn) => (arg) => { clearTimeout(guard); fn(arg) }
    const handler = {
      onRequestStart () { dbg('onRequestStart'); return true },
      onConnect () { dbg('onConnect') },
      onResponseStart (_c, statusCode) { dbg('onResponseStart ' + statusCode); events.status = statusCode; return true },
      onResponseData (_c, chunk) { dbg('onResponseData ' + chunk.length); events.chunks.push(Buffer.from(chunk)); return true },
      onResponseEnd () { dbg('onResponseEnd'); events.ended = true; done(resolve)(events); return undefined },
      onResponseError (_c, err) { dbg('onResponseError ' + (err && err.message)); done(reject)(err) },
    }
    try {
      agent.dispatch({ origin: url.origin, path: url.pathname, method: 'GET', headers: [] }, handler)
    } catch (e) { clearTimeout(guard); reject(e) }
  })
}

async function main () {
  const backend = await startTlsBackend()
  const { srv, port, seen } = await startFakeProxy(backend.port)
  const uri = 'http://127.0.0.1:' + port

  // A) http 目标 → 转发模式（absolute-form）
  const a = new Agent({ uri })
  ok('构造成功（给了 uri）', !!a)
  let ev = null
  let err = null
  try { ev = await request(a, new URL('http://example.test/x')) } catch (e) { err = e }
  ok('转发模式拿到 200', ev && ev.status === 200, ev ? ev.status : String(err && err.message))
  ok('响应体是 hi', !!ev && Buffer.concat(ev.chunks).toString() === 'hi', ev && Buffer.concat(ev.chunks).toString())
  ok('响应正常结束', !!ev && ev.ended === true)
  ok('代理收到 absolute-form 请求', seen.forward.some((r) => r === 'GET http://example.test/x HTTP/1.1'), seen.forward)

  // 复用：第二次请求不该新建到代理的连接（seen.hits 只 +1）
  const before = seen.hits
  let ev2 = null
  try { ev2 = await request(a, new URL('http://example.test/y')) } catch (e) { ev2 = null }
  ok('同 agent 第二次请求也成', !!ev2 && ev2.status === 200)
  ok('复用代理连接（只多一次请求，不重建连接）', seen.hits === before + 1, { before, after: seen.hits })

  await a.close()
  let afterClose = null
  try { await request(a, new URL('http://example.test/z'), 3000) } catch (e) { afterClose = e }
  ok('close 之后 dispatch 报错', !!afterClose, afterClose && afterClose.message)

  // B) https 目标 → CONNECT 隧道，并从真 TLS 源站拿到响应（这才叫「能干活」）
  // 注意：最后四条只有「按 CONNECT→TLS 自己实现」的候选才成立；上游 undici 的代理 agent
  // 走的是 this[kClient].connect 路径（与本沙箱的 client 包装不同构），在本驱动下不适用。
  // 所以它们只在 PA_OURS_ONLY=1 时计入分数，否则只打印、不参与判定（不许用我的尺子量死别人）。
  const OURS_ONLY = process.env.PA_OURS_ONLY === '1'
  const extra = []
  const okOurs = (name, cond, note) => {
    if (OURS_ONLY) ok(name, cond, note)
    else { extra.push((cond ? 'ok ' : 'NO ') + name); console.log('  ·（仅本实现）' + (cond ? 'ok ' : 'NO ') + (note === undefined ? '' : JSON.stringify(note))) }
  }
  const b = new Agent({ uri, token: 'sekret' })
  let tlsEv = null
  let tlsErr = null
  try { tlsEv = await request(b, new URL('https://secure.test/p'), 8000) } catch (e) { tlsErr = e }
  okOurs('https 目标先发 CONNECT（host:port 是目标站，不是代理）',
    seen.connect.includes('CONNECT secure.test:443 HTTP/1.1'), seen.connect)
  okOurs('隧道打通后从 TLS 源站拿到 200', !!tlsEv && tlsEv.status === 200, tlsEv ? tlsEv.status : String(tlsErr && tlsErr.message))
  okOurs('隧道里拿到源站正文 tls-ok', !!tlsEv && Buffer.concat(tlsEv.chunks).toString() === 'tls-ok',
    tlsEv && Buffer.concat(tlsEv.chunks).toString())
  okOurs('隧道内的请求行是 origin-form（不带 http://）',
    backend.seen.lines.some((l) => l === 'GET /p HTTP/1.1'), backend.seen.lines)
  okOurs('代理凭据没有泄漏进隧道（proxy-authorization 只出现在 CONNECT）',
    !/proxy-authorization/i.test(String(backend.seen.raw || '')), String(backend.seen.raw || '').slice(0, 200))
  try { await b.close() } catch (e) {}

  srv.close()
  console.log('  ' + pass + ' 通过 / ' + fail + ' 失败')
  process.exit(fail ? 1 : 0)
}

main().catch((e) => {
  console.log('  FAIL 驱动自身异常  ' + (e && e.message))
  console.log('  0 通过 / 1 失败')
  process.exit(1)
})
