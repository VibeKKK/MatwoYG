'use strict'

// 自造尺子（source: self）：上游 test/retry-handler.js 1916 行全部依赖真服务器 / tspl / fake-timers，
// 在本沙箱不可运行，因此这里的 16 条断言直接钉「重试策略的可观测行为」。
// 纪律：先在本实现上跑绿，再拿空壳跑（必须 0 分）；空壳拿分就说明断言太弱。
const path = require('node:path')

const CASES = []
function check (name, fn) { CASES.push({ name, fn }) }

let mod
function load (candFile) {
  // 每次重新 require，避免上一轮把缓存里的类带进来
  delete require.cache[require.resolve(candFile)]
  mod = require(candFile)
  return mod
}

function makeHandler (log) {
  return {
    onRequestStart () { log.push('reqStart') },
    onResponseStart (c, status, headers) { log.push('start:' + status); this._h = headers },
    onResponseData (c, chunk) { log.push('data:' + String(chunk)) },
    onResponseEnd () { log.push('end') },
    onResponseError (c, err) { log.push('err:' + (err && err.code)) },
  }
}

// 驱动一次「第 n 次尝试的回包」：把 handler 的状态机推一遍
function attempt (rh, spec) {
  if (spec.status) {
    rh.onResponseStart(null, spec.status, spec.headers || {}, 'X')
    if (spec.body) rh.onResponseData(null, spec.body)
    rh.onResponseEnd(null, [])
  } else {
    const e = new Error(spec.code || 'boom')
    if (spec.code) e.code = spec.code
    rh.onResponseError(null, e)
  }
}

check('导出 RetryHandler 类且可 new', () => {
  const { RetryHandler } = load(process.env.RETRY_CAND || '')
  if (typeof RetryHandler !== 'function') throw new Error('没导出 RetryHandler')
  const h = new RetryHandler(makeHandler([]), {})
  if (!h || typeof h.onResponseStart !== 'function') throw new Error('实例缺 onResponseStart')
})

check('200 直接透传（start + end 各一次，不重发）', () => {
  const { RetryHandler } = mod
  const log = []
  let dispatched = 0
  const rh = new RetryHandler(makeHandler(log), { dispatch: () => { dispatched++ } })
  attempt(rh, { status: 200, body: 'hi' })
  if (dispatched !== 0) throw new Error('不该重发，实得 ' + dispatched)
  if (log.join(',') !== 'start:200,data:hi,end') throw new Error('透传序列不对：' + log.join(','))
})

check('500 会重发，maxRetries=2 时恰好重发 2 次', async () => {
  const { RetryHandler } = mod
  const log = []
  let dispatched = 0
  const rh = new RetryHandler(makeHandler(log), {
    maxRetries: 2, minTimeout: 1, maxTimeout: 5, dispatch: () => { dispatched++ },
  })
  for (let i = 0; i < 3; i++) attempt(rh, { status: 500 })
  await new Promise((r) => setTimeout(r, 40))
  if (dispatched !== 2) throw new Error('应重发 2 次，实得 ' + dispatched)
  rh.destroy()
})

check('重试用尽后把错误交给下游（不许静默成功）', async () => {
  const { RetryHandler } = mod
  const log = []
  let dispatched = 0
  const rh = new RetryHandler(makeHandler(log), {
    maxRetries: 1, minTimeout: 1, maxTimeout: 5, dispatch: () => { dispatched++ },
  })
  attempt(rh, { status: 503 })
  attempt(rh, { status: 503 })
  await new Promise((r) => setTimeout(r, 30))
  if (dispatched !== 1) throw new Error('应重发 1 次，实得 ' + dispatched)
  if (!log.some((x) => x === 'err:UND_ERR_REQ_RETRY')) throw new Error('用尽后没报错：' + log.join(','))
  rh.destroy()
})

check('statusCodes 不含该码则不重试', () => {
  const { RetryHandler } = mod
  const log = []
  let dispatched = 0
  const rh = new RetryHandler(makeHandler(log), {
    statusCodes: [503], minTimeout: 1, dispatch: () => { dispatched++ },
  })
  attempt(rh, { status: 500 })
  if (dispatched !== 0) throw new Error('500 不在白名单却重发了')
  if (log.join(',') !== 'start:500,end') throw new Error('应按普通响应透传：' + log.join(','))
})

check('POST 默认不重试（非幂等方法）', () => {
  const { RetryHandler } = mod
  let dispatched = 0
  const rh = new RetryHandler(makeHandler([]), { method: 'POST', minTimeout: 1, dispatch: () => { dispatched++ } })
  attempt(rh, { status: 503 })
  if (dispatched !== 0) throw new Error('POST 不该重试')
})

check('methods 显式含 POST 时重试', async () => {
  const { RetryHandler } = mod
  let dispatched = 0
  const rh = new RetryHandler(makeHandler([]), {
    method: 'POST', methods: ['POST'], minTimeout: 1, maxTimeout: 5, dispatch: () => { dispatched++ },
  })
  attempt(rh, { status: 503 })
  await new Promise((r) => setTimeout(r, 25))
  if (dispatched !== 1) throw new Error('应重发 1 次，实得 ' + dispatched)
  rh.destroy()
})

check('errorCodes 内的 ECONNRESET 会重试', async () => {
  const { RetryHandler } = mod
  let dispatched = 0
  const rh = new RetryHandler(makeHandler([]), { minTimeout: 1, maxTimeout: 5, dispatch: () => { dispatched++ } })
  attempt(rh, { code: 'ECONNRESET' })
  await new Promise((r) => setTimeout(r, 25))
  if (dispatched !== 1) throw new Error('应重发 1 次，实得 ' + dispatched)
  rh.destroy()
})

check('白名单外的错误码不重试，直接报下游', () => {
  const { RetryHandler } = mod
  const log = []
  let dispatched = 0
  const rh = new RetryHandler(makeHandler(log), { minTimeout: 1, dispatch: () => { dispatched++ } })
  attempt(rh, { code: 'EFOO' })
  if (dispatched !== 0) throw new Error('EFOO 不该重试')
  if (!log.some((x) => x === 'err:EFOO')) throw new Error('应把原错误交给下游：' + log.join(','))
})

check('retry-after: 0 表示立即重试（不等退避）', async () => {
  const { RetryHandler } = mod
  let dispatched = 0
  const seen = []
  const rh = new RetryHandler(makeHandler([]), {
    minTimeout: 5000, maxTimeout: 5000, dispatch: () => { dispatched++ },
    onRetry: (e, ctx) => seen.push(ctx.delay),
  })
  const t0 = Date.now()
  attempt(rh, { status: 503, headers: { 'retry-after': '0' } })
  await new Promise((r) => setTimeout(r, 30))
  const dt = Date.now() - t0
  if (dispatched !== 1) throw new Error('应立即重发，实得 ' + dispatched)
  if (seen[0] !== 0) throw new Error('delay 应为 0，实得 ' + seen[0])
  if (dt > 60) throw new Error('不该等 minTimeout，实耗 ' + dt + 'ms')
  rh.destroy()
})

check('retry-after 秒数被 maxTimeout 截断', async () => {
  const { RetryHandler } = mod
  const seen = []
  const rh = new RetryHandler(makeHandler([]), {
    maxTimeout: 40, dispatch: () => {}, onRetry: (e, ctx) => seen.push(ctx.delay),
  })
  attempt(rh, { status: 503, headers: { 'retry-after': '2' } })
  await new Promise((r) => setTimeout(r, 60))
  if (seen[0] !== 40) throw new Error('应被截到 40ms，实得 ' + seen[0])
  rh.destroy()
})

check('retryAfter:false 时忽略响应头，走指数退避', async () => {
  const { RetryHandler } = mod
  const seen = []
  const rh = new RetryHandler(makeHandler([]), {
    retryAfter: false, minTimeout: 3, timeoutFactor: 2, maxTimeout: 100,
    dispatch: () => {}, onRetry: (e, ctx) => seen.push(ctx.delay),
  })
  attempt(rh, { status: 503, headers: { 'retry-after': '0' } })
  await new Promise((r) => setTimeout(r, 20))
  if (seen[0] !== 3) throw new Error('应按 minTimeout=3，实得 ' + seen[0])
  rh.destroy()
})

check('指数退避按 factor 增长并被 maxTimeout 截断', async () => {
  const { RetryHandler } = mod
  const seen = []
  const rh = new RetryHandler(makeHandler([]), {
    minTimeout: 2, timeoutFactor: 3, maxTimeout: 10, maxRetries: 4,
    dispatch: () => {}, onRetry: (e, ctx) => seen.push(ctx.delay),
  })
  attempt(rh, { status: 500 })   // 2
  await new Promise((r) => setTimeout(r, 6))
  attempt(rh, { status: 500 })   // 6
  await new Promise((r) => setTimeout(r, 12))
  attempt(rh, { status: 500 })   // 18 → 截到 10
  await new Promise((r) => setTimeout(r, 20))
  if (seen.join(',') !== '2,6,10') throw new Error('退避序列应为 2,6,10，实得 ' + seen.join(','))
  rh.destroy()
})

check('onRetry 的 retryCount 从 1 递增', async () => {
  const { RetryHandler } = mod
  const counts = []
  const rh = new RetryHandler(makeHandler([]), {
    minTimeout: 1, maxTimeout: 3, maxRetries: 3,
    dispatch: () => {}, onRetry: (e, ctx) => counts.push(ctx.retryCount),
  })
  attempt(rh, { status: 500 })
  await new Promise((r) => setTimeout(r, 10))
  attempt(rh, { status: 500 })
  await new Promise((r) => setTimeout(r, 10))
  if (counts.join(',') !== '1,2') throw new Error('应为 1,2，实得 ' + counts.join(','))
  rh.destroy()
})

check('成功一次后计数复位（重试预算是每次请求的，不是全局）', async () => {
  const { RetryHandler } = mod
  const counts = []
  const rh = new RetryHandler(makeHandler([]), {
    minTimeout: 1, maxTimeout: 3, maxRetries: 2,
    dispatch: () => {}, onRetry: (e, ctx) => counts.push(ctx.retryCount),
  })
  attempt(rh, { status: 500 })
  await new Promise((r) => setTimeout(r, 10))
  attempt(rh, { status: 200 })   // 成功 → 复位
  rh.retryCount = 0
  attempt(rh, { status: 500 })
  await new Promise((r) => setTimeout(r, 10))
  if (counts.join(',') !== '1,1') throw new Error('复位后应从 1 重数，实得 ' + counts.join(','))
  rh.destroy()
})

check('没有 dispatch 时报错而不是假装重试了', async () => {
  const { RetryHandler } = mod
  const log = []
  const rh = new RetryHandler(makeHandler(log), { minTimeout: 1, maxTimeout: 3 })
  attempt(rh, { status: 503 })
  await new Promise((r) => setTimeout(r, 15))
  if (!log.some((x) => x === 'err:UND_ERR_REQ_RETRY')) throw new Error('应报 UND_ERR_REQ_RETRY：' + log.join(','))
  rh.destroy()
})

async function run (candFile) {
  process.env.RETRY_CAND = path.resolve(candFile)
  const fails = []
  let passed = 0
  for (const c of CASES) {
    try {
      load(process.env.RETRY_CAND)
      await c.fn()
      passed += 1
    } catch (e) {
      fails.push(c.name + ' :: ' + (e && e.message ? e.message : String(e)))
    }
  }
  const out = { tests: CASES.length, passed, failed: CASES.length - passed, failNames: fails }
  process.stdout.write(JSON.stringify(out) + '\n')
  return out
}

if (require.main === module) {
  const cand = process.argv[2]
  if (!cand) {
    process.stdout.write(JSON.stringify({ tests: CASES.length, passed: 0, failed: CASES.length, failNames: ['缺候选参数'] }) + '\n')
    process.exit(2)
  }
  run(cand).then((o) => process.exit(o.failed === 0 ? 0 : 1))
    .catch((e) => {
      process.stdout.write(JSON.stringify({ tests: CASES.length, passed: 0, failed: CASES.length, failNames: ['驱动异常：' + e.message] }) + '\n')
      process.exit(1)
    })
}

module.exports = { run, CASES }
