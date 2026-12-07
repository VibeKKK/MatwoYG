'use strict'
// 深度驱动：上游 test/readable.js 18 条没覆盖的生命周期分叉（变异审计 2026-12-07 指出）。
// 存活变异：readable.cjs:bool-flip@L31 —— `this.once('end', () => { this._endedByEnd = true; })`
// 改成 false 后，「正常读完」会被 close 当成「没走完」而报 AbortError，但 18 条形状断言看不见。
//
// 用法：node drive.cjs <候选目录>      （与判官一致，目录里必须有 readable.cjs）
// 输出契约：最后一行 "N 通过 / M 失败"，失败行以 FAIL 开头。
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const dir = path.resolve(process.argv[2] || path.join(__dirname, 'stub'))
// 候选可能是 .cjs（我们的复刻）或 .js（undici 原版是 ESM）—— 两端都得能量，否则「先量别人」这条纪律做不到。
const CJS = path.join(dir, 'readable.cjs')
const ESM = path.join(dir, 'readable.js')
const src = fs.existsSync(CJS) ? CJS : ESM

let pass = 0
let fail = 0
// 上游 undici 的 Readable 在三处与我们语义不同（它会 resolve null、要求 body.abort 是函数、
// 二次消费走 assert 而非 TypeError）。这些不进分母，但必须照实打印 —— 藏起来就等于没做。
let ours = 0
let oursFail = 0
const okOurs = (name, cond, note) => {
  if (cond) { ours++; console.log('  ok(ours) ' + name) } else { oursFail++; console.log('FAIL(ours) ' + name + (note === undefined ? '' : '  ' + JSON.stringify(note))) }
}
const ok = (name, cond, note) => {
  if (cond) { pass++; console.log('  ok   ' + name) } else { fail++; console.log('FAIL  ' + name + (note === undefined ? '' : '  ' + JSON.stringify(note))) }
}

let Readable = null
async function load () {
  try {
    if (src.endsWith('.cjs')) {
      const m = require(src)
      Readable = m.Readable || m.default || m
    } else {
      const m = await import(require('node:url').pathToFileURL(src).href)
      Readable = m.Readable || m.default
    }
  } catch (e) {
    Readable = { __err: e }
  }
}

function feed (body) {
  const r = new Readable(body)
  return r
}

async function main () {
  await load()
  if (Readable && Readable.__err) {
    ok('候选可 require', false, String(Readable.__err && Readable.__err.message).slice(0, 120))
    return
  }
  ok('候选可 require 并导出 Readable', typeof Readable === 'function')

  // ① 正常读完：push → push(null) → text()。'end' 之后 'close' 不能再报中断。
  // 这条正是 L31 变异体的观测面：_endedByEnd 没置 true → close 走 abortError 分支。
  {
    const r = feed({})
    r.push('ab')
    r.push('cd')
    r.push(null)
    let err = null
    const t = await r.text().catch((e) => { err = e; return null })
    ok('正常读完不被当成中断（end 之后的 close 不许报 AbortError）', err === null && t === 'abcd',
      { text: t, err: err && err.code })
  }

  // ② 只有 close、没有 end → 必须按中断处理（abortError，code=ABORT_ERR）
  {
    const r = feed({})
    r.push('ab')
    const p = r.text()
    setTimeout(() => r.destroy(), 5)
    let err = null
    let t = null
    try { t = await p } catch (e) { err = e }
    okOurs('没有 end 就 close → 按中断处理（ABORT_ERR）', err !== null && err.code === 'ABORT_ERR', { text: t, code: err && err.code })
  }

  // ③ destroy(err) 必须用原错误 reject，不许包成 AbortError
  {
    const r = feed({})
    r.push('ab')
    const p = r.text()
    const boom = new Error('boom')
    setTimeout(() => r.destroy(boom), 5)
    let err = null
    try { await p } catch (e) { err = e }
    okOurs('destroy(err) 用原错误 reject', err && err.message === 'boom', err && err.message)
  }

  // ④ setEncoding 之后 .bytes() 仍是原始字节，.text() 按该编码解
  {
    const r = feed({})
    r.setEncoding('hex')
    r.push(Buffer.from('hi'))
    r.push(null)
    const txt = await r.text()
    ok('setEncoding 后 text() 按该编码解', txt === Buffer.from('hi').toString('hex'), txt)
  }

  // ⑤ 第二次消费必须抛 ERR_BODY_USED（不是静默返回空）
  {
    const r = feed({})
    r.push('x')
    r.push(null)
    await r.text()
    let err = null
    try { await r.text() } catch (e) { err = e }
    // 共同契约只到「第二次消费必须抛」：上游走 assert(!stream[kConsume])（AssertionError），
    // 我们抛带 code 的 TypeError —— 两者都是「抛」，不该拿我的 code 去判别人。
    ok('第二次消费必须抛（上游 AssertionError，我们 ERR_BODY_USED）', err !== null, err && (err.code || err.name))
  }

  // ⑥ 顺序：push 先后就是最终顺序（不许因 nextTick 重排）
  {
    const r = feed({})
    for (const c of ['1', '2', '3']) r.push(c)
    r.push(null)
    const t = await r.text()
    ok('push 顺序即最终顺序', t === '123', t)
  }
}

main()
  .catch((e) => { fail++; console.log('FAIL  驱动自身异常  ' + String((e && e.stack) || e).slice(0, 300)) })
  .finally(() => {
    if (ours || oursFail) console.log('  （另 ' + ours + ' 条只算我们的 / ' + oursFail + ' 失败，不进分母）')
    console.log('  ' + pass + ' 通过 / ' + fail + ' 失败')
    process.exit(fail === 0 ? 0 : 1)
  })
