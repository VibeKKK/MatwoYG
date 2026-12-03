'use strict';
// undici lib/core/util.js 的可判子集。CJS：上游测试用 require。
const { InvalidArgumentError } = require('./errors');

function isBlobLike (object) {
  return object instanceof Blob;
}

function isHttpOrHttpsPrefixed (value) {
  return (
    value != null &&
    value[0] === 'h' && value[1] === 't' && value[2] === 't' && value[3] === 'p' &&
    (value[4] === ':' || (value[4] === 's' && value[5] === ':'))
  );
}

function pathHasQueryOrFragment (url) {
  return url.includes('?') || url.includes('#');
}

function isValidPort (port) {
  const value = parseInt(port, 10);
  return value === Number(port) && value >= 0 && value <= 65535;
}

function parseURL (url) {
  if (typeof url === 'string') {
    url = new URL(url);
    if (!isHttpOrHttpsPrefixed(url.origin || url.protocol)) {
      throw new InvalidArgumentError('Invalid URL protocol: the URL must start with `http:` or `https:`.');
    }
    return url;
  }

  if (!url || typeof url !== 'object') {
    throw new InvalidArgumentError('Invalid URL: The URL argument must be a non-null object.');
  }

  if (!(url instanceof URL)) {
    if (url.port != null && url.port !== '' && isValidPort(url.port) === false) {
      throw new InvalidArgumentError('Invalid URL: port must be a valid integer or a string representation of an integer.');
    }
    if (url.path != null && typeof url.path !== 'string') {
      throw new InvalidArgumentError('Invalid URL path: the path must be a string or null/undefined.');
    }
    if (url.pathname != null && typeof url.pathname !== 'string') {
      throw new InvalidArgumentError('Invalid URL pathname: the pathname must be a string or null/undefined.');
    }
    if (url.hostname != null && typeof url.hostname !== 'string') {
      throw new InvalidArgumentError('Invalid URL hostname: the hostname must be a string or null/undefined.');
    }
    if (url.origin != null && typeof url.origin !== 'string') {
      throw new InvalidArgumentError('Invalid URL origin: the origin must be a string or null/undefined.');
    }
    if (!isHttpOrHttpsPrefixed(url.origin || url.protocol)) {
      throw new InvalidArgumentError('Invalid URL protocol: the URL must start with `http:` or `https:`.');
    }

    const port = url.port != null ? url.port : (url.protocol === 'https:' ? 443 : 80);
    let origin = url.origin != null ? url.origin : `${url.protocol || ''}//${url.hostname || ''}:${port}`;
    let path = url.path != null ? url.path : `${url.pathname || ''}${url.search || ''}`;

    if (origin[origin.length - 1] === '/') origin = origin.slice(0, origin.length - 1);
    if (path && path[0] !== '/') path = `/${path}`;
    return new URL(`${origin}${path}`);
  }

  if (!isHttpOrHttpsPrefixed(url.origin || url.protocol)) {
    throw new InvalidArgumentError('Invalid URL protocol: the URL must start with `http:` or `https:`.');
  }
  return url;
}

const NOT_DONE = (n) => () => { throw new Error('not implemented: ' + n); };
const kEnumerableProperty = Object.create(null);
const NAMES = ['isDisturbed','parseOrigin','getServerName','isStream','isIterable','hasSafeIterator','isAsyncIterable','isDestroyed','headerNameToString','bufferToLowerCasedHeaderName','addListener','removeAllListeners','errorRequest','parseRawHeaders','toRawHeaders','encodeRawHeaders','parseHeaders','setHeader','parseKeepAliveTimeout','destroy','bodyLength','deepClone','isBuffer','assertRequestHandler','getSocketInfo','isFormDataLike'];
const mod = { kEnumerableProperty, isBlobLike, parseURL, pathHasQueryOrFragment, isHttpOrHttpsPrefixed, isValidPort };
for (const n of NAMES) mod[n] = NOT_DONE(n);
module.exports = mod;
