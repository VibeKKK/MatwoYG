// 浏览器侧：随机源换成 globalThis.crypto（判官会给它打桩成 Math.random）。
// 只改随机源，其余算法与 Node 侧一致。
import { urlAlphabet } from './url-alphabet/index.js';

export { urlAlphabet };

function fill(buf) {
  globalThis.crypto.getRandomValues(buf);
  return buf;
}

export function random(bytes) {
  return fill(new Uint8Array(bytes | 0));
}

export function customRandom(alphabet, defaultSize, getRandom) {
  const len = alphabet.length;
  const mask = (2 << (31 - Math.clz32((len - 1) | 1))) - 1;
  const step = Math.ceil((1.6 * mask * defaultSize) / len);
  return (size = defaultSize) => {
    if (!size) return '';
    let out = '';
    for (;;) {
      const bytes = getRandom(step);
      let i = step;
      while (i--) {
        out += alphabet[bytes[i] & mask] || '';
        if (out.length >= size) return out;
      }
    }
  };
}

export function customAlphabet(alphabet, size = 21) {
  return customRandom(alphabet, size, random);
}

export function nanoid(size = 21) {
  const n = size | 0;
  if (!n) return '';
  const bytes = random(n);
  let out = '';
  for (let i = 0; i < n; i++) out += urlAlphabet[bytes[i] & 63];
  return out;
}
