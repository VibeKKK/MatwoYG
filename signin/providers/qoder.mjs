// signin/providers/qoder.mjs —— Qoder CN 每天领 100 Credits。
//
// 凭据从哪来：%APPDATA%/com.qodercn.app.stable/auth.v1.dat
//   v10 格式 = 'v10'(3B) + nonce(12B) + 密文 + tag(16B)，AES-256-GCM。
//   key = DPAPI( Local State 的 os_crypt.encrypted_key 去掉前 5 字节 'DPAPI' )。
//   Node 没有 DPAPI，所以那一步交给 powershell 的 ProtectedData.Unprotect（跨进程一次，约 0.6s）。
//
// 为什么不用网页 cookie：qoder.cn 的账号 API（/api/v1/me）只认浏览器 cookie qoder_session_cookie，
//   而 Edge 157+ 的 cookie 是 v20 App-Bound Encryption，DPAPI 解不开。客户端 token 打不到那套接口（401）。
//
// 真正的入口是客户端「权益中心」那个 iframe（gateway.qoder.com.cn/growth-page/activity-iframe），
// 它调的是另一套后端：/sash/api/v1/me/campaigns。实测这个接口认客户端 token + 一组 cosy-* 头。
// 七个 cosy 头由阿里 COSY 客户端安全 SDK 生成（machinecode/machinetype 不是 machine-id 的简单 hash，
// 试过 md5/sha1/sha256 全不中），换机器必须重抓 —— 用 `node signin/qoder-cosy-grab.mjs`。
//
// 已踩过的坑：
//   1) 只带 authorization + cosy-machinetoken 会 200 但 campaigns 是空数组（服务端按机器会话判定），
//      缺 machinecode/machinetype/os/clienttype/version 任何一个都拿不到活动列表 —— 表现为「登录正常但没活动」。
//   2) 用 qoder.cn 当 host 恒 401/404；只有 gateway.qoder.com.cn 才有 /sash 这层路由。
//   3) 活动列表里的 actionType 有两种：CLAIM_BENEFIT（真领）与 VIEW_DETAILS（只是看详情）。
//      把 VIEW_DETAILS 当签到去打 claim 会一直报错，必须按 actionType 过滤。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const API = 'https://gateway.qoder.com.cn';
const CAMPAIGNS = API + '/sash/api/v1/me/campaigns';
const REFERER = API + '/growth-page/activity-iframe';
const COSY_FILE = 'qoder-signin-cosy.json';

export const meta = {
  name: 'qoder',
  label: 'Qoder CN',
  daily: 100,
  credSource: 'AppData/Roaming/com.qodercn.app.stable/auth.v1.dat（DPAPI + AES-GCM 本地解密）',
};

export function appDir() {
  const p = path.join(process.env.APPDATA || '', 'com.qodercn.app.stable');
  return fs.existsSync(p) ? p : null;
}

/** DPAPI 解出 AES key。只在这一步麻烦 Windows 一次。 */
function aesKey(dir) {
  const ls = path.join(dir, 'Local State');
  if (!fs.existsSync(ls)) return { err: 'Local State 不存在：' + ls };
  const script = [
    'Add-Type -AssemblyName System.Security',
    '$ls = Get-Content -LiteralPath \"' + ls + '\" -Raw | ConvertFrom-Json',
    '$raw = [Convert]::FromBase64String($ls.os_crypt.encrypted_key)',
    '$blob = New-Object byte[] ($raw.Length - 5)',
    '[Array]::Copy($raw, 5, $blob, 0, $blob.Length)',
    '$k = [System.Security.Cryptography.ProtectedData]::Unprotect($blob, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Convert]::ToBase64String($k)',
  ].join('; ');
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', timeout: 20000 });
    const b = Buffer.from(String(out).trim(), 'base64');
    if (b.length !== 32) return { err: '解出来的 key 不是 32 字节（' + b.length + '）' };
    return { key: b };
  } catch (e) {
    return { err: 'DPAPI 解 key 失败：' + String(e.message || e).slice(0, 120) };
  }
}

function gcm(file, key) {
  const b = fs.readFileSync(file);
  if (b.length < 31) return { err: '文件太短（' + b.length + ' 字节）' };
  if (b.subarray(0, 3).toString('utf8') !== 'v10') return { err: '不是 v10 格式（前 3 字节 ' + b.subarray(0, 3).toString('hex') + '）' };
  const nonce = b.subarray(3, 15);
  const ctLen = b.length - 31;
  const ct = b.subarray(15, 15 + ctLen);
  const tag = b.subarray(15 + ctLen);
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', key, nonce);
    d.setAuthTag(tag);
    return { text: Buffer.concat([d.update(ct), d.final()]).toString('utf8') };
  } catch (e) { return { err: 'GCM 解密失败（key 对不上或文件被改）：' + e.message.slice(0, 80) }; }
}

export function loadAuth() {
  const dir = appDir();
  if (!dir) return { err: '没找到 ' + path.join(process.env.APPDATA || '', 'com.qodercn.app.stable') + ' —— Qoder CN 没装或从没登录过' };
  const f = path.join(dir, 'auth.v1.dat');
  if (!fs.existsSync(f)) return { err: 'auth.v1.dat 不存在：' + f };
  const k = aesKey(dir);
  if (k.err) return { err: k.err };
  const d = gcm(f, k.key);
  if (d.err) return { err: d.err };
  let auth;
  try { auth = JSON.parse(d.text); } catch (e) { return { err: 'auth.v1.dat 解出来不是 JSON：' + d.text.slice(0, 80) }; }
  if (!auth.token) return { err: '解密成功但没有 token 字段' };
  let mid = null;
  try { mid = fs.readFileSync(path.join(dir, 'auth.machine-id'), 'utf8').trim(); } catch (e) { /* 可选 */ }
  return { dir, auth, machineId: mid };
}

/** cosy-* 头从哪来：`node signin/qoder-cosy-grab.mjs` 抓一次写到 APPDATA 下的 json。 */
export function cosyFile() { return path.join(process.env.APPDATA || '', COSY_FILE); }

export function loadCosy() {
  const f = cosyFile();
  if (!fs.existsSync(f)) return { err: '缺 cosy-* 机器头：' + f + ' 不存在 —— 打开 Qoder 的「权益中心」让 iframe 起来，再跑 node signin/qoder-cosy-grab.mjs' };
  let j;
  try { j = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return { err: 'cosy 头文件读不动：' + e.message.slice(0, 80) }; }
  const need = ['cosy-machinecode', 'cosy-machinetype', 'cosy-machineid', 'cosy-machinetoken', 'cosy-machineos', 'cosy-clienttype', 'cosy-version'];
  const miss = need.filter((k) => !j[k]);
  if (miss.length) return { err: 'cosy 头缺字段：' + miss.join(',') + ' —— 重跑 node signin/qoder-cosy-grab.mjs' };
  return { cosy: j, at: j.__capturedAt || null };
}

function headers(token, cosy) {
  const h = {
    Accept: 'application/json',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36',
    Authorization: 'Bearer ' + token,
    Referer: REFERER,
    Origin: API,
  };
  for (const k of Object.keys(cosy)) if (k.startsWith('cosy-') || k === 'bx-v') h[k] = String(cosy[k]);
  return h;
}

async function call(u, h, method = 'GET', body = null, timeoutMs = 15000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch(u, { method, headers: Object.assign({ 'Content-Type': 'application/json' }, h), body: body ? JSON.stringify(body) : undefined, signal: ac.signal });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) { /* 非 JSON 留 null */ }
    return { status: r.status, text, json };
  } finally { clearTimeout(timer); }
}

async function campaigns(token, cosy) {
  const r = await call(CAMPAIGNS, headers(token, cosy));
  if (r.status === 401 || r.status === 403) return { noSession: true };
  if (!r.json) return { err: '活动列表返回非 JSON（HTTP ' + r.status + '）：' + r.text.slice(0, 100) };
  if (r.json.code && r.json.code !== 0) return { err: '活动列表 code=' + r.json.code + ' ' + String(r.json.message || '').slice(0, 80) };
  return { list: Array.isArray(r.json.campaigns) ? r.json.campaigns : [], raw: r.json };
}

function pickDaily(list) {
  for (const c of list) {
    if (!c || c.actionType !== 'CLAIM_BENEFIT') continue;
    const b = c.benefit || {};
    if (b.kind && b.kind !== 'CREDITS') continue;
    return c;
  }
  return null;
}

export async function checkin(opts = {}) {
  const t0 = Date.now();
  const done = (o) => Object.assign({ provider: meta.name, label: meta.label, ms: Date.now() - t0 }, o);
  const a = loadAuth();
  if (a.err) return done({ state: 'NO_AUTH', report: a.err });
  const c = loadCosy();
  if (c.err) return done({ state: 'BLOCKED', report: c.err });
  const token = a.auth.token;

  let st;
  try { st = await campaigns(token, c.cosy); }
  catch (e) { return done({ state: 'FAIL', report: '活动列表请求失败：' + String(e.message || e).slice(0, 100) }); }
  if (st.noSession) return done({ state: 'NO_AUTH', report: '登录态已失效（401/403）—— 打开 Qoder CN 重新登录' });
  if (st.err) return done({ state: 'FAIL', report: st.err });

  const daily = pickDaily(st.list);
  if (!daily) return done({ state: 'INACTIVE', report: '活动列表里没有可领的每日 Credits（共 ' + st.list.length + ' 条，可能活动改了或账号不符合条件）' });
  const amount = (daily.benefit && daily.benefit.amount) || meta.daily;
  if (daily.claimStatus === 'CLAIMED') return done({ state: 'ALREADY', points: 0, credits: null, report: '今天已经领过了（' + (daily.campaignKey || daily.campaignId) + '，每轮 +' + amount + '）' });
  if (opts.statusOnly) return done({ state: 'READY', report: '还没领，可以领（+' + amount + ' Credits）' });

  let r;
  try { r = await call(CAMPAIGNS + '/' + encodeURIComponent(daily.campaignId) + '/claim', headers(token, c.cosy), 'POST', {}); }
  catch (e) { return done({ state: 'FAIL', report: 'claim 请求失败：' + String(e.message || e).slice(0, 100) }); }
  if (r.status === 401 || r.status === 403) return done({ state: 'NO_AUTH', report: 'claim 被 401/403 —— 登录态失效' });
  if (!r.json) return done({ state: 'FAIL', report: 'claim 返回非 JSON（HTTP ' + r.status + '）：' + r.text.slice(0, 100) });
  if (r.json.code && r.json.code !== 0) return done({ state: 'FAIL', report: 'claim code=' + r.json.code + ' ' + String(r.json.message || '').slice(0, 80) });

  // 回查：接口说成功不等于账上有。见到 CLAIMED 才算到账。
  for (let i = 0; i < 3; i++) {
    await new Promise((s) => setTimeout(s, 2000));
    let vs;
    try { vs = await campaigns(token, c.cosy); } catch (e) { continue; }
    const d2 = vs && vs.list ? pickDaily(vs.list) : null;
    if (d2 && d2.claimStatus === 'CLAIMED') return done({ state: 'OK', points: amount, credits: null, report: '领取成功 +' + amount + ' Credits（回查确认）' });
  }
  return done({ state: 'OK_UNVERIFIED', points: amount, report: '领取接口说成功（+' + amount + '）但回查没确认 —— 下个时段再核对' });
}