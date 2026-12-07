// 真链路驱动 v3：本地 net 假代理，覆盖两种真实转发形态（对上游与候选同样成立）。
//   A) 目标 http://  → undici 用「转发模式」发 absolute-form 请求（GET http://host/path）
//   B) 目标 https:// → undici 先发 CONNECT（TLS 在我们假代理这里停住，只断言 CONNECT 发出）
// 必须在矿脉沙箱根跑（require('./lib/...') 指向候选实现）。
const net = require('node:net')
const tls = require('node:tls')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

// 本驱动用的是内嵌自签证书的桩源站，必须放行校验 —— 否则连自己的桩都连不上，
// 隧道断言全变成「self-signed certificate」而不是「代码错了」。
process.env.PA_INSECURE = process.env.PA_INSECURE || '1'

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
// 内嵌自签证书（CN=secure.test，10 年）——不再依赖 openssl 二进制。
// 教训：曾用 execFileSync(openssl) 现生成，单跑绿、全量跑红（并行/受限 PATH 下找不到 /ucrt64/bin）。
const TLS_KEY = "-----BEGIN PRIVATE KEY-----\r\nMIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQCYwN7y8rdSKcZ8\r\ntSixvTmO2rlLjyONHYfWufUqxEuS4IZzzQddD5OUW2rtEKOVr/lc8t0HQ+BrDYta\r\n3GVIs2/QAWgVAgfrs69SHmrfmvojLdqS+Pus3bgmEwu/Zx09jAzAMoYqYcPVR9OE\r\nizdv1hPGrGg2hKbdN5b2+QP2k5ZGUT5v3Etjdpk5qEpcBXXcJWbrVo88pbgRL6zX\r\nT6iLPZmf0q9wMYJYbpUrc9aN8JooCM283IqjJ59Qt1CCbeA4KVknxFh4f7WCX84Q\r\n+aEbhW72mNrrhMvuyiT2tLcnFcnpXXoC5ps5nJUY2WZxm/3djSvZFuwvJ9vmh/PP\r\nCyX4jSTrAgMBAAECggEAMm5y7RjvJ0Q9kMyqq8vCZgSWanjOjvdx8pWgeMcoAEz6\r\ndt75EGNlIPTxn2T/7RqVJHfWO2DQheeJ26yqD8+WGcFtIIp0HQBM4LrEJCDhdp3b\r\n7OwhA1iMRJ3DIiUkBT7osse7feCbLB4zmi3wVo8CJnSjT2SKRrzkrZNXGKBvW7VS\r\nThX5Ax3XvN9O1VBzR7G89/4punwjGkZ9esn70DhviNrfWblfsSI6CLheJIyt/Xuo\r\no0HjuJZiexp1WO1poUNqbysSJdWuSR3lYR2KztyWTbB/I3yI1CP/f9L/P1ADYi3Q\r\nHjbC9jB7Yk6rDtUQIDvm7tOuhUcndEerLTDJ/c+biQKBgQDN6UGxbILLgwvGzA/E\r\nZRfkwSHHv1YcpgKy1t9xF22GYSb70s7MbmHFsaRSw0nddIxn8S+E8fEtJwiD88F+\r\nnmWQ/TnDGh1b+ZRX2h4/uMKj9sk2me/zCyVntKKrEQVxsBQGpsqDhK2ew4zeErqh\r\nLLUwVr+fmNQT0N7BKrHDJxqnBwKBgQC96U/A79Talub2M/pG32Iq3N+VU+bqDu38\r\n9NBylZC7VStoyOfJj333OwcHvQkHDILMDpbNgp5fsB0ushye84TFPKM/o11Fxysy\r\ndGTaPZrlGLH+c68WANJ/DLpTtgAIT5xc5CyklgYrRSwA24lV6GSEG6W9DAIQYd3g\r\n4yzfmUmV/QKBgQCsH4LhjCJdemLav/OiKRtrBiJ1tbSG6CKzWjiXcY0FWqrasGJb\r\nsx2Zwx/oawSQ0P8ZWBxv1krTgqB0pMsnS8L9CyBAvdCy9JMTSOomPAzAQOf783wH\r\nv1Z6NR4RP348hYKH+N6qR7tWToKvlBpb5mJjUPCHuZn2IpBCCq1jw4lc+wKBgA+Q\r\nXmvme+BKO7VzvxAt4IK4xU4cqTEHdjOj8K1jWpAvw7X7uRtIuj8XxFS7BlFgkhud\r\nGnjPOqGG8m1QRY41UO1FMe/WOJ+uWfjxlw5XvCkIZBYBbxjzikzFQ0P3B3um4p6u\r\nSIZYkTrcmWWcmF3FBO/awDOFF2o2SxPSKmxMyL4VAoGBAJJVDPWHgHHBqD+rAb4J\r\nXcZYNrenXsOFq8DjPQlqp4LK69ukcBVFw2/pLCBqMQf4MQWtDSw9UWdQVxpfjw/T\r\nwH6YhuKSJ+UfOc3rORtAixCYgB0nouzCa6clkfKAQVF0dPdynHgv74jQUemLwUvW\r\nJH/o2WYXDCAGcXU6aU9zPZ+S\r\n-----END PRIVATE KEY-----\r\n"
const TLS_CERT = "-----BEGIN CERTIFICATE-----\r\nMIIDDTCCAfWgAwIBAgIUWKIos7EhIVE6+U1vw5aK6pWsTVcwDQYJKoZIhvcNAQEL\r\nBQAwFjEUMBIGA1UEAwwLc2VjdXJlLnRlc3QwHhcNMjYxMjA1MTA0MDM2WhcNMzYx\r\nMjAyMTA0MDM2WjAWMRQwEgYDVQQDDAtzZWN1cmUudGVzdDCCASIwDQYJKoZIhvcN\r\nAQEBBQADggEPADCCAQoCggEBAJjA3vLyt1Ipxny1KLG9OY7auUuPI40dh9a59SrE\r\nS5LghnPNB10Pk5Rbau0Qo5Wv+Vzy3QdD4GsNi1rcZUizb9ABaBUCB+uzr1Ieat+a\r\n+iMt2pL4+6zduCYTC79nHT2MDMAyhiphw9VH04SLN2/WE8asaDaEpt03lvb5A/aT\r\nlkZRPm/cS2N2mTmoSlwFddwlZutWjzyluBEvrNdPqIs9mZ/Sr3AxglhulStz1o3w\r\nmigIzbzciqMnn1C3UIJt4DgpWSfEWHh/tYJfzhD5oRuFbvaY2uuEy+7KJPa0tycV\r\nyeldegLmmzmclRjZZnGb/d2NK9kW7C8n2+aH888LJfiNJOsCAwEAAaNTMFEwHQYD\r\nVR0OBBYEFF9SOD4NxqkoDBfibvbXYbDowMZxMB8GA1UdIwQYMBaAFF9SOD4Nxqko\r\nDBfibvbXYbDowMZxMA8GA1UdEwEB/wQFMAMBAf8wDQYJKoZIhvcNAQELBQADggEB\r\nADaqeEgPTHO3qlcF82qIUBfU9MLAUpB5yLQcs+6FFP7YAAIiNtsv1bvwpX0m+vge\r\nbIvt/O6VBS6ocFKia2PD1RVsQefTmjVQCghT8V2xs+2NsViseXpCBb8PMXLf2D4a\r\nJRPAQVaagnZea7aPOOOWkdriYdm6xjaxTRCH+Ume58BHguaL5SyI11Po1BEmIMoT\r\nJZAH8PdtiS+c4J9fITJH7kJAwq+MocUgppdTwbWb/DiWbm3SnY0j6S7bq5nEa071\r\n7Oq7wDhd9UbQG/mxjvUpRN0gGSk2j7GDk7CPZ/zpQPt/jUS9i4xEMW2hbqssA4iO\r\nV2WiqEZIx2HkFKywoAMvx3M=\r\n-----END CERTIFICATE-----\r\n"

function startTlsBackend () {
  const seen = { lines: [], raw: "" }
  return new Promise((resolve) => {
    const srv = tls.createServer({ key: TLS_KEY, cert: TLS_CERT }, (socket) => {
      let buf = ""
      socket.on("error", () => {})
      socket.on("data", (chunk) => {
        buf += chunk.toString("latin1")
        seen.raw += chunk.toString("latin1")
        const i = buf.indexOf("\r\n\r\n")
        if (i < 0 || seen.lines.length) return
        const head = buf.slice(0, i)
        seen.lines.push(head.split("\r\n")[0])
        seen.headers = head
        const body = "tls-ok"
        socket.write("HTTP/1.1 200 OK\r\ncontent-type: text/plain\r\ncontent-length: " + body.length + "\r\n\r\n" + body)
      })
    })
    srv.listen(0, "127.0.0.1", () => resolve({ srv, port: srv.address().port, seen }))
  })
}
function startFakeProxy (tlsPort) {
  return new Promise((resolve) => {
    const seen = { forward: [], heads: [], connect: [], hits: 0, tunnelRaw: '' }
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
          ;(seen.heads = seen.heads || []).push(head.toString('latin1'))
          const body = 'hi'
          socket.write('HTTP/1.1 200 OK\r\ncontent-type: text/plain\r\ncontent-length: ' + body.length + '\r\n\r\n' + body)
        }
      })
      socket.on('error', () => {})
    })
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port, seen }))
  })
}

function request (agent, url, ms = 6000, headers = []) {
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
      agent.dispatch({ origin: url.origin, path: url.pathname, method: 'GET', headers }, handler)
    } catch (e) { clearTimeout(guard); reject(e) }
  })
}

async function main () {
  // 只在本实现成立的断言（上游走 this[kClient].connect 另一条路径，不能用我的尺子判死它）
  const OURS_ONLY = process.env.PA_OURS_ONLY === '1'
  const extra = []
  const okOurs = (name, cond, note) => {
    if (OURS_ONLY) ok(name, cond, note)
    else { extra.push((cond ? 'ok ' : 'NO ') + name); console.log('  ·（仅本实现）' + (cond ? 'ok ' : 'NO ') + (note === undefined ? '' : JSON.stringify(note))) }
  }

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

  // A2) 数组形态的 headers 必须逐对发出、且不许错位。
  // 变异审计发现：以前只传空数组 headers: []，循环体一次都没进，buildHeaders 的 i+=2 改 i+=1 也照样全绿。
  const lastHead = () => String((seen.heads || []).slice(-1)[0] || '')
  let evArr = null
  try { evArr = await request(a, new URL('http://example.test/h'), 6000, ['x-a', '1', 'x-b', '2']) } catch (e) { evArr = null }
  ok('数组形态 headers 请求成功', !!evArr && evArr.status === 200)
  // 用切行比较而不是正则：正则在产物里容易被转义吞掉（这一行曾因此 SyntaxError）。
  const CRLF = String.fromCharCode(13, 10)
  const headerLines = () => lastHead().split(CRLF)
  const hasHeader = (name, value) => headerLines().some((l) => l.toLowerCase() === (name + ': ' + value).toLowerCase())
  ok('数组形态 headers 逐对发出（x-a: 1）', hasHeader('x-a', '1'), headerLines().slice(0, 8))
  ok('数组形态 headers 不错位（x-b: 2）', hasHeader('x-b', '2'), headerLines().slice(0, 8))

  // A3) 既不是数组也不是对象的 headers 必须被忽略（否则 {...'zz'} 会摊成 0:z 1:z）
  let evStr = null
  try { evStr = await request(a, new URL('http://example.test/s'), 6000, 'zz') } catch (e) { evStr = null }
  ok('字符串 headers 请求成功（不抛）', !!evStr && evStr.status === 200)
  // 上游 undici 会把字符串 headers 摊成 0:z 1:z（实测），所以这条只算本实现的改进，不用它判红别人。
  okOurs('字符串 headers 被忽略（没有 0: z）', !hasHeader('0', 'z'), headerLines().slice(0, 8))

  await a.close()
  let afterClose = null
  try { await request(a, new URL('http://example.test/z'), 3000) } catch (e) { afterClose = e }
  ok('close 之后 dispatch 报错', !!afterClose, afterClose && afterClose.message)

  // B) https 目标 → CONNECT 隧道，并从真 TLS 源站拿到响应（这才叫「能干活」）
  // 注意：最后四条只有「按 CONNECT→TLS 自己实现」的候选才成立；上游 undici 的代理 agent
  // 走的是 this[kClient].connect 路径（与本沙箱的 client 包装不同构），在本驱动下不适用。
  // 所以它们只在 PA_OURS_ONLY=1 时计入分数，否则只打印、不参与判定（不许用我的尺子量死别人）。
  const b = new Agent({ uri, token: 'sekret' })
  let tlsEv = null
  let tlsErr = null
  try { tlsEv = await request(b, new URL('https://secure.test/p'), 8000) } catch (e) { tlsErr = e }
  okOurs('https 目标先发 CONNECT（host:port 是目标站，不是代理）',
    seen.connect.includes('CONNECT secure.test:443 HTTP/1.1'), seen.connect)
  okOurs('隧道打通后从 TLS 源站拿到 200', !!tlsEv && tlsEv.status === 200, tlsEv ? tlsEv.status : String(tlsErr && tlsErr.message))
  okOurs('隧道响应正常结束（必须收到 onResponseEnd）', !!tlsEv && tlsEv.ended === true, tlsEv && { status: tlsEv.status, ended: tlsEv.ended })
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
