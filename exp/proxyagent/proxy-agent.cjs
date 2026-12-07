'use strict'
// 从零复刻 undici lib/dispatcher/proxy-agent.js（参数契约 + connectTimeout 透传 + http 转发 + https CONNECT）
// 需放进沙箱 lib/dispatcher/proxy-agent.js，故用相对路径 require 邻文件
const net = require('node:net')
const tls = require('node:tls')
const { URL } = require('node:url')
const base = require('./dispatcher-base.js')
const DispatcherBase = base.DispatcherBase || base.Dispatcher || (typeof base === 'function' ? base : null)
const { InvalidArgumentError, ConnectTimeoutError } = require('../core/errors.js')

function normHeaders (h) {
  if (Array.isArray(h)) return h.slice()
  if (h && typeof h === 'object') return Object.entries(h).flat()
  // 字符串/数字这类非法输入一律当没有：Object.entries('zz') 会摊成 0:z 1:z，把垃圾发给上游
  return []
}

function buildHeaders (headers) {
  if (Array.isArray(headers)) {
    const pair = {}
    for (let i = 0; i < headers.length; i += 2) pair[headers[i]] = headers[i + 1]
    return pair
  }
  if (headers && typeof headers === 'object') return { ...headers }
  return {}
}

// ── https：CONNECT 隧道 ────────────────────────────────────────────────────────
// 语义要点（都是真踩出来的）：
//   1) proxy-authorization 只能出现在 CONNECT 里，**不能**跟着隧道内的请求发出去（会泄漏给目标站点）。
//   2) CONNECT 行写 host:port（目标），隧道内请求行只写 path（不能是 absolute-form）。
//   3) 隧道里跑的是 TLS —— 用 tls.connect({ socket }) 接管同一条 TCP。证书默认验证，
//      自签环境（回归闸本地假源站）用 PA_INSECURE=1 显式降级，而不是默认不验。
//   4) handler 回调必须是 undici 形状：onResponseStart(controller, status, headers, statusText) /
//      onResponseData / onResponseEnd / onResponseError(controller, err)。
function tunnelDispatch (proxy, o, handler) {
  const target = new URL(o.origin)
  const host = target.hostname
  const port = Number(target.port || 443)
  const proxyPort = Number(proxy.uri.port || (proxy.uri.protocol === 'https:' ? 443 : 80))
  const ctx = {}
  const fail = (err) => { try { handler.onResponseError(ctx, err) } catch { /* handler 自己炸了也不掩盖 */ } }

  return new Promise((resolve) => {
    const socket = net.connect({ host: proxy.uri.hostname, port: proxyPort })
    let head = ''
    let buffered = Buffer.alloc(0)
    let tlsSocket = null
    let finished = false
    const finish = () => { if (!finished) { finished = true; resolve() } }

    socket.on('error', (err) => { fail(err); finish() })
    socket.once('connect', () => {
      const lines = ['CONNECT ' + host + ':' + port + ' HTTP/1.1', 'host: ' + host + ':' + port]
      if (proxy.token) lines.push('proxy-authorization: Bearer ' + proxy.token)
      else if (proxy.auth) lines.push('proxy-authorization: Basic ' + Buffer.from(proxy.auth).toString('base64'))
      socket.write(lines.join('\r\n') + '\r\n\r\n')
    })

    socket.on('data', function onConnectReply (chunk) {
      head += chunk.toString('latin1')
      const end = head.indexOf('\r\n\r\n')
      if (end < 0) return
      socket.removeListener('data', onConnectReply)
      const status = Number((head.split(' ')[1] || 0))
      if (status !== 200) { fail(new Error('CONNECT failed: ' + head.split('\r\n')[0])); socket.destroy(); return finish() }
      // 隧道建立：同一条 TCP 上升级为 TLS
      tlsSocket = tls.connect({ socket, servername: host, rejectUnauthorized: process.env.PA_INSECURE !== '1' })
      tlsSocket.on('error', (err) => { fail(err); finish() })
      tlsSocket.once('secureConnect', () => {
        try { handler.onConnect(ctx) } catch { /* 忽略 handler 内部错误 */ }
        const hdrs = normHeaders(o.headers)
        const hasHost = hdrs.some((h, i) => i % 2 === 0 && String(h).toLowerCase() === 'host')
        if (!hasHost) hdrs.push('host', host + (port === 443 ? '' : ':' + port))
        const body = o.body == null ? null : Buffer.isBuffer(o.body) ? o.body : Buffer.from(String(o.body))
        if (body && !hdrs.some((h, i) => i % 2 === 0 && String(h).toLowerCase() === 'content-length')) hdrs.push('content-length', String(body.length))
        let req = (o.method || 'GET') + ' ' + (o.path || '/') + ' HTTP/1.1\r\n'
        for (let i = 0; i < hdrs.length; i += 2) req += hdrs[i] + ': ' + hdrs[i + 1] + '\r\n'
        tlsSocket.write(req + '\r\n')
        if (body) tlsSocket.write(body)
      })
      tlsSocket.on('data', (chunk) => {
        buffered = Buffer.concat([buffered, chunk])
        if (head2.status == null) {
          const idx = buffered.indexOf('\r\n\r\n')
          if (idx < 0) return
          const raw = buffered.slice(0, idx).toString('latin1').split('\r\n')
          const st = Number((raw[0].split(' ')[1] || 0))
          const hlist = []
          let len = -1
          for (const line of raw.slice(1)) {
            const c = line.indexOf(':')
            if (c < 0) continue
            const k = line.slice(0, c).trim(); const v = line.slice(c + 1).trim()
            hlist.push(k, v)
            if (k.toLowerCase() === 'content-length') len = Number(v)
          }
          head2.status = st; head2.len = len; head2.sent = 0
          try { handler.onResponseStart(ctx, st, hlist, raw[0].slice(9)) } catch { /* 忽略 */ }
          buffered = buffered.slice(idx + 4)
        }
        if (buffered.length) {
          head2.sent += buffered.length
          try { handler.onResponseData(ctx, buffered) } catch { /* 忽略 */ }
          buffered = Buffer.alloc(0)
        }
        if (head2.len >= 0 && head2.sent >= head2.len) {
          try { handler.onResponseEnd(ctx) } catch { /* 忽略 */ }
          tlsSocket.end(); finish()
        }
      })
      tlsSocket.on('close', () => {
        if (head2.len < 0) { try { handler.onResponseEnd(ctx) } catch { /* 忽略 */ } }
        finish()
      })
    })
    const head2 = { status: null, len: -1, sent: 0 }
  })
}

class ProxyAgent extends DispatcherBase {
  constructor (opts) {
    super(opts || {})

    if (typeof opts === 'string') opts = { uri: opts }
    else if (opts instanceof URL) opts = { uri: opts.href }
    else if (!opts || opts.uri == null) throw new InvalidArgumentError('Proxy opts.uri is mandatory')
    if (typeof opts === 'object' && opts.uri == null) throw new InvalidArgumentError('Proxy opts.uri is mandatory')
    if (opts.auth && opts.token) throw new InvalidArgumentError('Proxy agent does not support auth and token at the same time')

    const proxyUrl = typeof opts.uri === 'string' ? new URL(opts.uri) : new URL(String(opts.uri))

    this.opts = opts
    this.proxy = { uri: proxyUrl, auth: opts.auth, token: opts.token, headers: buildHeaders(opts.headers) }
    this.connectTimeout = opts.connectTimeout

    const factory = opts.clientFactory || opts.factory || ((origin, options) => { const C = require("./client.js"); const Ctor = C.Client || C; const c = new Ctor(origin, options); const proxyRef = { uri: new URL(origin), auth: opts.auth, token: opts.token }; return { dispatch (o, h) { const t = new URL(o.origin); if (t.protocol === "https:") return tunnelDispatch(proxyRef, o, h); const path = t.origin + (o.path || "/"); return c.dispatch({ ...o, path }, h) }, close: () => c.close(), destroy: (e) => c.destroy(e) } })
    if (typeof factory === 'function') {
      this.client = factory(proxyUrl.origin, {
        connect: this.#buildConnector(opts.connectTimeout),
        ...(opts.clientFactoryOptions || {})
      })
    }
  }

  #buildConnector (connectTimeout) {
    return (options, callback) => {
      const socket = net.connect({
        host: options.hostname,
        port: options.port
      })
      let done = false
      const finish = (err) => {
        if (done) return
        done = true
        clearTimeout(timer)
        callback(err, socket)
      }
      const timer = connectTimeout == null ? null : setTimeout(() => {
        socket.destroy()
        finish(new ConnectTimeoutError(
          `Connect Timeout Error (attempted address: ${options.hostname}:${options.port}, timeout: ${connectTimeout}ms)`
        ))
      }, connectTimeout)
      if (timer && timer.unref) timer.unref()
      socket.once('connect', () => finish(null))
      socket.once('error', (err) => finish(err))
    }
  }

  dispatch (opts, handler) {
    const headers = normHeaders(opts.headers)
    const at = (n) => { for (let i = 0; i < headers.length; i += 2) if (String(headers[i]).toLowerCase() === n) return i; return -1 }
    const ensure = (n, v) => { if (at(n) === -1) headers.push(n, v) }

    // throwIfProxyAuthIsSent: 代理凭据只能由 agent 给
    if (at("proxy-authorization") !== -1) {
      throw new InvalidArgumentError("Proxy agent does not support proxy-authorization header")
    }
    // host 缺了才补，补的是目标站点的 host（不是代理的）
    if (at("host") === -1) headers.push("host", new URL(opts.origin).host)

    if (this.proxy.token) ensure("proxy-authorization", "Bearer " + this.proxy.token)
    else if (this.proxy.auth) ensure("proxy-authorization", "Basic " + Buffer.from(this.proxy.auth).toString("base64"))
    // https 走隧道：凭据只许出现在 CONNECT 里。留在这里会被隧道原样转给目标站点（
    // 真链路驱动抓到过一次：源站收到的请求头里带着 "proxy-authorization: Bearer sekret"）。
    if (new URL(opts.origin).protocol === "https:") {
      for (let i = headers.length - 2; i >= 0; i -= 2) {
        if (String(headers[i]).toLowerCase() === "proxy-authorization") headers.splice(i, 2)
      }
    }
    for (const k of Object.keys(this.proxy.headers)) ensure(k, this.proxy.headers[k])
    return this.client.dispatch({ ...opts, headers }, handler)
  }
  close () { return this.client ? this.client.close() : Promise.resolve() }
  destroy (err) { return this.client ? this.client.destroy(err) : Promise.resolve(err) }
}

module.exports = ProxyAgent
module.exports.ProxyAgent = ProxyAgent
module.exports.default = ProxyAgent
