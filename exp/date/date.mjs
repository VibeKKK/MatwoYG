// ESM 门面：实现本体是 date.cjs（判官把它当 CJS 放进 lib/util/date.js 跑）。
// 有这一层的理由：判官/驱动要按扩展名决定怎么加载，而 MSYS 时代我们曾把 CJS 写成 .mjs
// 导致「ESM 里 module is not defined」——现在两种入口都成立。
import m from './date.cjs'

export const parseHttpDate = m.parseHttpDate
export default m.parseHttpDate
