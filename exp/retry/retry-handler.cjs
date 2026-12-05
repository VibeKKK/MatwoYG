'use strict'

// 从零实现：重试包装 handler（对标 _external/undici/lib/handler/retry-handler.js 的可观测行为子集）
// 判官：dispatch/mines/retryhandler/drive.cjs（source: self —— 上游 test/retry-handler.js 1916 行
// 全要真服务器 + tspl + fake-timers，不可绑定，所以这里只能自造尺子并在 KNOWN-LIMITS 里标清楚）。

const DEFAULT_METHODS = ['GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE', 'TRACE', 'QUERY']
const DEFAULT_STATUS = [500, 502, 503, 504, 429]
const DEFAULT_ERRORS = [
  'ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'ENETDOWN', 'ENETUNREACH',
  'EHOSTDOWN', 'EHOSTUNREACH', 'EPIPE', 'UND_ERR_SOCKET',
]

class RequestRetryError extends Error {
  constructor (message, opts = {}) {
    super(message)
    this.name = 'RequestRetryError'
    this.code = 'UND_ERR_REQ_RETRY'
    this.statusCode = opts.statusCode ?? null
    this.retryCount = opts.retryCount ?? null
  }
}

// Retry-After 可以是秒数，也可以是 HTTP 日期。上游两条路都认，这里照做。
function retryAfterMs (headers) {
  if (!headers) return undefined
  const raw = headers['retry-after'] ?? headers['Retry-After']
  if (raw === undefined || raw === null) return undefined
  const n = Number(raw)
  if (!Number.isNaN(n)) return n * 1e3
  const at = new Date(String(raw)).getTime()
  if (Number.isNaN(at)) return undefined
  return Math.max(0, at - Date.now())
}

class RetryHandler {
  constructor (handler, opts = {}) {
    if (!handler || typeof handler !== 'object') throw new TypeError('handler must be an object')
    this.handler = handler
    this.opts = {
      maxRetries: 5,
      minTimeout: 500,
      maxTimeout: 30_000,
      timeoutFactor: 2,
      statusCodes: DEFAULT_STATUS,
      errorCodes: DEFAULT_ERRORS,
      methods: DEFAULT_METHODS,
      retryAfter: true,
      ...opts,
    }
    this.retryCount = 0
    // 响应头已经到达、正文还没结束时要扣住这一份响应，等重试决策
    this.deferred = null
    this.pending = []
    this.dispatch = typeof opts.dispatch === 'function' ? opts.dispatch : null
    this.onRetry = typeof opts.onRetry === 'function' ? opts.onRetry : null
    this.timers = []
  }

  // ---- 请求侧：原样透传（重试要重发的是上游 dispatch，不是这里）----
  onRequestStart (controller, method, path, headers) {
    return this.handler.onRequestStart?.(controller, method, path, headers)
  }

  onRequestUpgrade (controller, statusCode, headers, socket) {
    return this.handler.onRequestUpgrade?.(controller, statusCode, headers, socket)
  }

  onRequestHeaders (controller) {
    return this.handler.onRequestHeaders?.(controller)
  }

  onRequestTrailers (controller, trailers) {
    return this.handler.onRequestTrailers?.(controller, trailers)
  }

  // ---- 响应侧 ----
  onResponseStart (controller, statusCode, headers, statusText) {
    // 先扣住：这个状态码可能要重试。正文也必须扣住 —— 决定「不重试」时
    // 下游要收到完整响应（丢正文等于把 200 变成空响应，这是真 bug，2026-12-06 实测踩到）。
    this.deferred = { statusCode, headers, statusText }
    this.pending = []
    return true
  }

  onResponseData (controller, chunk) {
    if (this.deferred) { this.pending.push(chunk); return true }
    return this.handler.onResponseData?.(controller, chunk)
  }

  onResponseEnd (controller, trailers) {
    const d = this.deferred
    if (!d) return this.handler.onResponseEnd?.(controller, trailers)
    const v = this.#decide(null, d.statusCode, d.headers)
    if (v === 'retry') return this.#schedule(null, d, controller)
    if (v === 'exhausted') {
      // 与上游同语义：重试预算用尽等于这次请求失败，错误必须交给下游 —— 把最后一次 503 当成功透传
      // 会让调用方以为拿到了一份正常响应（正是「把失败判成成功」）。
      this.deferred = null
      this.pending = []
      const err = new RequestRetryError('请求重试次数用尽', {
        statusCode: d.statusCode, retryCount: this.retryCount,
      })
      return this.handler.onResponseError?.(controller, err)
    }
    this.deferred = null
    this.handler.onResponseStart?.(controller, d.statusCode, d.headers, d.statusText)
    for (const chunk of this.pending) this.handler.onResponseData?.(controller, chunk)
    this.pending = []
    return this.handler.onResponseEnd?.(controller, trailers)
  }

  onResponseError (controller, err) {
    const v = this.#decide(err, null, null)
    if (v === 'retry') return this.#schedule(err, null, controller)
    if (v === 'exhausted') {
      const e2 = new RequestRetryError('请求重试次数用尽', { retryCount: this.retryCount })
      e2.cause = err
      return this.handler.onResponseError?.(controller, e2)
    }
    return this.handler.onResponseError?.(controller, err)
  }

  // 给测试与用户用的收尾：清掉未触发的定时器
  destroy () {
    for (const t of this.timers) clearTimeout(t)
    this.timers = []
  }

  // 'retry' = 再来一次；'exhausted' = 本来就该重试但预算用尽（要报错）；'forward' = 不该重试（原样透传）
  #decide (err, statusCode, headers) {
    const { maxRetries, statusCodes, errorCodes, methods } = this.opts
    // 方法：默认只重试幂等方法。body 已 disturbed 的另说，这一层不管。
    const method = this.opts.method
    if (Array.isArray(methods) && method && !methods.includes(method)) return 'forward'
    // 错误码：不在白名单的错不重试（上游同样先看码）
    const code = err && err.code
    if (err && code && code !== 'UND_ERR_REQ_RETRY' && !errorCodes.includes(code)) return 'forward'
    // 状态码：给了状态码就必须在白名单里
    if (statusCode != null && Array.isArray(statusCodes) && !statusCodes.includes(statusCode)) return 'forward'
    // 次数：已经用满就不再重试（maxRetries 是「还能重试几次」）
    if (this.retryCount >= maxRetries) return 'exhausted'
    return 'retry'
  }

  #schedule (err, d, controller) {
    const { minTimeout, maxTimeout, timeoutFactor, retryAfter } = this.opts
    this.retryCount += 1
    const headerDelay = retryAfter === false ? undefined : retryAfterMs(d?.headers)
    let delay
    if (headerDelay === 0) delay = 0
    else if (headerDelay > 0) delay = Math.min(headerDelay, maxTimeout)
    else delay = Math.min(minTimeout * timeoutFactor ** (this.retryCount - 1), maxTimeout)

    if (!this.dispatch) {
      // 没有重发入口就是配置错误，不能静默成功
      this.handler.onResponseError?.(controller, new RequestRetryError('没有 dispatch，无法重发', {
        statusCode: d?.statusCode ?? null, retryCount: this.retryCount,
      }))
      return
    }

    const retryErr = err || new RequestRetryError('请求重试', {
      statusCode: d?.statusCode ?? null, retryCount: this.retryCount,
    })
    this.onRetry?.(retryErr, {
      retryCount: this.retryCount,
      statusCode: d?.statusCode ?? null,
      delay,
    })

    const timer = setTimeout(() => {
      this.deferred = null
      this.pending = []
      this.dispatch()
    }, delay)
    if (typeof timer.unref === 'function') timer.unref()
    this.timers.push(timer)
    return true
  }
}

module.exports = { RetryHandler, RequestRetryError, retryAfterMs, DEFAULT_METHODS, DEFAULT_STATUS, DEFAULT_ERRORS }
