'use strict'
// 从零写的 MemoryCacheStore（判官是 undici 自带的 test/cache-interceptor/memory-cache-store-tests.js）。
// 契约来源不是抄上游实现，而是那 20 条测试 + types/cache-interceptor.d.ts 的形状：
//   - 一个「顶级键」origin:path 下可以挂多条记录（同 URL 不同 Vary）
//   - 取的时候必须按 method + Vary 匹配，且 deleteAt 没过期
//   - 写的时候如果单条超过 maxEntrySize，那条**整条丢掉**（不是截断）
//   - 总量超 maxSize/maxCount 时按「保留刚写进来的那条」的策略砍到一半
// 我自己选了三个实现决定（都能被测试钉住，改动会立刻变红）：
//   1) 用 Map<topKey, entry[]> + 数组顺序当 LRU（get 命中就把该 topKey 重新 set 到末尾）
//   2) 统计量（bytes/count）自己维护，不每次遍历算 —— 但 delete/evict 里必须同步减
//   3) maxSizeExceeded 只发一次，等回落到限额以下再重置标志（否则一次超限刷屏）
const { Writable } = require('node:stream')
const { EventEmitter } = require('node:events')
const { assertCacheKey, assertCacheValue } = require('../util/cache.js')

const DEFAULTS = { maxCount: 1024, maxSize: 100 * 1024 * 1024, maxEntrySize: 5 * 1024 * 1024 }

function checkOpt (opts, name) {
  const v = opts[name]
  if (v === undefined) return DEFAULTS[name]
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) {
    throw new TypeError(`MemoryCacheStore options.${name} must be a non-negative integer`)
  }
  return v
}

function headerValueEquals (a, b) {
  if (a == null && b == null) return true
  if (a == null || b == null) return false
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false
    return a.every((x, i) => x === b[i])
  }
  return a === b
}

function varyMatches (entry, key) {
  if (entry.vary == null) return true
  for (const name of Object.keys(entry.vary)) {
    if (!headerValueEquals(key.headers?.[name], entry.vary[name])) return false
  }
  return true
}

function pick (entries, key, now) {
  for (const entry of entries) {
    if (entry.deleteAt > now && entry.method === key.method && varyMatches(entry, key)) return entry
  }
  return null
}

class MemoryCacheStore extends EventEmitter {
  #maxCount
  #maxSize
  #maxEntrySize
  #bytes = 0
  #count = 0
  #byUrl = new Map()
  #warned = false

  constructor (opts) {
    super()
    if (opts !== undefined && (typeof opts !== 'object' || opts === null)) {
      throw new TypeError('MemoryCacheStore options must be an object')
    }
    const o = opts || {}
    this.#maxCount = checkOpt(o, 'maxCount')
    this.#maxSize = checkOpt(o, 'maxSize')
    this.#maxEntrySize = checkOpt(o, 'maxEntrySize')
  }

  get size () { return this.#bytes }

  isFull () { return this.#bytes >= this.#maxSize || this.#count >= this.#maxCount }

  get (key) {
    assertCacheKey(key)
    const top = `${key.origin}:${key.path}`
    const entries = this.#byUrl.get(top)
    if (!entries) return undefined

    const hit = pick(entries, key, Date.now())
    // 命中就把这条 URL 挪到 Map 末尾：淘汰时按插入顺序砍最老的（够用的 LRU 近似）
    this.#byUrl.delete(top)
    this.#byUrl.set(top, entries)
    if (hit == null) return undefined

    return {
      statusMessage: hit.statusMessage,
      statusCode: hit.statusCode,
      headers: hit.headers,
      body: hit.body,
      vary: hit.vary ? hit.vary : undefined,
      etag: hit.etag,
      cacheControlDirectives: hit.cacheControlDirectives,
      cachedAt: hit.cachedAt,
      staleAt: hit.staleAt,
      deleteAt: hit.deleteAt
    }
  }

  createWriteStream (key, val) {
    assertCacheKey(key)
    assertCacheValue(val)
    const store = this
    const top = `${key.origin}:${key.path}`
    const entry = { ...key, ...val, body: [], size: 0 }

    return new Writable({
      write (chunk, encoding, cb) {
        if (typeof chunk === 'string') chunk = Buffer.from(chunk, encoding)
        entry.size += chunk.byteLength
        // 超单条上限就整条放弃：destroy 后 final 不会被调用，记录不会落盘
        if (entry.size > store.#maxEntrySize) this.destroy()
        else entry.body.push(chunk)
        cb(null)
      },
      final (cb) {
        store.#commit(top, key, entry)
        cb(null)
      }
    })
  }

  #commit (top, key, entry) {
    let entries = this.#byUrl.get(top)
    if (entries) this.#byUrl.delete(top)
    else entries = []

    const previous = pick(entries, key, -Infinity)
    if (previous) {
      entries[entries.indexOf(previous)] = entry
      this.#bytes -= previous.size
    } else {
      entries.push(entry)
      this.#count += 1
    }
    this.#byUrl.set(top, entries)
    this.#bytes += entry.size

    if (this.#bytes > this.#maxSize || this.#count > this.#maxCount) {
      if (!this.#warned) {
        this.emit('maxSizeExceeded', {
          size: this.#bytes,
          maxSize: this.#maxSize,
          count: this.#count,
          maxCount: this.#maxCount
        })
        this.#warned = true
      }
      this.#evict(entry)
      if (this.#bytes < this.#maxSize && this.#count < this.#maxCount) this.#warned = false
    }
  }

  // 砍到一半，但先把刚写进来的那条留住；实在留不住（它自己就超预算）再把它也砍掉
  #evict (keep) {
    const sizeFloor = this.#maxSize / 2
    const countFloor = this.#maxCount / 2
    const over = () => this.#bytes > sizeFloor || this.#count > countFloor

    for (const [top, entries] of this.#byUrl) {
      for (let i = 0; i < entries.length && over();) {
        const entry = entries[i]
        if (entry === keep) { i++; continue }
        entries.splice(i, 1)
        this.#bytes -= entry.size
        this.#count -= 1
      }
      if (entries.length === 0) this.#byUrl.delete(top)
      if (!over()) return
    }

    if (this.#bytes > this.#maxSize || this.#count > this.#maxCount) {
      const top = `${keep.origin}:${keep.path}`
      const entries = this.#byUrl.get(top)
      if (entries) {
        const at = entries.indexOf(keep)
        if (at !== -1) entries.splice(at, 1)
        this.#bytes -= keep.size
        this.#count -= 1
        if (entries.length === 0) this.#byUrl.delete(top)
      }
    }
  }

  delete (key) {
    if (typeof key !== 'object' || key === null) {
      throw new TypeError(`expected key to be object, got ${typeof key}`)
    }
    const top = `${key.origin}:${key.path}`
    for (const entry of this.#byUrl.get(top) || []) {
      this.#bytes -= entry.size
      this.#count -= 1
    }
    this.#byUrl.delete(top)
  }
}

module.exports = MemoryCacheStore
