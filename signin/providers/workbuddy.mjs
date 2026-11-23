// signin/providers/workbuddy.mjs —— WorkBuddy 每日签到（当前被客户端加密挡住）。
//
// 2026-11-22 实测结论，写在这里免得下一个人从头探：
//
//   凭据文件：%LOCALAPPDATA%/CodeBuddyExtension/Data/Public/auth/workbuddy-desktop.info
//   auth.accessToken 曾经是明文字符串（2026-10 的社区脚本就是这么读的），
//   现在变成对象：{ $wbEncrypted: 1, envelope: '<base64>' }。
//   envelope 解开是 { suite:1, keyId, nonce, authTag, ciphertext } —— AES-256-GCM。
//   refreshToken 同样被套住了。domain 也从 codebuddy.cn 换成了 www.workbuddy.cn。
//
// 密钥在哪（逆向 app.asar 得到的）：
//   key 只存在于**主进程内存**的 credentialProtectionBootstrap 里，
//   通过 IPC 传给 `--serve` 起的子进程（那条 activate 消息里带 credentialProtectionBootstrap 字段），
//   不落盘、不进 DPAPI、不进 Credential Manager。
//   所以「读文件解出来」这条路在本版本上不存在 —— 不是没找对地方，是根本没有那个文件。
//
// 三条可行路线，按代价从低到高：
//   1) 带 CDP 重启客户端（环境变量 WORKBUDDY_REMOTE_DEBUGGING_PORT=9224），
//      在 renderer 里直接 fetch 签到接口 —— 同源、自带登录态，连 token 都不用拿。
//      代价：要重启一次客户端（用户可能正在用），且 CDP 端点必须带 Host: localhost:9224 头。
//   2) 从进程内存里捞明文 token。能做，但脆：客户端一升级偏移就废。
//   3) 从 `--serve` 的本地 HTTP 端点调。它的端口是随机分配的（--port 0），要先去
//      ~/.codebuddy/agent-home 的协调文件里找。
//
// 现在这条 provider 只做「诚实报告」：告诉调用方为什么没签，而不是静默跳过。
// 静默跳过最坏 —— 你以为每天在签，其实从换版本那天起一分没进。
import fs from 'node:fs';
import path from 'node:path';

export const meta = {
  name: 'workbuddy',
  label: 'WorkBuddy',
  daily: 100,
  credSource: 'CodeBuddyExtension/Data/Public/auth/workbuddy-desktop.info（$wbEncrypted suite-1，密钥只在主进程内存）',
};

export function credPath() {
  return path.join(process.env.LOCALAPPDATA || '', 'CodeBuddyExtension', 'Data', 'Public', 'auth', 'workbuddy-desktop.info');
}

export function loadAuth() {
  const p = credPath();
  if (!fs.existsSync(p)) return { err: '没有登录态文件（从没登录过 WorkBuddy 桌面端？）：' + p };
  let j;
  try { j = JSON.parse(fs.readFileSync(p, 'utf8')); }
  catch (e) { return { err: '登录态文件读不动（客户端正在重写，通常几秒后自愈）：' + e.message.slice(0, 80) }; }
  const a = j && j.auth;
  if (!a) return { err: '文件里没有 auth 字段' };
  const at = a.accessToken;
  if (typeof at === 'string' && at) return { token: at, domain: a.domain || 'www.workbuddy.cn', plain: true };
  if (at && at.$wbEncrypted === 1) {
    return {
      plain: false,
      domain: a.domain || 'www.workbuddy.cn',
      err: '凭据被客户端加密了（$wbEncrypted suite-1 / AES-256-GCM），密钥只在主进程内存里，文件侧解不出来',
    };
  }
  return { err: 'accessToken 字段既不是明文也不是已知加密形态：' + typeof at };
}

export async function checkin() {
  const t0 = Date.now();
  const done = (o) => Object.assign({ provider: meta.name, label: meta.label, ms: Date.now() - t0 }, o);
  const a = loadAuth();
  if (a.err) return done({ state: 'BLOCKED', report: a.err, next: '带 CDP 重启客户端（WORKBUDDY_REMOTE_DEBUGGING_PORT=9224）在 renderer 里直接调接口；或从 --serve 的本地端点调' });
  if (!a.plain) return done({ state: 'BLOCKED', report: a.err });

  const hosts = ['https://' + a.domain + '/v2/billing/meter', 'https://www.codebuddy.cn/v2/billing/meter'];
  const H = {
    Authorization: 'Bearer ' + a.token,
    'Content-Type': 'application/json',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    Referer: 'https://' + a.domain + '/',
    Origin: 'https://' + a.domain,
  };
  const sleep = (ms) => new Promise((s) => setTimeout(s, ms));
  async function call(u) {
    const r = await fetch(u, { method: 'POST', headers: H, body: '{}' });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) { /* 留 null */ }
    return { status: r.status, text, json };
  }
  function checkedOf(j) {
    for (const root of [j && j.data, j]) {
      if (!root || typeof root !== 'object') continue;
      for (const k of ['today_checked_in', 'checked_in', 'checkedIn', 'hasCheckin', 'isCheckedIn', 'checked']) {
        if (typeof root[k] === 'boolean') return root[k];
      }
    }
    return null;
  }
  async function query() {
    for (const h of hosts) {
      for (const ep of ['checkin-activity-status', 'checkin-status']) {
        try {
          const r = await call(h + '/' + ep);
          if (r.json) { const c = checkedOf(r.json); if (c !== null) return { checked: c, detail: r.json.data || {} }; }
        } catch (e) { /* 下一个 */ }
      }
    }
    return { checked: null };
  }
  const st = await query();
  if (st.checked === true) return done({ state: 'ALREADY', report: '今天已签到' });
  for (const h of hosts) {
    try {
      const r = await call(h + '/daily-checkin');
      if (r.status === 401 || r.status === 403) return done({ state: 'NO_AUTH', report: '登录态失效 —— 打开 WorkBuddy 重新登录' });
      if (r.json && (r.json.code === 0 || r.json.code === 200 || (r.json.code === undefined && r.json.data))) {
        const pts = (r.json.data && (r.json.data.today_credit ?? r.json.data.points)) ?? null;
        for (let i = 0; i < 3; i++) {
          await sleep(2000);
          const vs = await query();
          if (vs.checked === true) return done({ state: 'OK', points: pts, report: '签到成功' + (pts ? '，本次 +' + pts : '') + '（回查确认）' });
        }
        return done({ state: 'OK_UNVERIFIED', points: pts, report: '领取接口说成功但回查没确认' });
      }
      if (r.json && r.json.code === 10001) return done({ state: 'ALREADY', report: '今天已签（code 10001）' });
    } catch (e) { /* 换下一个 host */ }
  }
  return done({ state: 'FAIL', report: '所有端点都没给出明确结果（明文路径可能也已失效）' });
}