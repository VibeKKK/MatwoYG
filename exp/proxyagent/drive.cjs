const PA = require('./lib/dispatcher/proxy-agent.js')
const Agent = PA.ProxyAgent || PA
let got = null
const fake = { origin: 'http://proxy.local', dispatch (o, h) { got = o; return true }, close () {}, destroy () {} }
let injected = null
const a = new Agent({ uri: 'http://127.0.0.1:9999', token: 'T', headers: { 'x-extra': '1' }, clientFactory: (origin, opts) => { injected = opts; return fake } })
a.dispatch({ origin: 'http://target.local', path: '/p', method: 'GET', headers: ['a', 'b'] }, null)
const flat = got.headers
const idx = (n) => flat.findIndex((x) => String(x).toLowerCase() === n)
console.log(JSON.stringify({
  connectInjected: typeof injected.connect === 'function',
  hostRewritten: flat[idx('host') + 1],
  auth: flat[idx('proxy-authorization') + 1],
  extra: flat[idx('x-extra') + 1],
  originKept: got.origin,
  pathKept: got.path
}))
