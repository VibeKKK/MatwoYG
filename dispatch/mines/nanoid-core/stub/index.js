// 空壳：只让 import 不报错，语义全无。
import { urlAlphabet } from './url-alphabet/index.js';
export { urlAlphabet };
export function random(bytes) { return new Uint8Array(bytes | 0); }
export function customRandom() { return () => ''; }
export function customAlphabet() { return () => ''; }
export function nanoid() { return ''; }
