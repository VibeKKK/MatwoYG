'use strict'
// 从零复刻 undici lib/dispatcher/proxy-agent.js（第一段：参数契约 + connectTimeout 透传）
// 需放进沙箱 lib/dispatcher/proxy-agent.js，故用相对路径 require 邻文件
const net = require('node:net')
const { URL } = require('node:url')
const base = require('./dispatcher-base.js')
const DispatcherBase = base.DispatcherBase || base.Dispatcher || (typeof base === 'function' ? base : null)
const { InvalidArgumentError, ConnectTimeoutError } = require('../core/errors.js')

function buildHeaders (headers) {
  if (Array.isArray(headers)) {
    const pair = {}
    for (let i = 0; i < headers.length; i += 2) pair[headers[i]] = headers[i + 1]
    return pair
  }
  if (headers && typeof headers === 'object') return { ...headers }
  return {}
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

    const factory = opts.clientFactory || opts.factory || ((origin, options) => { const C = require("./client.js"); const Ctor = C.Client || C; const c = new Ctor(origin, options); return { dispatch (o, h) { const t = new URL(o.origin); const path = t.protocol === "http:" ? t.origin + (o.path || "/") : o.path; if (t.protocol !== "http:") throw new InvalidArgumentError("https 目标需要 CONNECT 隧道（本实现未接）"); return c.dispatch({ ...o, path }, h) }, close: () => c.close(), destroy: (e) => c.destroy(e) } })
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
    const headers = Array.isArray(opts.headers) ? opts.headers.slice() : Object.entries(opts.headers || {}).flat()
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
    for (const k of Object.keys(this.proxy.headers)) ensure(k, this.proxy.headers[k])
    return this.client.dispatch({ ...opts, headers }, handler)
  }
  close () { return this.client ? this.client.close() : Promise.resolve() }
  destroy (err) { return this.client ? this.client.destroy(err) : Promise.resolve(err) }
}

module.exports = ProxyAgent
module.exports.ProxyAgent = ProxyAgent
module.exports.default = ProxyAgent
