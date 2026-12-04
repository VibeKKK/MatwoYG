'use strict'
class ProxyAgent {
  constructor () { this.closed = false }
  dispatch () { throw new Error('未实现：dispatch') }
  close () { return Promise.resolve() }
  destroy () { return Promise.resolve() }
}
module.exports = { ProxyAgent }
