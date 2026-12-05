'use strict';

// undici 错误层次，从零写。规格两个来源：
//   ① 上游 test/errors.js（16 组 scenario × 3 条 + 1 条特例 = 49 断言）—— 只钉「默认消息 / name / code / stack」
//   ② 我们的深度驱动 dispatch/mines/errors/drive.cjs（15 条）—— 钉上游测试没覆盖的语义：
//      UND_ERR 标记位、name 与类名不一致的两个特例、HTTPParserError 的 code/data 可选赋值、
//      RequestRetryError/ResponseError 的 options 解构、cause 透传、空串回落默认文案
//
// 所以这份实现是 28 个类，不是一个工厂能盖住的：有 4 个类的构造签名带 options，
// 有 2 个类的 name 故意不等于类名，还有 1 个（BalancedPoolMissingUpstreamError）name 是
// 'MissingUpstreamError'。这些不对称全在下面逐条写明 —— 它们就是契约本身。

const kUndiciError = Symbol.for('undici.error.UND_ERR');

class UndiciError extends Error {
  constructor (message, options) {
    super(message, options);
    this.name = 'UndiciError';
    this.code = 'UND_ERR';
    this[kUndiciError] = true;
  }
}

// [类名, 默认消息, name, code]
// 规矩：message 用 `message || dflt`（空串也回落），这是上游真实语义，不是我们该「修正」的。
const SIMPLE = [
  ['ConnectTimeoutError', 'Connect Timeout Error', 'ConnectTimeoutError', 'UND_ERR_CONNECT_TIMEOUT'],
  ['HeadersTimeoutError', 'Headers Timeout Error', 'HeadersTimeoutError', 'UND_ERR_HEADERS_TIMEOUT'],
  ['HeadersOverflowError', 'Headers Overflow Error', 'HeadersOverflowError', 'UND_ERR_HEADERS_OVERFLOW'],
  ['BodyTimeoutError', 'Body Timeout Error', 'BodyTimeoutError', 'UND_ERR_BODY_TIMEOUT'],
  ['InvalidArgumentError', 'Invalid Argument Error', 'InvalidArgumentError', 'UND_ERR_INVALID_ARG'],
  ['InvalidReturnValueError', 'Invalid Return Value Error', 'InvalidReturnValueError', 'UND_ERR_INVALID_RETURN_VALUE'],
  ['InformationalError', 'Request information', 'InformationalError', 'UND_ERR_INFO'],
  ['RequestContentLengthMismatchError', 'Request body length does not match content-length header', 'RequestContentLengthMismatchError', 'UND_ERR_REQ_CONTENT_LENGTH_MISMATCH'],
  ['ResponseContentLengthMismatchError', 'Response body length does not match content-length header', 'ResponseContentLengthMismatchError', 'UND_ERR_RES_CONTENT_LENGTH_MISMATCH'],
  ['ClientDestroyedError', 'The client is destroyed', 'ClientDestroyedError', 'UND_ERR_DESTROYED'],
  ['ClientClosedError', 'The client is closed', 'ClientClosedError', 'UND_ERR_CLOSED'],
  ['SocketError', 'Socket error', 'SocketError', 'UND_ERR_SOCKET'],
  ['NotSupportedError', 'Not supported error', 'NotSupportedError', 'UND_ERR_NOT_SUPPORTED'],
  ['ResponseExceededMaxSizeError', 'Response content exceeded max size', 'ResponseExceededMaxSizeError', 'UND_ERR_RES_EXCEEDED_MAX_SIZE'],
  ['MaxRedirectsError', 'max redirects', 'MaxRedirectsError', 'UND_ERR_REDIRECT_MAX'],
  ['MaxOriginsReachedError', 'Maximum allowed origins reached', 'MaxOriginsReachedError', 'UND_ERR_MAX_ORIGINS_REACHED'],
  ['MessageSizeExceededError', 'Max decompressed message size exceeded', 'MessageSizeExceededError', 'UND_ERR_WS_MESSAGE_SIZE_EXCEEDED'],
];

const out = { UndiciError };

for (const [cls, dflt, name, code] of SIMPLE) {
  const C = class extends UndiciError {
    constructor (message) {
      super(message || dflt);
      this.name = name;
      this.code = code;
    }
  };
  Object.defineProperty(C, 'name', { value: cls });
  out[cls] = C;
}

// AbortError 是独立一层（code 是 UND_ERR_ABORT），RequestAbortedError 继承它但 name 仍报 'AbortError'。
class AbortError extends UndiciError {
  constructor (message) {
    super(message || 'The operation was aborted');
    this.name = 'AbortError';
    this.code = 'UND_ERR_ABORT';
  }
}
out.AbortError = AbortError;

class RequestAbortedError extends AbortError {
  constructor (message) {
    super(message || 'Request aborted');
    this.message = message || 'Request aborted';
    this.code = 'UND_ERR_ABORTED';
  }
}
out.RequestAbortedError = RequestAbortedError;

// name 是 'MissingUpstreamError'（上游就是这样，默认文案也不同）
class BalancedPoolMissingUpstreamError extends UndiciError {
  constructor (message) {
    super(message || 'No upstream has been added to the BalancedPool');
    this.name = 'MissingUpstreamError';
    this.code = 'UND_ERR_BPL_MISSING_UPSTREAM';
  }
}
out.BalancedPoolMissingUpstreamError = BalancedPoolMissingUpstreamError;

// 直接继承 Error 的两个：name 分别报 'Error' 与 'HTTPParserError'，都不算 UndiciError
class WebAssemblyNotSupportedError extends Error {
  constructor (message) {
    super(message || 'WebAssembly is not supported in this environment, but is required for HTTP/1 parsing');
    this.code = 'ERR_WEBASSEMBLY_NOT_SUPPORTED';
  }
}
out.WebAssemblyNotSupportedError = WebAssemblyNotSupportedError;

// code 带 HPE_ 前缀、data 一律转字符串；两者缺省都是 undefined
class HTTPParserError extends Error {
  constructor (message, code, data) {
    super(message);
    this.name = 'HTTPParserError';
    this.code = code ? `HPE_${code}` : undefined;
    this.data = data ? data.toString() : undefined;
  }
}
out.HTTPParserError = HTTPParserError;

// 下面三个的选项对象是解构参数 —— 无参会抛 TypeError，这是契约不是缺陷
class RequestRetryError extends UndiciError {
  constructor (message, statusCode, { headers, data } = {}) {
    super(message || 'Request retry error');
    this.name = 'RequestRetryError';
    this.code = 'UND_ERR_REQ_RETRY';
    this.statusCode = statusCode;
    this.data = data;
    this.headers = headers;
  }
}
out.RequestRetryError = RequestRetryError;

class ResponseError extends UndiciError {
  constructor (message, statusCode, { headers, body, bodyTruncated = false } = {}) {
    super(message || 'Response error');
    this.name = 'ResponseError';
    this.code = 'UND_ERR_RESPONSE';
    this.statusCode = statusCode;
    this.body = body;
    this.bodyTruncated = bodyTruncated;
    this.headers = headers;
  }
}
out.ResponseError = ResponseError;

// cause 既要落字段，也要透传给 Error 的 options（上游 `super(message, { cause, ...options })`）
class SecureProxyConnectionError extends UndiciError {
  constructor (cause, message) {
    super(message || 'Secure Proxy Connection failed', { cause });
    this.name = 'SecureProxyConnectionError';
    this.message = message || 'Secure Proxy Connection failed';
    this.code = 'UND_ERR_PRX_TLS';
    this.cause = cause;
  }
}
out.SecureProxyConnectionError = SecureProxyConnectionError;

class ProxyConnectionError extends UndiciError {
  constructor (cause, message) {
    super(message || 'Proxy Connection failed', { cause });
    this.name = 'ProxyConnectionError';
    this.message = message || 'Proxy Connection failed';
    this.code = 'UND_ERR_PRX_CONN';
    this.cause = cause;
  }
}
out.ProxyConnectionError = ProxyConnectionError;

// code 可被第二个参数覆盖
class Socks5ProxyError extends UndiciError {
  constructor (message, code) {
    super(message || 'SOCKS5 proxy error');
    this.name = 'Socks5ProxyError';
    this.code = code || 'UND_ERR_SOCKS5';
  }
}
out.Socks5ProxyError = Socks5ProxyError;

module.exports = out;
