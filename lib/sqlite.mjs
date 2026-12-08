/**
 * node:sqlite 的软引用。
 *
 * 为什么不能直接 import：node:sqlite 是 Node 22.5 才有的内置模块，Node 20 上
 * 静态 import 会让整个入口在「链接阶段」就崩 —— 表现是连 `atwo state` 都跑不起来，
 * 报 ERR_UNKNOWN_BUILTIN_MODULE: No such built-in module: node:sqlite。
 * 2026-11-19 那次 CI 红（Node 20 作业卡在结构闸门第一步）就是这个原因。
 *
 * 图事实、受影响测试这些能力本来就把 sqlite 当加速器而不是硬依赖（读不到就退回
 * 正则/不跑），所以这里只做一件事：拿得到就给 DatabaseSync，拿不到就抛一个带
 * 人话理由的错，让调用方原有的 try/catch 降级。
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

let Ctor = null;
let why = '';
try {
  ({ DatabaseSync: Ctor } = require('node:sqlite'));
} catch {
  why = '这个 Node（v' + process.versions.node + '）没有 node:sqlite，图事实要用 Node ≥ 22.5';
}

/** 运行中的 Node 到底有没有 node:sqlite。 */
export const hasSqlite = !!Ctor;

/** 拿不到时的理由（拿到时是空串），给界面直接显示。 */
export const sqliteWhy = why;

/**
 * 打开一个库（opts 原样传给 DatabaseSync，{ readOnly: true } 是只读）。
 * 没有 sqlite 就抛 code='atw-no-sqlite' 的错，让调用方的 try/catch 降级。
 */
export function openSqlite(file, opts = {}) {
  if (!Ctor) {
    const e = new Error(why);
    e.code = 'atw-no-sqlite';
    throw e;
  }
  return new Ctor(file, opts);
}
