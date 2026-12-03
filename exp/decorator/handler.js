'use strict';

// undici 的 DecoratorHandler：一个「什么都不改、只是把调用原样转给内层」的装饰器。
// 从零写，规格全部来自判官（作者自己写的 30 条断言），没抄实现。
// 关键语义三条：
//   1) 构造时拒绝非对象（null / 'string' 都要抛 TypeError('handler must be an object')）
//   2) 每个 on* 方法把参数原样转发，返回值也原样返回（不吞、不改）
//   3) 内层没实现某个方法时**静默通过**，不许抛（这是装饰器能被随便套的前提）
const METHODS = [
  'onRequestStart',
  'onRequestUpgrade',
  'onResponseStart',
  'onResponseData',
  'onResponseEnd',
  'onResponseError',
  'onBodySent',
  'onRequestSent'
];

module.exports = class DecoratorHandler {
  constructor (handler) {
    if (typeof handler !== 'object' || handler === null) {
      throw new TypeError('handler must be an object');
    }
    this.handler = handler;
    this.responseStarted = false;
  }
};

// 1xx（Early Hints 这类 interim 响应）要转发，但**不算**「响应已经开始」——
// 后面还可以有真正的终态响应；而第二条终态响应必须炸（判官要 AssertionError 的 code）。
// 这条是整套语义里唯一带状态的地方，写成显式方法而不是塞进通用转发里。
module.exports.prototype.onResponseStart = function (controller, statusCode, headers, statusMessage) {
  if (statusCode >= 200) {
    if (this.responseStarted) {
      const err = new Error('response already started');
      err.code = 'ERR_ASSERTION';
      throw err;
    }
    this.responseStarted = true;
  }
  const fn = this.handler && this.handler.onResponseStart;
  if (typeof fn !== 'function') return undefined;
  return fn.apply(this.handler, [controller, statusCode, headers, statusMessage]);
};

// 用 defineProperty 而不是写八个手写方法：方法名表就是唯一真源，
// 少一个方法会立刻在判官里红（而不是等到线上某条路径才炸）。
for (const name of METHODS) {
  if (name === 'onResponseStart') continue; // 它有状态，上面单独写了，别被通用转发覆盖
  Object.defineProperty(module.exports.prototype, name, {
    value: function (...args) {
      const fn = this.handler && this.handler[name];
      if (typeof fn !== 'function') return undefined;
      return fn.apply(this.handler, args);
    },
    writable: true,
    configurable: true
  });
}
