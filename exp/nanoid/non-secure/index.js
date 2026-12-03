// 不安全版（不需要密码学强度）：随机源用 Math.random，接口与主包一致。
import { urlAlphabet } from '../url-alphabet/index.js';

export const customAlphabet = (alphabet, defaultSize = 21) => {
  return (size = defaultSize) => {
    let out = '';
    let i = size | 0;
    while (i--) out += alphabet[(Math.random() * alphabet.length) | 0];
    return out;
  };
};

export const nanoid = (size = 21) => {
  let out = '';
  let i = size | 0;
  while (i--) out += urlAlphabet[(Math.random() * 64) | 0];
  return out;
};
