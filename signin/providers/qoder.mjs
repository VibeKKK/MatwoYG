// signin/providers/qoder.mjs —— Qoder CN 每天领 100 Credits。
//
// 凭据从哪来：%APPDATA%/com.qodercn.app.stable/auth.v1.dat
//   v10 格式 = 'v10'(3B) + nonce(12B) + 密文 + tag(16B)，AES-256-GCM。
//   key = DPAPI( Local State 的 os_crypt.encrypted_key 去掉前 5 字节 'DPAPI' )。
//   Node 没有 DPAPI，所以那一步交给 powershell 的 ProtectedData.Unprotect（跨进程一次，约 0.6s）。
//
// 机器身份从哪来（2026-11-23 改）：Qoder 自带的 runtime-info.exe。
//   位置 ~/.qoder-cn/.bin/umid-win32-x64-<hash>/runtime-info.exe，stdin 喂 {"account":""}，
//   stdout 一次吐出 machineToken / machineType / machineCode（外加 vmInfo）。
//   这一条取代了原来「开客户端 → 点权益中心 → CDP 抓 iframe 头」那套脆弱流程：
//   不用开 GUI、不用点界面、换机器自动跟着变。qoder-cosy-grab.mjs 降级为兜底。
//
// 鉴权只要三样（2026-11-23 实测，逐层删头验过）：
//   Authorization: Bearer <token> · Cosy-ClientType: 10 · Cosy-MachineToken + Cosy-MachineType
//   之前的注释说「七个 cosy 头少一个就拿不到活动」——过度索取。真正起作用的是
//   Cosy-ClientType: 10（桌面 app 身份，服务端据此进入活动下发分支），其余是 iframe 顺带带的。
//   实测 minimal / +machineCode / full7 三种头都返回同一份 campaigns=2。
//
// 时间窗（学来的，很关键）：每日活动 10:00 (UTC+8) 才刷新。10:00 之前请求，返回的是
//   **昨天那一轮**，claimStatus 仍是 CLAIMED —— 此时报「今天已经领过了」是错的，
//   正确说法是「今天的还没刷新」。2026-11-23 00:02 我就在这里误报过一次。
//
// 已踩过的坑：
//   1) 用 qoder.cn 当 host 恒 401/404；只有 gateway.qoder.com.cn 才有 /sash 这层路由。
//   2) actionType 有两种：CLAIM_BENEFIT（真领）与 VIEW_DETAILS（只是看详情）。
//      把 VIEW_DETAILS 当签到去打 claim 会一直报错。
//   3) 活动会换 key（act-20261119-433 → act-20261119-005），不能按 key 写死。
//   4) claim 返回里 replayed===true 表示「这一轮已经领过，这次请求是重放」，不是失败。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const API = 'https://gateway.qoder.com.cn';
const CAMPAIGNS = API + '/sash/api/v1/me/campaigns';
const REFERER = API + '/growth-page/activity-iframe';
const COSY_FILE = 'qoder-signin-cosy.json';
const REFRESH_HOUR_UTC8 = 10;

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
    '$ls = Get-Content -LiteralPath "' + ls + '" -Raw | ConvertFrom-Json',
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

/** 找 Qoder 自带的 runtime-info.exe（换机器自动跟着变，不用抓包）。 */
export function findRuntimeInfoExe() {
  const override = process.env.QODER_MACHINE_INFO_EXE;
  if (override && fs.existsSync(override)) return override;
  const home = process.env.USERPROFILE || process.env.HOME || '';
  const roots = [path.join(home, '.qoder-cn', '.bin'), path.join(home, '.qoder', '.bin')];
  for (const root of roots) {
    let subs = [];
    try { subs = fs.readdirSync(root); } catch (e) { continue; }
    for (const sub of subs) {
      const p = path.join(root, sub, 'runtime-info.exe');
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

let _ident = null;

/**
 * 机器身份三级来源：① runtime-info.exe ② SharedClientCache/cache/machine_token.json
 * ③ 旧的 cosy 头缓存（qoder-cosy-grab.mjs 抓的）。都没有才算缺。
 */
export function machineIdentity() {
  if (_ident) return _ident;
  const exe = findRuntimeInfoExe();
  if (exe) {
    try {
      const out = execFileSync(exe, [], { input: JSON.stringify({ account: '' }), encoding: 'utf8', timeout: 20000 });
      const j = JSON.parse(String(out));
      if (j.machineToken && j.machineType) {
        return (_ident = { source: 'runtime-info.exe', token: j.machineToken, type: j.machineType, code: j.machineCode || null, vm: j.vmInfo || null });
      }
    } catch (e) { /* 落到下一级 */ }
  }
  const appdata = process.env.APPDATA || '';
  for (const dir of ['Qoder CN', 'Qoder']) {
    const f = path.join(appdata, dir, 'SharedClientCache', 'cache', 'machine_token.json');
    if (!fs.existsSync(f)) continue;
    try {
      const j = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (j.token && j.type) return (_ident = { source: 'machine_token.json', token: j.token, type: j.type, code: null, vm: null });
    } catch (e) { /* 继续找 */ }
  }
  const c = loadCosy();
  if (!c.err && c.cosy['cosy-machinetoken'] && c.cosy['cosy-machinetype']) {
    return (_ident = { source: 'cosy 缓存', token: c.cosy['cosy-machinetoken'], type: c.cosy['cosy-machinetype'], code: c.cosy['cosy-machinecode'] || null, vm: null });
  }
  return { err: '找不到机器身份：runtime-info.exe（~/.qoder-cn/.bin/*/runtime-info.exe）没有、machine_token.json 没有、cosy 缓存也没有 —— 打开一次 Qoder CN 让它初始化，或用 QODER_MACHINE_INFO_EXE 指定 exe' };
}

/** 兜底：cosy 头从 `node signin/qoder-cosy-grab.mjs` 抓一次写到 APPDATA 下的 json。 */
export function cosyFile() { return path.join(process.env.APPDATA || '', COSY_FILE); }

export function loadCosy() {
  const f = cosyFile();
  if (!fs.existsSync(f)) return { err: 'cosy 头缓存不存在：' + f };
  let j;
  try { j = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return { err: 'cosy 头文件读不动：' + e.message.slice(0, 80) }; }
  if (!j['cosy-machinetoken']) return { err: 'cosy 头缓存缺 cosy-machinetoken' };
  return { cosy: j, at: j.__capturedAt || null };
}

/** 最小鉴权头。Cosy-ClientType=10 是桌面身份，服务端据此进活动下发分支 —— 少了它返回 200 但 campaigns 空。 */
function headers(token, ident, extra) {
  // 只带最小集。实测 Referer / Origin 一旦出现，服务端会走另一条分支返回空列表（2026-11-23 踩过）。
  const h = {
    Accept: 'application/json',
    Authorization: 'Bearer ' + token,
    'Cosy-ClientType': '10',
    'Cosy-MachineToken': ident.token,
    'Cosy-MachineType': ident.type,
    'User-Agent': 'Qoder',
  };
  if (ident.code) h['Cosy-MachineCode'] = ident.code;
  if (extra) for (const k of Object.keys(extra)) if ((k.startsWith('cosy-') || k === 'bx-v') && extra[k]) h[k] = String(extra[k]);
  return h;
}

async function call(u, h, method = 'GET', body = null, timeoutMs = 15000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch(u, { method, headers: Object.assign({ 'Content-Type': 'application/json' }, h), body: body === null ? undefined : body, signal: ac.signal });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) { /* 非 JSON 留 null */ }
    return { status: r.status, text, json };
  } finally { clearTimeout(timer); }
}

async function campaigns(token, ident, extra) {
  const r = await call(CAMPAIGNS, headers(token, ident, extra));
  if (r.status === 401 || r.status === 403) return { noSession: true };
  if (!r.json) return { err: '活动列表返回非 JSON（HTTP ' + r.status + '）：' + r.text.slice(0, 100) };
  if (r.json.code && r.json.code !== 0) return { err: '活动列表 code=' + r.json.code + ' ' + String(r.json.message || '').slice(0, 80) };
  return { list: Array.isArray(r.json.campaigns) ? r.json.campaigns : [], raw: r.json };
}

/** 今天这一轮刷新了没（每日 10:00 UTC+8）。没刷新时看到的是昨天那轮。 */
export function refreshedToday(nowMs = Date.now()) {
  const utc8 = new Date(nowMs + 8 * 3600e3);
  return utc8.getUTCHours() >= REFRESH_HOUR_UTC8;
}

/** 可领的活动：actionType 必须是 CLAIM_BENEFIT，且 claimStatus 是 CLAIMABLE（正推，不靠反推）。 */
export function claimable(list) {
  return (list || []).filter((c) => c && c.actionType === 'CLAIM_BENEFIT' && c.claimStatus === 'CLAIMABLE' && (!c.benefit || !c.benefit.kind || c.benefit.kind === 'CREDITS'));
}

function amountOf(c) { return (c && c.benefit && c.benefit.amount) || meta.daily; }

async function claimOne(token, ident, extra, c) {
  const r = await call(CAMPAIGNS + '/' + encodeURIComponent(c.campaignId) + '/claim', headers(token, ident, extra), 'POST', '');
  if (r.status === 401 || r.status === 403) return { noSession: true };
  if (!r.json) return { err: 'claim 返回非 JSON（HTTP ' + r.status + '）：' + r.text.slice(0, 100) };
  if (r.status >= 400) return { err: 'claim HTTP ' + r.status + ' ' + String(r.json.message || r.text).slice(0, 80) };
  if (r.json.replayed === true) return { replayed: true };
  if (r.json.status && r.json.status !== 'CLAIMED') return { err: 'claim status=' + r.json.status };
  return { ok: true, amount: (r.json.benefit && r.json.benefit.amount) || amountOf(c) };
}

export async function checkin(opts = {}) {
  const t0 = Date.now();
  const done = (o) => Object.assign({ provider: meta.name, label: meta.label, ms: Date.now() - t0 }, o);
  const a = loadAuth();
  if (a.err) return done({ state: 'NO_AUTH', report: a.err });
  const ident = machineIdentity();
  if (ident.err) return done({ state: 'BLOCKED', report: ident.err });
  const cosyExtra = loadCosy();
  const extra = cosyExtra.err ? null : cosyExtra.cosy;
  const token = a.auth.token;

  let st;
  try { st = await campaigns(token, ident, null); }
  catch (e) { return done({ state: 'FAIL', report: '活动列表请求失败：' + String(e.message || e).slice(0, 100) }); }
  // 最小头拿不到活动时，退回带 cosy 缓存整包再试一次（老机器上那些头可能有额外用处）。
  if (!st.noSession && !st.err && st.list.length === 0 && extra) {
    try { const st2 = await campaigns(token, ident, extra); if (!st2.err && st2.list.length > 0) st = st2; } catch (e) { /* 保持第一次结果 */ }
  }
  if (st.noSession) return done({ state: 'NO_AUTH', report: '登录态已失效（401/403）—— 打开 Qoder CN 重新登录' });
  if (st.err) return done({ state: 'FAIL', report: st.err });

  const refreshed = refreshedToday();
  const todo = claimable(st.list);
  if (todo.length === 0) {
    const claimedBefore = st.list.some((c) => c.actionType === 'CLAIM_BENEFIT' && c.claimStatus === 'CLAIMED');
    if (claimedBefore && !refreshed) {
      return done({ state: 'INACTIVE', report: '今天这一轮还没刷新（每日 ' + REFRESH_HOUR_UTC8 + ':00（UTC+8）刷新），现在看到的是昨天那轮 —— 稍后再来' });
    }
    if (claimedBefore) return done({ state: 'ALREADY', points: 0, credits: null, report: '今天已经领过了（每轮 +' + meta.daily + '）' });
    return done({ state: 'INACTIVE', report: '活动列表里没有可领的每日 Credits（共 ' + st.list.length + ' 条，可能活动改了、账号不符合条件，或还没在客户端开通过每日领取）' });
  }

  const amount = amountOf(todo[0]);
  if (opts.statusOnly) return done({ state: 'READY', report: '还没领，可以领（+' + amount + ' Credits × ' + todo.length + ' 个活动）' });

  let total = 0;
  let firstErr = null;
  let replayed = false;
  let unconfirmed = false;
  for (const c of todo) {
    let r;
    try { r = await claimOne(token, ident, extra, c); }
    catch (e) { r = { err: 'claim 异常：' + String(e.message || e).slice(0, 80) }; }
    if (r.noSession) return done({ state: 'NO_AUTH', report: '领的时候登录态失效了（401/403）—— 打开 Qoder CN 重新登录' });
    if (r.ok) total += r.amount;
    else if (r.replayed) replayed = true;
    else {
      // claim 报错 ≠ 没领到。2026-11-23 实测：服务端风控依赖挂了会返回 503
      // RISK_DEPENDENCY_UNAVAILABLE，但那一笔其实已经入账（claimedAt 就是那次的时间）。
      // 所以这里只记「待确认」，由下面的回查决定成败 —— 一次成功回查能盖过任何错误码。
      if (!firstErr) firstErr = r.err;
      unconfirmed = true;
    }
  }
  if (total > 0) {
    let back;
    for (let i = 0; i < 3; i++) {
      await new Promise((res) => setTimeout(res, 2000));
      try { back = await campaigns(token, ident, extra); } catch (e) { back = null; }
      if (back && !back.err && claimable(back.list).length === 0) {
        return done({ state: 'OK', points: total, credits: total, report: '领到了 +' + total + ' Credits（回查确认已入账）' });
      }
    }
    return done({ state: 'OK_UNVERIFIED', points: total, credits: total, report: 'claim 返回成功 +' + total + '，但三次回查没看到状态变化 —— 用客户端确认一次' });
  }
  if (unconfirmed) {
    // 回查一次：如果已经没得领了，说明那次报错其实领成功了。
    let back = null;
    try { back = await campaigns(token, ident, extra); } catch (e) { back = null; }
    if (back && !back.err && claimable(back.list).length === 0 && back.list.some((c) => c.claimStatus === 'CLAIMED')) {
      return done({ state: 'OK', points: meta.daily, credits: meta.daily, report: 'claim 报错（' + String(firstErr).slice(0, 60) + '），但回查看到活动已变 CLAIMED —— 实际领到了 +' + meta.daily });
    }
  }
  if (replayed) return done({ state: 'ALREADY', points: 0, credits: null, report: '今天已经领过了（claim 返回 replayed=true）' });
  return done({ state: 'FAIL', report: firstErr || 'claim 没有返回可用结论' });
}