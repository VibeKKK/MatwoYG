'use strict'
// 从上游 test.js 的 4 条断言反推：路径既可是 'a.b.c' 也可是 ['a','b','c']；
// 中途遇到 falsy 就当断掉（obj 为 undefined 也不许抛）；末尾值是 undefined 才用默认值（null/false/0 都算有值）；
// 只有 key 本身是 undefined 才抛（测试用 assert.throws 钉这一条）。
function dlv (obj, key, def) {
  if (key === undefined || key === null) {
    throw new TypeError('key 不能是 undefined')
  }
  const parts = typeof key === 'string' ? key.split('.') : key
  let cur = obj
  for (let i = 0; i < parts.length; i++) {
    cur = cur ? cur[parts[i]] : undefined
  }
  return cur === undefined ? def : cur
}

module.exports = dlv
