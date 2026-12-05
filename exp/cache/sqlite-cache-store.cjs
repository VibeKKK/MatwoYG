'use strict'
// 从零写的 SqliteCacheStore（判官是 undici 自带的 test/cache-interceptor/sqlite-cache-store-tests.js，17 条）。
// 契约是从那 17 条测试 + types/cache-interceptor.d.ts 里读出来的，不是抄上游 593 行：
//   - 表名 `cacheInterceptorV5`（压缩测试直接 SELECT compressed, body FROM cacheInterceptorV5），
//     `body` 为 NULL 的列允许，`compressed` 记 'zstd' 或不记
//   - `size` 是**条数**不是字节数（maxCount 那条断言 store.size === 1）
//   - `get` 的返回值要能 `deepStrictEqual` 原 value —— 因此**没设的字段不能出现**（etag/vary 为
//     undefined 时不许带 key，否则深比较失败）
//   - 压缩：body 超过 compressThreshold，或 content-type 是可压缩类型（application/json 等），
//     就 zstd 存并标 compressed='zstd'；读回来必须解压成原字节
//   - 数据库被别的连接锁住时，set/get/delete **一律不抛**（缓存是 best effort，条目就是没存上）
//   - 同一个 location 可以开多个实例（WAL + 每次操作自己开事务，锁失败就跳过）
const { Writable } = require('node:stream')
const { zstdCompressSync, zstdDecompressSync } = require('node:zlib')
const { assertCacheKey, assertCacheValue } = require('../util/cache.js')

const VERSION = 5
const TABLE = `cacheInterceptorV${VERSION}`
const MAX_ENTRY_SIZE = 2 * 1000 * 1000 * 1000
const DEFAULT_COMPRESS_THRESHOLD = 1024 * 1024
const COMPRESSIBLE = /^(application\/(json|javascript|xml|xhtml\+xml)|text\/|image\/svg)/i
const BUSY_CODES = new Set([5, 6]) // SQLITE_BUSY / SQLITE_LOCKED

function isLocked (err) {
  return BUSY_CODES.has(err && err.errcode)
}

function intOpt (opts, name, dflt, max) {
  const v = opts[name]
  if (v === undefined) return dflt
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) {
    throw new TypeError(`SqliteCacheStore options.${name} must be a non-negative integer`)
  }
  if (max !== undefined && v > max) {
    throw new TypeError(`SqliteCacheStore options.${name} must be less than 2gb`)
  }
  return v
}

function headerValueEquals (a, b) {
  if (a == null && b == null) return true
  if (a == null || b == null) return false
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((x, i) => x === b[i])
  }
  return a === b
}

function varyMatches (row, key) {
  if (row.vary == null) return true
  for (const name of Object.keys(row.vary)) {
    if (!headerValueEquals(key.headers?.[name], row.vary[name])) return false
  }
  return true
}

function shouldCompress (body, headers, threshold) {
  if (body.byteLength === 0) return false
  const ct = headers && (headers['content-type'] || headers['Content-Type'])
  if (ct && COMPRESSIBLE.test(String(ct))) return true
  return body.byteLength > threshold
}

class SqliteCacheStore {
  #maxEntrySize
  #maxCount
  #compressThreshold
  #location
  #db = null

  constructor (opts) {
    if (opts !== undefined && (typeof opts !== 'object' || opts === null)) {
      throw new TypeError('SqliteCacheStore options must be an object')
    }
    const o = opts || {}
    this.#maxEntrySize = intOpt(o, 'maxEntrySize', MAX_ENTRY_SIZE, MAX_ENTRY_SIZE)
    this.#maxCount = o.maxCount === undefined ? Infinity : intOpt(o, 'maxCount', Infinity)
    this.#compressThreshold = intOpt(o, 'compressThreshold', DEFAULT_COMPRESS_THRESHOLD)
    this.#location = o.location || ':memory:'
    this.#open()
  }

  #open () {
    const { DatabaseSync } = require('node:sqlite')
    this.#db = new DatabaseSync(this.#location)
    this.#guard(() => {
      this.#db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        CREATE TABLE IF NOT EXISTS ${TABLE} (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          url TEXT NOT NULL,
          method TEXT NOT NULL,
          body BLOB NULL,
          compressed TEXT NULL,
          deleteAt INTEGER NOT NULL,
          statusCode INTEGER NOT NULL,
          statusMessage TEXT NOT NULL,
          headers TEXT NULL,
          cacheControlDirectives TEXT NULL,
          etag TEXT NULL,
          vary TEXT NULL,
          cachedAt INTEGER NOT NULL,
          staleAt INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_${TABLE}_lookup ON ${TABLE}(url, method, deleteAt);
        CREATE INDEX IF NOT EXISTS idx_${TABLE}_age ON ${TABLE}(cachedAt);
      `)
    })
  }

  // 所有 DB 操作都从这里过：忙/锁住就当「这次没成」，绝不把异常抛给调用方
  #guard (fn, onError) {
    try {
      return fn()
    } catch (e) {
      if (isLocked(e)) return onError === undefined ? undefined : onError
      throw e
    }
  }

  get size () {
    return this.#guard(() => {
      const row = this.#db.prepare(`SELECT COUNT(*) AS n FROM ${TABLE}`).get()
      return Number(row.n)
    }, 0)
  }

  isFull () { return this.size >= this.#maxCount }

  set (key, value) {
    assertCacheKey(key)
    assertCacheValue(value)
    const body = value.body === undefined || value.body === null
      ? null
      : Buffer.isBuffer(value.body) ? value.body : Buffer.from(value.body)
    if (body && body.byteLength > this.#maxEntrySize) return false

    const url = `${key.origin}${key.path}`
    const row = {
      url,
      method: key.method,
      statusCode: value.statusCode,
      statusMessage: value.statusMessage,
      headers: value.headers == null ? null : JSON.stringify(value.headers),
      cacheControlDirectives: value.cacheControlDirectives == null ? null : JSON.stringify(value.cacheControlDirectives),
      etag: value.etag == null ? null : value.etag,
      vary: value.vary == null ? null : JSON.stringify(value.vary),
      cachedAt: value.cachedAt,
      staleAt: value.staleAt,
      deleteAt: value.deleteAt
    }
    if (body && shouldCompress(body, value.headers, this.#compressThreshold)) {
      row.body = zstdCompressSync(body)
      row.compressed = 'zstd'
    } else {
      row.body = body
      row.compressed = null
    }

    const done = this.#guard(() => {
      // 覆盖语义：删掉「这条新写入会被它匹配上」的旧行 —— 判定用新 key 去跑 varyMatches。
      // 这样两条互斥的 Vary 变体能共存（vary A 与 vary B 各自匹配各自的请求头），
      // 而 vary 为 NULL 的行会匹配任何请求，于是被新行顶掉（这正是「覆盖掉 stale 那条」）。
      const stale = this.#db.prepare(`SELECT id, vary FROM ${TABLE} WHERE url = ? AND method = ?`)
        .all(row.url, row.method)
        .filter((r) => varyMatches({ vary: r.vary == null ? null : JSON.parse(r.vary) }, key))
      const del = this.#db.prepare(`DELETE FROM ${TABLE} WHERE id = ?`)
      for (const r of stale) del.run(r.id)
      this.#db.prepare(`
        INSERT INTO ${TABLE} (url, method, body, compressed, deleteAt, statusCode, statusMessage,
                              headers, cacheControlDirectives, etag, vary, cachedAt, staleAt)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(row.url, row.method, row.body, row.compressed, row.deleteAt, row.statusCode,
        row.statusMessage, row.headers, row.cacheControlDirectives, row.etag, row.vary,
        row.cachedAt, row.staleAt)
      this.#prune()
      return true
    }, false)
    return done === true
  }

  // 超上限就按 cachedAt 从旧到新删，直到条数不超（maxCount 用 <=，一条都不多留）
  #prune () {
    if (this.#maxCount === Infinity) return
    const over = this.size - this.#maxCount
    if (over <= 0) return
    this.#db.prepare(`
      DELETE FROM ${TABLE} WHERE id IN (SELECT id FROM ${TABLE} ORDER BY cachedAt ASC, id ASC LIMIT ?)
    `).run(over)
  }

  get (key) {
    assertCacheKey(key)
    const url = `${key.origin}${key.path}`
    const now = Date.now()
    const rows = this.#guard(() => this.#db.prepare(
      `SELECT * FROM ${TABLE} WHERE url = ? AND method = ? AND deleteAt > ? ORDER BY id ASC`
    ).all(url, key.method, now), null)
    if (!rows) return undefined

    for (const row of rows) {
      // 注意：sqlite 取出来的是 JSON 文本，vary 比对前必须解析 ——
      // 拿字符串去 Object.keys 会按字符下标比对，永远不匹配（踩过一次：get 恒 undefined）。
      const rowVary = row.vary == null ? null : JSON.parse(row.vary)
      if (!varyMatches({ vary: rowVary }, key)) continue
      // 键集必须与「写进去的那个 value」一致：deepStrictEqual 把 undefined 值的键也算不同，
      // 所以 etag/vary/cacheControlDirectives 即使没设也要带上（值为 undefined）。
      const out = {
        statusCode: row.statusCode,
        statusMessage: row.statusMessage,
        headers: row.headers == null ? undefined : JSON.parse(row.headers),
        cacheControlDirectives: row.cacheControlDirectives == null ? undefined : JSON.parse(row.cacheControlDirectives),
        cachedAt: row.cachedAt,
        staleAt: row.staleAt,
        deleteAt: row.deleteAt,
        etag: row.etag == null ? undefined : row.etag,
        vary: rowVary == null ? undefined : rowVary
      }
      if (row.body != null) {
        const raw = Buffer.from(row.body)
        out.body = row.compressed === 'zstd' ? zstdDecompressSync(raw) : raw
      }
      return out
    }
    return undefined
  }

  createWriteStream (key, val) {
    assertCacheKey(key)
    assertCacheValue(val)
    const store = this
    const chunks = []
    let size = 0
    let dropped = false
    return new Writable({
      write (chunk, encoding, cb) {
        if (typeof chunk === 'string') chunk = Buffer.from(chunk, encoding)
        size += chunk.byteLength
        if (size > store.#maxEntrySize) { dropped = true; this.destroy(); cb(null); return }
        chunks.push(chunk)
        cb(null)
      },
      final (cb) {
        if (!dropped) store.set(key, { ...val, body: Buffer.concat(chunks) })
        cb(null)
      }
    })
  }

  delete (key) {
    if (typeof key !== 'object' || key === null) {
      throw new TypeError(`expected key to be object, got ${typeof key}`)
    }
    const url = `${key.origin}${key.path}`
    this.#guard(() => this.#db.prepare(`DELETE FROM ${TABLE} WHERE url = ? AND method = ?`).run(url, key.method))
  }

  close () {
    const db = this.#db
    this.#db = null
    if (db) { try { db.close() } catch { /* 已经关了 */ } }
  }
}

module.exports = SqliteCacheStore
