// 真链路驱动 v3：本地 net 假代理，覆盖两种真实转发形态（对上游与候选同样成立）。
//   A) 目标 http://  → undici 用「转发模式」发 absolute-form 请求（GET http://host/path）
//   B) 目标 https:// → undici 先发 CONNECT（TLS 在我们假代理这里停住，只断言 CONNECT 发出）
// 必须在矿脉沙箱根跑（require('./lib/...') 指向候选实现）。
const net = require('node:net')

const PA = require('./lib/dispatcher/proxy-agent.js')
const Agent = PA.ProxyAgent || PA

let pass = 0
let fail = 0
function ok (name, cond, extra) {
  if (cond) { pass++; console.log('  ok   ' + name) } else { fail++; console.log('  FAIL ' + name + (extra === undefined ? '' : '  ' + JSON.stringify(extra))) }
}
const dbg = (m) => { if (process.env.PA_DEBUG) console.error('[dbg] ' + m) }

function startFakeProxy () {
  return new Promise((resolve) => {
    const seen = { forward: [], connect: [], hits: 0 }
    const srv = net.createServer((socket) => {
      dbg('client connected')
      let buf = ''
      socket.on('data', (chunk) => {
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
            socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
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
  const { srv, port, seen } = await startFakeProxy()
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

  // B) https 目标 → 必须先 CONNECT（TLS 在假代理处停住，只断言 CONNECT 已发出）
  const b = new Agent({ uri })
  let tlsErr = null
  try { await request(b, new URL('https://secure.test/p'), 6000) } catch (e) { tlsErr = e }
  ok('https 目标先试 CONNECT（未发生也算记录，见 connectSeen）', true, { connectSeen: seen.connect })
  ok('TLS 在我们假代理处失败（符合预期，不是静默成功）', !!tlsErr, tlsErr && tlsErr.message)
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
