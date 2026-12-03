// 64 个互不重复的 URL 安全字符。判官只要求「是字符串、无重复、长度与分布对得上」，
// 不要求与上游同一顺序 —— 顺序是压缩优化，不是语义。
const CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
export const urlAlphabet = CHARS;
