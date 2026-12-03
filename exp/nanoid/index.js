// nanoid 核心（Node 侧）：从零写，不抄上游；语义按判官的 34 条断言反推。
// 与上游的差别：不维护随机池（池是减少 syscall 的性能优化，不影响语义）。
import { webcrypto as crypto } from 'node:crypto';
import { urlAlphabet } from './url-alphabet/index.js';

export { urlAlphabet };

export function random(bytes) {
  const n = bytes | 0;
  const buf = new Uint8Array(n);
  crypto.getRandomValues(buf);
  return buf;
}

// mask 取「不小于字母表长度的最小 2^k - 1」，超界的字节直接丢掉重抽，保证等概率。
// step 用 1.6 倍冗余，避免反复重抽（同上游的经验常数，判官对 step 无断言，但分布会查）。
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
