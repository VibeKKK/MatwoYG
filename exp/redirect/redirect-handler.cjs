'use strict'

// 从零实现的 RedirectHandler（undici lib/handler/redirect-handler.js 的同类物）。
// 判官是我们自己按 RFC 7231 §6.4 写的（dispatch/mines/redirecthandler/drive.cjs），
// 上游没有可绑定的测试（test/redirect-*.js 全要真服务器），所以这一座矿的
// 真值来源是 'self'，不是 'external' —— 不许混进外部占比。

class InvalidArgumentError extends Error {
  constructor (message) {
    super(message)
    this.name = 'InvalidArgumentError'
    this.code = 'UND_ERR_INVALID_ARG'
  }
}

class MaxRedirectsError extends Error {
  constructor () {
    super('max redirects reached')
    this.name = 'MaxRedirectsError'
    this.code = 'UND_ERR_MAX_REDIRECT'
  }
}

const REDIRECTABLE = [300, 301, 302, 303, 307, 308]

const headerName = (h) => (typeof h === 'string' ? h : String(h)).toLowerCase()

function isStream (v) {
  return v != null && typeof v === 'object' && typeof v.pipe === 'function'
}

function isDisturbed (body) {
  return body != null && body.disturbed === true
}

function normalizeStrip (headers, optionName) {
  if (headers == null) return null
  if (!Array.isArray(headers)) throw new InvalidArgumentError(`${optionName} must be an array`)
  const set = new Set()
  for (const h of headers) {
    if (typeof h !== 'string') throw new InvalidArgumentError(`${optionName} must contain header names`)
    set.add(headerName(h))
  }
  return set
}

function shouldRemove (name, removeContent, unknownOrigin, strip, stripCross) {
  const n = headerName(name)
  if (n === 'host') return true
  if (strip?.has(n)) return true
  if (unknownOrigin && stripCross?.has(n)) return true
  if (removeContent && n.startsWith('content-')) return true
  if (unknownOrigin) return n === 'authorization' || n === 'cookie' || n === 'proxy-authorization'
  return false
}

function cleanHeaders (headers, removeContent, unknownOrigin, strip, stripCross) {
  const out = []
  if (Array.isArray(headers)) {
    // 两种合法形态：扁平 [n,v,n,v] 与 [[n,v],…]。用首元素是否数组区分。
    if (headers.length > 0 && Array.isArray(headers[0])) {
      for (const [k, v] of headers) {
        if (!shouldRemove(k, removeContent, unknownOrigin, strip, stripCross)) out.push(k, v)
      }
    } else {
      for (let i = 0; i < headers.length; i += 2) {
        if (!shouldRemove(headers[i], removeContent, unknownOrigin, strip, stripCross)) {
          out.push(headers[i], headers[i + 1])
        }
      }
    }
  } else if (headers && typeof headers === 'object') {
    for (const [k, v] of Object.entries(headers)) {
      if (!shouldRemove(k, removeContent, unknownOrigin, strip, stripCross)) out.push(k, v)
    }
  } else if (headers != null) {
    throw new Error('headers must be an object or an array')
  }
  return out
}

class RedirectHandler {
  static buildDispatch (dispatcher, maxRedirections) {
    if (maxRedirections != null && (!Number.isInteger(maxRedirections) || maxRedirections < 0)) {
      throw new InvalidArgumentError('maxRedirections must be a positive number')
    }
    const dispatch = dispatcher.dispatch.bind(dispatcher)
    return (opts, originalHandler) => dispatch(opts, new RedirectHandler(dispatch, maxRedirections, opts, originalHandler))
  }

  constructor (dispatch, maxRedirections, opts, handler) {
    if (maxRedirections != null && (!Number.isInteger(maxRedirections) || maxRedirections < 0)) {
      throw new InvalidArgumentError('maxRedirections must be a positive number')
    }
    if (opts.throwOnMaxRedirect != null && typeof opts.throwOnMaxRedirect !== 'boolean') {
      throw new InvalidArgumentError('throwOnMaxRedirect must be a boolean')
    }

    this.dispatch = dispatch
    this.location = null
    const { maxRedirections: _drop, stripHeadersOnRedirect, stripHeadersOnCrossOriginRedirect, ...clean } = opts
    this.opts = clean
    this.stripHeadersOnRedirect = normalizeStrip(stripHeadersOnRedirect, 'stripHeadersOnRedirect')
    this.stripHeadersOnCrossOriginRedirect = normalizeStrip(stripHeadersOnCrossOriginRedirect, 'stripHeadersOnCrossOriginRedirect')
    this.maxRedirections = maxRedirections
    this.handler = handler
    this.history = []
    // 调用方一开始给的 origin：每一跳之后 this.opts.origin 会变，
    // 「跨源」判断必须拿它当基准，否则第二跳起永远判成同源。
    this.__origin = opts.origin
  }

  onRequestStart (controller, context) {
    this.handler.onRequestStart?.(controller, { ...context, history: this.history })
  }

  onBodySent (chunk) { this.handler.onBodySent?.(chunk) }

  onRequestSent () { this.handler.onRequestSent?.() }

  onRequestUpgrade (controller, statusCode, headers, socket) {
    this.handler.onRequestUpgrade?.(controller, statusCode, headers, socket)
  }

  onResponseStart (controller, statusCode, headers, statusMessage) {
    if (statusCode < 200) {
      this.handler.onResponseStart?.(controller, statusCode, headers, statusMessage)
      return
    }

    let removeContent = statusCode === 303

    // RFC 7231 §6.4.2 / fetch：301、302 遇到 POST 一律改 GET
    if ((statusCode === 301 || statusCode === 302) && this.opts.method === 'POST') {
      this.opts.method = 'GET'
      if (isStream(this.opts.body)) this.opts.body.destroy?.()
      this.opts.body = null
      removeContent = true
    }

    // RFC 7231 §6.4.4：303 除 HEAD 外一律改 GET
    if (statusCode === 303 && this.opts.method !== 'HEAD') {
      this.opts.method = 'GET'
      if (isStream(this.opts.body)) this.opts.body.destroy?.()
      this.opts.body = null
    }

    this.location = isDisturbed(this.opts.body) || REDIRECTABLE.indexOf(statusCode) === -1
      ? null
      : headers.location || null

    // 只有「真会被跟随」的那一跳才计入上限
    if (this.location && this.history.length >= this.maxRedirections) {
      if (this.opts.throwOnMaxRedirect) throw new MaxRedirectsError()
      this.location = null
    }

    const base = String(this.opts.path || '')
    if (this.opts.origin) this.history.push(new URL(base, this.opts.origin))

    if (!this.location) {
      this.handler.onResponseStart?.(controller, statusCode, headers, statusMessage)
      return
    }

    const baseUrl = this.opts.origin ? new URL(base, this.opts.origin) : undefined
    const next = new URL(this.location, baseUrl)
    const path = next.search ? `${next.pathname}${next.search}` : next.pathname
    const origin = next.origin

    // 跨源死循环（Client/Pool 跟不上跨源，会一直指回自己）
    const key = `${origin}${path}`
    for (const h of this.history) {
      if (h.toString() === key) {
        throw new InvalidArgumentError(`Redirect loop detected. Cannot redirect to ${origin}. This typically happens when using a Client or Pool with cross-origin redirects. Use an Agent for cross-origin redirects.`)
      }
    }

    this.opts.headers = cleanHeaders(
      this.opts.headers,
      removeContent,
      origin !== this.__origin,
      this.stripHeadersOnRedirect,
      this.stripHeadersOnCrossOriginRedirect
    )
    this.opts.path = path
    this.opts.origin = origin
    this.opts.query = null
  }

  onResponseData (controller, chunk) {
    if (!this.location) this.handler.onResponseData?.(controller, chunk)
  }

  onResponseEnd (controller, trailers) {
    if (this.location) this.dispatch(this.opts, this)
    else this.handler.onResponseEnd(controller, trailers)
  }

  onResponseError (controller, error) {
    this.handler.onResponseError?.(controller, error)
  }
}

module.exports = RedirectHandler
module.exports.InvalidArgumentError = InvalidArgumentError
module.exports.MaxRedirectsError = MaxRedirectsError
