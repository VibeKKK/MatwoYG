'use strict'
// 空壳：形状对、逻辑无。证明这把尺子不能白拿（参考 20/20、空壳必须远低于 20）。
const { EventEmitter } = require('node:events')

class MemoryCacheStore extends EventEmitter {
  constructor (opts) {
    super()
    this.opts = opts || {}
    this.count = 0
    this.size = 0
  }

  isFull () { return false }

  get () { return undefined }

  createWriteStream () { return null }

  delete () { return false }

  _evict () {}
}

module.exports = MemoryCacheStore
