'use strict';

// undici 的 mock/snapshot-recorder（624 行）—— 从零写，规格全部来自作者自己的 15 条测试。
// 三处容易写错、且测试专门钉住的：
//   1) 头名要小写归一，但 caseSensitive 时连「剔除」也要区分大小写（'AUTHORIZATION' 不该被小写规则剔掉）。
//   2) JSON.parse('{"__proto__":"a"}') 会产生一个**自有**的 __proto__ 键；用 obj[key]=v 赋值会改原型而不是落键，
//      必须 defineProperty 才能既保住它、又不污染原型。
//   3) 同一个请求二次 record 不是覆盖，是往 responses 数组追加（重定向就是这样 302 → 200）。
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const { dirname } = require('node:path');

const EMPTY = new Set();

function asSet (value) {
  if (!value) return EMPTY;
  if (value instanceof Set) return value;
  return new Set(Array.isArray(value) ? value : [value]);
}

function createHeaderFilters (matchOptions = {}) {
  const caseSensitive = matchOptions.caseSensitive === true;
  const norm = (n) => (caseSensitive ? String(n) : String(n).toLowerCase());
  const build = (list) => new Set((list || []).map(norm));
  return {
    caseSensitive,
    match: build(matchOptions.matchHeaders),
    ignore: build(matchOptions.ignoreHeaders),
    exclude: build(matchOptions.excludeHeaders),
  };
}

function hasOwn (obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

// 用 defineProperty 而非赋值：__proto__ 才不会被当成原型设置。
function put (obj, key, value) {
  Object.defineProperty(obj, key, { value, enumerable: true, configurable: true, writable: true });
  return obj;
}

function normalizeValue (value) {
  if (Array.isArray(value)) return value.join(', ');
  return value;
}

// 只按 match / ignore / exclude 三张表过一遍；三张表都是空 = 全留（原样小写化）。
function selectHeaders (headers, filters, { keepCase = false } = {}) {
  const out = {};
  if (!headers) return out;
  const sensitive = filters.caseSensitive === true;
  const ignore = filters.ignore || EMPTY;
  const match = filters.match || EMPTY;
  const exclude = filters.exclude || EMPTY;
  for (const rawKey of Object.keys(headers)) {
    const key = sensitive ? rawKey : rawKey.toLowerCase();
    const probe = sensitive ? rawKey : rawKey.toLowerCase();
    if (exclude.has(probe)) continue;
    if (ignore.has(probe)) continue;
    if (match.size > 0 && !match.has(probe)) continue;
    put(out, keepCase ? rawKey : key, normalizeValue(headers[rawKey]));
  }
  return out;
}

function filterHeadersForMatching (headers, cachedSets, matchOptions = {}) {
  const filters = cachedSets && cachedSets.exclude ? cachedSets : createHeaderFilters(matchOptions);
  const keepCase = filters.caseSensitive === true;
  return selectHeaders(headers, filters, { keepCase });
}

function filterHeadersForStorage (headers, cachedSets) {
  const filters = cachedSets && cachedSets.exclude
    ? cachedSets
    : createHeaderFilters({ excludeHeaders: cachedSets && cachedSets.excludeHeaders });
  return selectHeaders(headers, filters, { keepCase: false });
}

function stripQuery (url) {
  const i = url.indexOf('?');
  return i === -1 ? url : url.slice(0, i);
}

function formatRequestKey (requestOpts = {}, cachedSets, matchOptions = {}) {
  const filters = cachedSets && cachedSets.match ? cachedSets : createHeaderFilters(matchOptions);
  const origin = requestOpts.origin || '';
  const path = requestOpts.path || '';
  let url = origin + path;
  if (matchOptions.matchQuery === false) url = stripQuery(url);
  const keepCase = filters.caseSensitive === true;
  const headers = selectHeaders(requestOpts.headers, filters, { keepCase });
  let body = requestOpts.body;
  if (matchOptions.matchBody === false) body = '';
  else if (body === undefined || body === null) body = '';
  else if (Buffer.isBuffer(body)) body = body.toString('utf8');
  return { method: requestOpts.method, url, headers, body };
}

// 稳定序列化：键排序，保证同一请求永远同一串。
function stableStringify (value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}';
}

function createRequestHash (formatted) {
  const digest = createHash('sha256').update(stableStringify(formatted)).digest('base64');
  return digest.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function bodyToBase64 (body) {
  if (body === undefined || body === null) return '';
  if (typeof body === 'string') return Buffer.from(body).toString('base64');
  return Buffer.from(body).toString('base64');
}

class SnapshotRecorder {
  constructor (opts = {}) {
    this.snapshotPath = opts.snapshotPath || null;
    this.matchOptions = opts.matchOptions || {};
    this.cachedSets = createHeaderFilters(this.matchOptions);
    this.snapshots = new Map();
  }

  keyOf (requestOpts) {
    return createRequestHash(formatRequestKey(requestOpts, this.cachedSets, this.matchOptions));
  }

  record (requestOpts, response) {
    const key = this.keyOf(requestOpts);
    const formatted = formatRequestKey(requestOpts, this.cachedSets, this.matchOptions);
    const stored = {
      statusCode: response.statusCode,
      headers: filterHeadersForStorage(response.headers || {}, this.cachedSets),
      body: bodyToBase64(response.body),
      trailers: response.trailers || {},
    };
    const existing = this.snapshots.get(key);
    if (existing) {
      existing.responses.push(stored);
      existing.response = existing.responses[0];
      return Promise.resolve(stored);
    }
    this.snapshots.set(key, { request: formatted, response: stored, responses: [stored] });
    return Promise.resolve(stored);
  }

  findSnapshot (requestOpts) {
    return this.snapshots.get(this.keyOf(requestOpts));
  }

  size () { return this.snapshots.size; }

  clear () { this.snapshots.clear(); }

  async saveSnapshots () {
    if (!this.snapshotPath) return;
    await fs.mkdir(dirname(this.snapshotPath), { recursive: true });
    const data = {};
    for (const [key, snapshot] of this.snapshots) data[key] = snapshot;
    await fs.writeFile(this.snapshotPath, JSON.stringify(data, null, 2), 'utf8');
  }

  async loadSnapshots () {
    if (!this.snapshotPath) return 0;
    let text;
    try {
      text = await fs.readFile(this.snapshotPath, 'utf8');
    } catch {
      return 0; // 文件不存在是正常状态，不是错误
    }
    const data = JSON.parse(text);
    for (const [key, snapshot] of Object.entries(data)) {
      if (!snapshot.responses) snapshot.responses = [snapshot.response];
      this.snapshots.set(key, snapshot);
    }
    return this.snapshots.size;
  }
}

module.exports = {
  SnapshotRecorder,
  formatRequestKey,
  createRequestHash,
  filterHeadersForMatching,
  filterHeadersForStorage,
  createHeaderFilters,
};
