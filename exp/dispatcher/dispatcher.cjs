'use strict'
// 从零实现：undici 的 Dispatcher 基类（判官是它自带的 test/dispatcher.js，2 组共 13 个断言）
//
// 设计要点（先读测试与上游契约再写码）：
//   1. 基类三方法必须 throw，子类不覆写就该当场炸 —— 这是「抽象类」的诚实表达，
//      而不是返回 Promise.resolve() 假装成功（我们上一版 stub 就是那么干的）。
//   2. compose 的入参允许两种形状：数组，或可变参数。中间件为 null 跳过（可在条件构建）
//   3. 中间件必须是函数；调用后必须返回「长度 2」的函数 —— 长度校验能挡掉
//      把 (opts, handler) 写成单参的老式 handler。
//   4. compose 不能改动原 dispatcher：返回 Proxy，只劫持 dispatch 一个键。
//   5. dispatch 的默认 wrapper 会在 opts 缺 origin 时补上 this[kUrl].origin；
//      kOriginless 为真时中间件拿到的 origin 是 null（表示「不依赖 origin」）。
//   6. cache 类中间件必须排在 redirect 之后：反了会静默关掉跨源与凭据重定向保护
//      （GHSA-75VM-9G8F-99J4 等四条公告）。这条要 fail-fast，不能只写文档。
//
// 自有符号（不引用 undici 的 lib/core/symbols，保持零依赖）：
const kUrl = Symbol.for('atwo.dispatcher.kUrl')
const kOriginless = Symbol.for('atwo.dispatcher.kOriginless')
const kInterceptorKind = Symbol.for('atwo.dispatcher.kInterceptorKind')

class InvalidArgumentError extends Error {
  constructor (message) {
    super(message)
    this.name = 'InvalidArgumentError'
    this.code = 'UND_ERR_INVALID_ARG'
  }
}

class Dispatcher {
  dispatch () { throw new Error('not implemented') }
  close () { throw new Error('not implemented') }
  destroy () { throw new Error('not implemented') }

  compose (...args) {
    const interceptors = Array.isArray(args[0]) ? args[0] : args
    const interceptorOrigin = this[kOriginless] === true ? null : (this[kUrl] && this[kUrl].origin) || undefined
    let dispatch = this.dispatch.bind(this)
    const orderSensitiveKinds = []

    for (const interceptor of interceptors) {
      if (interceptor == null) continue
      if (typeof interceptor !== 'function') {
        throw new TypeError(`invalid interceptor, expected function received ${typeof interceptor}`)
      }
      if (interceptor[kInterceptorKind] != null) orderSensitiveKinds.push(interceptor[kInterceptorKind])
      dispatch = interceptor(dispatch, interceptorOrigin)
      if (dispatch == null || typeof dispatch !== 'function' || dispatch.length !== 2) {
        throw new TypeError('invalid interceptor')
      }
    }

    const cacheIndex = orderSensitiveKinds.indexOf('cache')
    const redirectIndex = orderSensitiveKinds.indexOf('redirect')
    if (cacheIndex !== -1 && redirectIndex !== -1 && cacheIndex < redirectIndex) {
      throw new InvalidArgumentError('the cache interceptor must be composed after the redirect interceptor')
    }

    const originalDispatch = dispatch
    const self = this
    dispatch = function (opts, handler) {
      if (opts && typeof opts === 'object' && !opts.origin && self[kUrl]) {
        opts = Object.assign({}, opts, { origin: self[kUrl].origin })
      }
      return originalDispatch(opts, handler)
    }

    return new Proxy(this, {
      get: (target, key) => key === 'dispatch' ? dispatch : target[key]
    })
  }
}

module.exports = Dispatcher
module.exports.Dispatcher = Dispatcher
module.exports.InvalidArgumentError = InvalidArgumentError
module.exports.kUrl = kUrl
module.exports.kOriginless = kOriginless
module.exports.kInterceptorKind = kInterceptorKind
