// 假 client 驱动：给「必须真起服务器才能测」的 dispatcher 类模块，造一个不联网的判官形态。
// 用法（库）：driveDispatch({ Agent, agentOpts, request, expect })
// 用法（自检）：node lib/client-driver.mjs --selftest
// 返回 { ok, got, problems[] } —— problems 为空才算通过，绝不把「跑不起来」写成 0 分。
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DRIVER_CONTRACT = 'atwo-client-driver/1';

export function driveDispatch ({ Agent, agentOpts = {}, request = {}, expect = {} }) {
  const problems = [];
  let got = null;
  let injected = null;

  const fake = {
    origin: 'http://proxy.local',
    dispatch (opts) { got = opts; return true; },
    close () {}, destroy () {},
  };

  const opts = {
    ...agentOpts,
    clientFactory: (origin, o) => { injected = o; return fake; },
  };

  let agent;
  try {
    agent = new Agent(opts);
  } catch (err) {
    return { ok: false, got: null, problems: [`构造失败：${err && err.message}`] };
  }

  try {
    agent.dispatch({ origin: 'http://target.local', path: '/p', method: 'GET', headers: [], ...request }, null);
  } catch (err) {
    return { ok: false, got: null, problems: [`dispatch 抛错：${err && err.message}`] };
  }

  if (!got) return { ok: false, got: null, problems: ['client.dispatch 没被调用（转发放错了地方？）'] };
  if (typeof injected?.connect !== 'function') problems.push('clientFactory 的 connect 不是函数');

  const flat = Array.isArray(got.headers) ? got.headers : Object.entries(got.headers || {}).flat();
  const pick = (name) => {
    const i = flat.findIndex((x) => String(x).toLowerCase() === name);
    return i < 0 ? undefined : flat[i + 1];
  };

  for (const [name, want] of Object.entries(expect)) {
    const has = pick(name);
    if (String(has) !== String(want)) problems.push(`header ${name} 期望 ${want}，实得 ${has}`);
  }

  if (got.origin !== (request.origin || 'http://target.local')) problems.push(`origin 被改写成了 ${got.origin}`);
  if (got.path !== (request.path || '/p')) problems.push(`path 被改写成了 ${got.path}`);

  return { ok: problems.length === 0, got: { origin: got.origin, path: got.path, headers: flat }, problems };
}

export function formatDrive (r) {
  if (r.ok) return '✓ 驱动验证通过（假 client，不联网）';
  return ['✗ 驱动验证未通过：', ...r.problems.map((p) => '  · ' + p)].join('\n');
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain && process.argv.includes('--selftest')) {
  // 自检不依赖任何靶子实现（靶子往往只能在沙箱里加载）：用最小假 Agent 证明驱动本身是对的。
  class FakeAgent {
    constructor ({ uri, token, headers, clientFactory }) {
      Object.assign(this, { uri, token, headers, clientFactory });
      this.client = clientFactory('http://proxy.local', { connect: () => {} });
    }

    dispatch (opts) {
      const h = Array.isArray(opts.headers) ? opts.headers.slice() : Object.entries(opts.headers || {}).flat();
      const set = (n, v) => { for (let i = 0; i < h.length; i += 2) if (String(h[i]).toLowerCase() === n) { h[i + 1] = v; return; } h.push(n, v); };
      set('host', this.uri.replace(/^https?:\/\//, ''));
      if (this.token) set('proxy-authorization', 'Bearer ' + this.token);
      for (const k of Object.keys(this.headers || {})) set(k, this.headers[k]);
      return this.client.dispatch({ ...opts, headers: h }, null);
    }
  }
  const Agent = FakeAgent;
  const r = driveDispatch({
    Agent,
    agentOpts: { uri: 'http://127.0.0.1:9999', token: 'T', headers: { 'x-extra': '1' } },
    expect: { host: '127.0.0.1:9999', 'proxy-authorization': 'Bearer T', 'x-extra': '1' },
  });
  console.log(formatDrive(r));
  process.exit(r.ok ? 0 : 4);
}
