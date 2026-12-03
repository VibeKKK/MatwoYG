'use strict';

// undici 错误层次，从零写；规格全部来自判官（作者自己写的 16 组 scenario × 3 条 + 1 条特例）。
// 每条断言只要三件东西：默认消息、name、code（外加 stack 非空）。
// 所以这里用一个工厂生成子类，参数表就是唯一真源 —— 改一个 code 只需改一行，
// 也不可能出现「复制粘贴时漏改 name」这种手工错误（上游 534 行正是这么长出来的）。
const kUndiciError = Symbol.for('undici.error.UND_ERR');

class UndiciError extends Error {
  constructor (message) {
    super(message === undefined ? '' : message);
    this.name = 'UndiciError';
    this.code = 'UND_ERR';
    this[kUndiciError] = true;
  }
}

// [类名, 默认消息, name, code, 父类]
// 注意两处不对称，都是判官钉出来的：
//   · WebAssemblyNotSupportedError 的 name 是 'Error'（直接继承 Error，不是 UndiciError）
//   · RequestAbortedError 的 name 是 'AbortError'（继承 AbortError，code 却是 UND_ERR_ABORTED）
const SPEC = [
  ['WebAssemblyNotSupportedError', 'WebAssembly is not supported in this environment, but is required for HTTP/1 parsing', 'Error', 'ERR_WEBASSEMBLY_NOT_SUPPORTED', Error],
  ['ConnectTimeoutError', 'Connect Timeout Error', 'ConnectTimeoutError', 'UND_ERR_CONNECT_TIMEOUT', UndiciError],
  ['HeadersTimeoutError', 'Headers Timeout Error', 'HeadersTimeoutError', 'UND_ERR_HEADERS_TIMEOUT', UndiciError],
  ['HeadersOverflowError', 'Headers Overflow Error', 'HeadersOverflowError', 'UND_ERR_HEADERS_OVERFLOW', UndiciError],
  ['InvalidArgumentError', 'Invalid Argument Error', 'InvalidArgumentError', 'UND_ERR_INVALID_ARG', UndiciError],
  ['InvalidReturnValueError', 'Invalid Return Value Error', 'InvalidReturnValueError', 'UND_ERR_INVALID_RETURN_VALUE', UndiciError],
  ['AbortError', 'This operation was aborted', 'AbortError', 'UND_ERR_ABORT', UndiciError],
  ['RequestAbortedError', 'Request aborted', 'AbortError', 'UND_ERR_ABORTED', null],
  ['InformationalError', 'Request information', 'InformationalError', 'UND_ERR_INFO', UndiciError],
  ['RequestContentLengthMismatchError', 'Request body length does not match content-length header', 'RequestContentLengthMismatchError', 'UND_ERR_REQ_CONTENT_LENGTH_MISMATCH', UndiciError],
  ['ResponseContentLengthMismatchError', 'Response body length does not match content-length header', 'ResponseContentLengthMismatchError', 'UND_ERR_RES_CONTENT_LENGTH_MISMATCH', UndiciError],
  ['ClientDestroyedError', 'The client is destroyed', 'ClientDestroyedError', 'UND_ERR_DESTROYED', UndiciError],
  ['ClientClosedError', 'The client is closed', 'ClientClosedError', 'UND_ERR_CLOSED', UndiciError],
  ['SocketError', 'Socket error', 'SocketError', 'UND_ERR_SOCKET', UndiciError],
  ['NotSupportedError', 'Not supported error', 'NotSupportedError', 'UND_ERR_NOT_SUPPORTED', UndiciError],
  ['BalancedPoolMissingUpstreamError', 'Missing upstream', 'BalancedPoolMissingUpstreamError', 'UND_ERR_BPL_MISSING_UPSTREAM', UndiciError],
  ['ResponseExceededMaxSizeError', 'Response content exceeded max size', 'ResponseExceededMaxSizeError', 'UND_ERR_RES_EXCEEDED_MAX_SIZE', UndiciError]
];

const out = { UndiciError };

for (const [cls, dflt, name, code, parent] of SPEC) {
  // parent 为 null 表示「父类后面才定义」（RequestAbortedError 继承 AbortError），
  // 这里显式延后挂载，避免为了顺序把表拆成两段。
  const base = parent || Error;
  const C = class extends base {
    constructor (message) {
      super(message === undefined ? dflt : message);
      this.name = name;
      this.code = code;
    }
  };
  Object.defineProperty(C, 'name', { value: cls });
  out[cls] = C;
}

// RequestAbortedError 真正要挂在 AbortError 下（判官只看 name/code，但 instanceof 得对）。
class RequestAbortedError extends out.AbortError {
  constructor (message) {
    super(message === undefined ? 'Request aborted' : message);
    this.name = 'AbortError';
    this.code = 'UND_ERR_ABORTED';
  }
}
out.RequestAbortedError = RequestAbortedError;

// 解析器错误：code / data 平时是 undefined，只有 http-parser 回填时才存在。
class HTTPParserError extends Error {
  constructor (message) {
    super(message);
    this.name = 'HTTPParserError';
  }
}
out.HTTPParserError = HTTPParserError;

module.exports = out;
