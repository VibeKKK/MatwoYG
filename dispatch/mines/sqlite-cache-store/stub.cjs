'use strict'
// 空壳：形状对、逻辑无。证明这把尺子不能白拿（参考 17/17、空壳必须远低于 17）。
const { EventEmitter } = require('node:events')

class SqliteCacheStore extends EventEmitter {
  constructor (opts) {
    super()
    this.opts = opts || {}
    this.size = 0
  }

  get () { return undefined }

  createWriteStream () { return null }

  delete () { return false }

  close () {}
}

module.exports = SqliteCacheStore
