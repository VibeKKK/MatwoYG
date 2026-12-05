'use strict'
// 空壳必须能加载：继承真基类，方法留空但都不抛 —— 这样测试能跑起来、再逐条失败
const base = require('./dispatcher-base.js')
class ProxyAgent extends (base.DispatcherBase || base.Dispatcher || class {}) {
  constructor (opts) { super(opts || {}); this.opts = opts || {} }
  dispatch () { return false }
  close () { return Promise.resolve() }
  destroy () { return Promise.resolve() }
}
module.exports = { ProxyAgent }
