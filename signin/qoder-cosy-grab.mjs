// signin/qoder-cosy-grab.mjs —— 从正在运行的 Qoder CN 里抓一组 cosy-* 机器头，落盘给 provider 用。
//
// 为什么要抓而不是算：这七个头由阿里 COSY 客户端安全 SDK 生成，machinecode / machinetype 不是
// machine-id 的简单 hash（md5/sha1/sha256 都试过，全不中），machinetoken 还要服务端签发。
// 所以只能在客户端真的发过一次请求之后，把那一组头留档。换机器、重装、换账号都要重抓。
//
// 用法：
//   1) 打开 Qoder CN，点左下角头像 →「权益中心」（让 iframe 起来）
//   2) node signin/qoder-cosy-grab.mjs
//   3) 成功会写 %APPDATA%/qoder-signin-cosy.json
//
// 如果 Qoder 没开调试端口（/json/list 连不上），先关掉它，再用这条起：
//   Qoder CN.exe --remote-debugging-port=9224
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const PORT = Number(process.env.QODER_CDP_PORT || 9224);
const OUT = path.join(process.env.APPDATA || '', 'qoder-signin-cosy.json');
const WANT = ['cosy-machinecode', 'cosy-machinetype', 'cosy-machineid', 'cosy-machinetoken', 'cosy-machineos', 'cosy-clienttype', 'cosy-version', 'bx-v'];

function fail(msg) { console.error('抓取失败：' + msg); process.exit(2); }

async function listTargets() {
  try {
    const r = await fetch('http://127.0.0.1:' + PORT + '/json/list');
    return await r.json();
  } catch (e) {
    fail('连不上 127.0.0.1:' + PORT + ' —— Qoder 没开调试端口。先退出 Qoder，再用 `Qoder CN.exe --remote-debugging-port=' + PORT + '` 启动。');
  }
}

const targets = await listTargets();
const frame = targets.find((t) => String(t.url || '').includes('activity-iframe'));
if (!frame) {
  fail('没找到权益中心 iframe。打开 Qoder CN → 点左下角头像 →「权益中心」，等页面出来再跑一次。当前 target：' + targets.map((t) => t.type + ':' + String(t.url).slice(0, 60)).join(' | '));
}

const ws = new WebSocket(frame.webSocketDebuggerUrl);
let id = 0;
const pend = new Map();
const seen = [];

function call(method, params) {
  return new Promise((res, rej) => {
    const mid = ++id;
    pend.set(mid, { res, rej });
    ws.send(JSON.stringify({ id: mid, method, params: params || {} }));
    setTimeout(() => { if (pend.has(mid)) { pend.delete(mid); rej(new Error('超时 ' + method)); } }, 20000);
  });
}

ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { const p = pend.get(m.id); pend.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); return; }
  if (m.method === 'Network.requestWillBeSentExtraInfo') {
    const h = m.params.headers || {};
    if (h['cosy-machinetoken']) seen.push(h);
  }
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

ws.onopen = async () => {
  try {
    await call('Network.enable');
    await call('Runtime.evaluate', { expression: "fetch('/sash/api/v1/me/campaigns', { credentials: 'include' }).then(r => r.status)", returnByValue: true });
    await sleep(2500);
    if (!seen.length) fail('这次请求没带 cosy-machinetoken —— 权益中心页面可能还没登录，先在 Qoder 里正常打开一次权益中心');
    const h = seen[seen.length - 1];
    const out = { __capturedAt: new Date().toISOString(), __source: 'qoder-activity-iframe' };
    for (const k of WANT) if (h[k]) out[k] = String(h[k]);
    const miss = WANT.filter((k) => !out[k]);
    fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + String.fromCharCode(10), 'utf8');
    console.log('已写入 ' + OUT);
    for (const k of WANT) console.log('  ' + k + ' = ' + (out[k] ? String(out[k]).slice(0, 60) : '（缺）'));
    if (miss.length) console.log('注意：缺 ' + miss.join(',') + ' —— provider 会拒跑，看看是不是 SDK 版本变了');
    ws.close();
    process.exit(miss.length ? 5 : 0);
  } catch (e) {
    fail(String(e && e.message || e).slice(0, 200));
  }
};