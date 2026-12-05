'use strict'
// 从零实现：把 content-encoding 指定的压缩体解压后再交给下游 handler。
// 只依赖 node 内置模块，不 require 上游任何文件。
const { createGunzip, createInflate, createBrotliDecompress } = require('node:zlib')

const SKIP_STATUS = new Set([204, 304])

function makeDecoder (enc) {
  switch (enc) {
    case 'gzip':
    case 'x-gzip': return createGunzip()
    case 'deflate':
    case 'x-deflate': return createInflate()
    case 'br': return createBrotliDecompress()
    default: return null
  }
}

class DecompressHandler {
  constructor (handler, opts = {}) {
    if (!handler || typeof handler !== 'object') throw new TypeError('handler must be an object')
    this.handler = handler
    this.preserveHeaders = opts.preserveHeaders === true
    this.maxSize = Number.isFinite(opts.maxSize) ? opts.maxSize : Infinity
    this.chain = []
    this.size = 0
    this.finished = false
    this.errored = false
  }

  #fail (err) {
    if (this.errored) return
    this.errored = true
    // undici Handler 契约：错误走 onResponseError(controller, err)
    if (typeof this.handler.onResponseError === 'function') this.handler.onResponseError(this.ctrl, err)
    else if (typeof this.handler.onError === 'function') this.handler.onError(this.ctrl, err)
  }

  #flush (chunk) {
    this.size += chunk.length
    if (this.size > this.maxSize) {
      const e = new Error('Response size exceeded maxSize')
      e.code = 'UND_ERR_RES_EXCEEDED_MAX_SIZE'
      this.#fail(e)
      return
    }
    if (typeof this.handler.onResponseData === 'function') this.handler.onResponseData(this.ctrl, chunk)
  }

  onResponseStart (controller, statusCode, headers, statusMessage) {
    this.ctrl = controller
    const raw = headers && headers['content-encoding']
    const ce = (Array.isArray(raw) ? raw.join(',') : raw || '').toLowerCase().trim()

    const encs = ce.split(',').map((s) => s.trim()).filter(Boolean)
    const decoders = []
    let bad = false
    // 逆序解：content-encoding 按「压缩顺序」列出，最后压上去的最先解
    for (const e of encs.slice().reverse()) {
      if (e === 'identity') continue
      const d = makeDecoder(e)
      if (!d) { bad = true; break }
      decoders.push(d)
    }
    // 不支持就原样透传，不要假装解了
    if (bad || decoders.length === 0 || SKIP_STATUS.has(statusCode)) {
      return this.handler.onResponseStart
        ? this.handler.onResponseStart(controller, statusCode, headers, statusMessage)
        : undefined
    }

    for (let i = 0; i < decoders.length - 1; i++) decoders[i].pipe(decoders[i + 1])
    const last = decoders[decoders.length - 1]
    last.on('data', (chunk) => this.#flush(Buffer.from(chunk)))
    last.on('error', (e) => this.#fail(e))
    last.on('end', () => {
      if (this.finished || this.errored) return
      this.finished = true
      if (typeof this.handler.onResponseEnd === 'function') this.handler.onResponseEnd(this.ctrl, this.trailers || {})
    })
    for (const d of decoders) d.on('error', (e) => this.#fail(e))

    this.chain = decoders

    let outHeaders = headers
    if (!this.preserveHeaders) {
      const { 'content-encoding': _ce, 'content-length': _cl, ...rest } = headers || {}
      outHeaders = rest
    }
    if (this.handler.onResponseStart) this.handler.onResponseStart(controller, statusCode, outHeaders, statusMessage)
    return undefined
  }

  onResponseData (_controller, chunk) {
    if (this.errored) return
    if (this.chain.length > 0) {
      this.chain[0].write(chunk)
      return
    }
    if (typeof this.handler.onResponseData === 'function') this.handler.onResponseData(this.ctrl, chunk)
  }

  onResponseEnd (_controller, trailers) {
    if (this.errored) return
    this.trailers = trailers
    if (this.chain.length > 0) {
      this.chain[0].end()
      return
    }
    this.finished = true
    if (typeof this.handler.onResponseEnd === 'function') this.handler.onResponseEnd(this.ctrl, trailers)
  }

  onResponseError (_controller, err) {
    this.errored = true
    if (typeof this.handler.onError === 'function') this.handler.onError(err)
  }
}

function createDecompressInterceptor (opts = {}) {
  return (dispatch) =>
    function decompressDispatch (dispatchOpts, handler) {
      return dispatch(dispatchOpts, new DecompressHandler(handler, opts))
    }
}

module.exports = createDecompressInterceptor
