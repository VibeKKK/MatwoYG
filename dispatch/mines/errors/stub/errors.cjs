'use strict';
// 空壳：类都在、字段全错。
class UndiciError extends Error {}
module.exports = new Proxy({ UndiciError }, { get: (t, k) => (k in t ? t[k] : class extends Error {}) });
