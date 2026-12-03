'use strict';

// undici 的 mock/mock-utils（730 行）—— 只实现作者自己测试用到的 8 个导出，从零写。
// 这条测试的规格来自 37 条断言，两处最容易漏：
//   1) 报错文案必须**逐字**对上，而且错误按 path → method → body → headers 逐级细分。
//   2) normalizeSearchParams 要处理 `a[]=1`、`a=1,2,3` 的展开，但**引号里的 'b[]' / '1,2,3' 不许展开**。
const { STATUS_CODES } = require('node:http');
const { MockNotMatchedError } = require('./mock-errors.cjs');

const WEIRD = { 306: 'Switch Proxy' };

function stripTrailingSlash (p) {
  return typeof p === 'string' && p.length > 1 && p.endsWith('/') ? p.slice(0, -1) : p;
}

function matchPath (dispatch, path) {
  const target = dispatch.ignoreTrailingSlash ? stripTrailingSlash(path) : path;
  const matcher = dispatch.path;
  if (matcher instanceof RegExp) return matcher.test(target);
  if (typeof matcher === 'function') return matcher(target) === true;
  const own = dispatch.ignoreTrailingSlash ? stripTrailingSlash(matcher) : matcher;
  return own === target;
}

function deleteMockDispatch (dispatches, key) {
  const index = dispatches.findIndex((d) => matchPath(d, key.path));
  if (index === -1) return false;
  dispatches.splice(index, 1);
  return true;
}

function pick (pool, predicate) {
  return pool.filter(predicate);
}

function getMockDispatch (dispatches, key) {
  const path = key.path;
  let pool = pick(dispatches, (d) => !d.consumed && matchPath(d, path));
  if (pool.length === 0) {
    throw new MockNotMatchedError(`Mock dispatch not matched for path '${path}'`);
  }
  pool = pick(pool, (d) => d.method === key.method);
  if (pool.length === 0) {
    throw new MockNotMatchedError(`Mock dispatch not matched for method '${key.method}' on path '${path}'`);
  }
  if (key.body !== undefined) {
    pool = pick(pool, (d) => d.body === key.body);
    if (pool.length === 0) {
      throw new MockNotMatchedError(`Mock dispatch not matched for body '${key.body}' on path '${path}'`);
    }
  }
  if (key.headers !== undefined) {
    const want = JSON.stringify(key.headers);
    pool = pick(pool, (d) => JSON.stringify(d.headers) === want);
    if (pool.length === 0) {
      throw new MockNotMatchedError(`Mock dispatch not matched for headers '${want}' on path '${path}'`);
    }
  }
  return pool[0];
}

// DataView 要按它的 byteOffset/byteLength 取，不能整个底层 buffer 端走。
function getResponseData (data) {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof ArrayBuffer) return data;
  if (ArrayBuffer.isView(data)) {
    if (data instanceof DataView) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (data === undefined) return '';
  if (typeof data === 'string') return data;
  return JSON.stringify(data);
}

function getStatusText (statusCode) {
  return STATUS_CODES[statusCode] || WEIRD[statusCode] || 'unknown';
}

function getHeaderByName (headers, name) {
  if (Array.isArray(headers)) {
    for (let i = 0; i < headers.length; i += 2) {
      if (headers[i] === name) return headers[i + 1];
    }
    return undefined;
  }
  if (headers && typeof headers.get === 'function') return headers.get(name);
  if (headers && typeof headers === 'object' && name in headers) return headers[name];
  return undefined;
}

function buildHeadersFromArray (headers) {
  const out = {};
  for (let i = 0; i < headers.length; i += 2) out[headers[i]] = headers[i + 1];
  return out;
}

const QUOTED = /^(['"]).*\1$/s;

// 引号里的内容原样保留；只有裸值里的 [] 与逗号才展开。
function normalizeSearchParams (query) {
  const input = query instanceof URLSearchParams ? query.toString() : String(query ?? '');
  const out = new URLSearchParams();
  if (input === '') return out;
  for (const [rawKey, rawValue] of new URLSearchParams(input)) {
    const key = rawKey.endsWith('[]') ? rawKey.slice(0, -2) : rawKey;
    if (!QUOTED.test(rawValue) && rawValue.includes(',')) {
      for (const part of rawValue.split(',')) out.append(key, part);
    } else {
      out.append(key, rawValue);
    }
  }
  return out;
}

function normalizeOrigin (origin) {
  if (origin instanceof URL) return origin.origin;
  if (typeof origin !== 'string') return origin;
  try {
    return new URL(origin).origin;
  } catch {
    return origin;
  }
}

module.exports = {
  deleteMockDispatch,
  getMockDispatch,
  getResponseData,
  getStatusText,
  getHeaderByName,
  buildHeadersFromArray,
  normalizeSearchParams,
  normalizeOrigin,
  MockNotMatchedError,
};
