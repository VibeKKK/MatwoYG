// signin/providers/trae.mjs —— TRAE 国内版每日签到。
//
// 凭据从哪来：`AppData/Roaming/Trae CN/User/globalStorage/storage.json` 的
//   `iCubeAuthInfo://icube.cloudide` 字段，是三层结构：
//     [0,6) 头 | [6,38) 32 字节 file key | [38,..) AES-128-CBC 密文
//   aesKey/iv 不是直接用的 —— 先 sha512(fileKey)，再与两张常量表逐字节异或后的结果再 sha512，
//   取前 16 字节当 key、接着 16 字节当 iv。常量表就是客户端里那两张 u/d 表（见 URE/DRE）。
//   解出来的明文前 64 字节是 HMAC，之后才是 JSON。
//
// 为什么用官方接口而不是模拟点击：接口幂等、可回查、不依赖窗口焦点，
// 客户端开着关着都能跑。代价是接口一改就得跟着改 —— 所以失败时一定把 code 原样报出来。
//
// 两个已踩过的坑（社区实测，写在这里免得下一个人重踩）：
//   1) `x-device-id` 必须是 aha 服务端注册过的纯数字 ID（在 ahanet/tt_net_config.config 里）。
//      随手生成的 UUID 会让 claim 恒返回 9074「当前参与用户太多」，而 status 不校验这个头，
//      于是表现为「状态正常但永远领不到」——最难查的那种。
//   2) claim 的请求体不能是空的，必须带 { req_source: 1 }，否则同样 9074。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const HDR_LEN = 6, KEY_LEN = 32, HMAC_LEN = 64;
const TRAE_API = 'https://api.trae.cn';
const TRAE_VER = '1.107.1';
const H = [82,9,106,213,48,54,165,56,191,64,163,158,129,243,215,251,124,227,57,130,155,47,255,135,52,142,67,68,196,222,233,203,84,123,148,50,166,194,35,61,238,76,149,11,66,250,195,78,8,46,161,102,40,217,36,178,118,91,162,73,109,139,209,37];
const D = [31,221,168,51,136,7,199,49,177,18,16,89,39,128,236,95,96,81,127,169,25,181,74,13,45,229,122,159,147,201,156,239,160,224,59,77,174,42,245,176,200,235,187,60,131,83,153,97,23,43,4,126,186,119,214,38,225,105,20,99,85,33,12,125];

export const meta = {
  name: 'trae',
  label: 'TRAE 国内版',
  daily: 200,
  credSource: 'AppData/Roaming/Trae CN/User/globalStorage/storage.json（本地解密）',
};

function decrypt(b64) {
  const t = Buffer.from(b64, 'base64');
  const fileKey = t.subarray(HDR_LEN, HDR_LEN + KEY_LEN);
  const sha = crypto.createHash('sha512').update(fileKey).digest();
  const xor = Buffer.alloc(H.length);
  for (let i = 0; i < H.length; i++) xor[i] = H[i] ^ D[i];
  const k = crypto.createHash('sha512').update(Buffer.concat([sha, xor])).digest();
  const d = crypto.createDecipheriv('aes-128-cbc', k.subarray(0, 16), k.subarray(16, 32));
  const plain = Buffer.concat([d.update(t.subarray(HDR_LEN + KEY_LEN)), d.final()]);
  return JSON.parse(plain.subarray(HMAC_LEN).toString('utf8'));
}

export function appDir() {
  const base = process.env.APPDATA || '';
  for (const n of ['Trae CN', 'TRAE SOLO CN', 'TRAE CN']) {
    const p = path.join(base, n);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

export function loadAuth() {
  const dir = appDir();
  if (!dir) return { err: '没找到 ' + path.join(process.env.APPDATA || '', 'Trae CN') + ' —— 客户端没装或从没登录过' };
  const sf = path.join(dir, 'User', 'globalStorage', 'storage.json');
  if (!fs.existsSync(sf)) return { err: 'storage.json 不存在：' + sf };
  let storage;
  try { storage = JSON.parse(fs.readFileSync(sf, 'utf8')); }
  catch (e) { return { err: 'storage.json 读不动（客户端可能正在写）：' + e.message.slice(0, 80) }; }
  const enc = storage['iCubeAuthInfo://icube.cloudide'];
  if (!enc) return { err: 'storage.json 里没有登录态字段 —— 打开 TRAE 登录一次' };
  let auth;
  try { auth = decrypt(enc); }
  catch (e) { return { err: '登录态解密失败（格式可能变了）：' + e.message.slice(0, 80) }; }
  if (!auth.token) return { err: '解密成功但没有 token 字段' };
  return { dir, auth };
}

export function deviceId(dir) {
  try {
    const cfg = fs.readFileSync(path.join(dir, 'ahanet', 'tt_net_config.config'), 'utf8');
    const m = cfg.match(/device_id&#\*(\d+)/);
    if (m) return m[1];
  } catch (e) { /* 落到底 */ }
  return null;
}

function headers(token, region, did) {
  return {
    Authorization: 'Cloud-IDE-JWT ' + token,
    'X-User-Region': region || 'CN',
    'User-Agent': 'Trae/' + TRAE_VER,
    'Content-Type': 'application/json',
    'x-device-id': did,
    'x-device-type': 'Windows',
    'x-os-version': '10.0.19045',
    'x-app-version': TRAE_VER,
  };
}

async function post(u, h, body, timeoutMs = 15000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch(u, { method: 'POST', headers: h, body: JSON.stringify(body), signal: ac.signal });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) { /* 非 JSON 就留 null */ }
    return { status: r.status, text, json };
  } finally { clearTimeout(timer); }
}

async function status(token, region, did) {
  const r = await post(TRAE_API + '/trae/api/v2/ug/checkin_credits/status', headers(token, region, did), { req_source: 1 });
  if (r.status === 401 || r.status === 403) return { noSession: true };
  if (!r.json) return { err: 'status 返回非 JSON（HTTP ' + r.status + '）：' + r.text.slice(0, 100) };
  if ([1001, 1002, 401, 403].includes(r.json.code)) return { noSession: true };
  if (r.json.code !== 0) return { err: 'status code=' + r.json.code + ' ' + String(r.json.message || '').slice(0, 80) };
  return {
    checked: !!r.json.checked_in,
    enable: r.json.enable !== false,
    credits: r.json.credits ?? null,
    extra: r.json.extra_credits ?? null,
  };
}

export async function checkin(opts = {}) {
  const t0 = Date.now();
  const done = (o) => Object.assign({ provider: meta.name, label: meta.label, ms: Date.now() - t0 }, o);
  const a = loadAuth();
  if (a.err) return done({ state: 'NO_AUTH', report: a.err });
  const token = a.auth.token;
  const region = (a.auth.userRegion && a.auth.userRegion.region) || 'CN';
  const did = deviceId(a.dir);
  if (!did) return done({ state: 'NO_AUTH', report: '读不到 x-device-id（ahanet/tt_net_config.config）—— 没有它领取必被拒成 9074，宁可不发请求' });

  let st;
  try { st = await status(token, region, did); }
  catch (e) { return done({ state: 'FAIL', report: 'status 请求失败：' + e.message.slice(0, 100) }); }
  if (st.noSession) return done({ state: 'NO_AUTH', report: '登录态已失效（401/1001）—— 打开 TRAE 重新登录' });
  if (st.err) return done({ state: 'FAIL', report: st.err });
  if (st.checked) return done({ state: 'ALREADY', credits: st.credits, points: 0, report: '今天已经签过了（每日活动额度 ' + st.credits + '，不是账户总余额）' });
  if (st.enable === false) return done({ state: 'INACTIVE', credits: st.credits, report: '当前账号或时段没开放签到活动' });
  if (opts.statusOnly) return done({ state: 'READY', credits: st.credits, report: '今天还没签，可以领（额度 ' + st.credits + '）' });

  let r;
  try { r = await post(TRAE_API + '/trae/api/v2/ug/checkin_credits/claim', headers(token, region, did), { req_source: 1 }); }
  catch (e) { return done({ state: 'FAIL', report: 'claim 请求失败：' + e.message.slice(0, 100) }); }
  if (r.status === 401 || r.status === 403) return done({ state: 'NO_AUTH', report: 'claim 被 401/403 —— 登录态失效' });
  if (!r.json) return done({ state: 'FAIL', report: 'claim 返回非 JSON（HTTP ' + r.status + '）：' + r.text.slice(0, 100) });
  const code = r.json.code;
  if (code === 9095) return done({ state: 'ALREADY', credits: st.credits, points: 0, report: '今天已签（code 9095）' });
  if (code === 9074) return done({ state: 'FAIL', report: 'claim 返回 9074「当前参与用户太多」—— 通常意味着 x-device-id 不被认（code 原样记下，下个时段重试）' });
  if (code !== 0) return done({ state: 'FAIL', report: 'claim code=' + code + ' ' + String(r.json.message || '').slice(0, 80) });

  const pts = (r.json.data && r.json.data.points) ?? null;
  // 回查：接口说成功不等于账上有。三查两秒，见到 checked=true 才算到账。
  for (let i = 0; i < 3; i++) {
    await new Promise((s) => setTimeout(s, 2000));
    let vs;
    try { vs = await status(token, region, did); } catch (e) { continue; }
    if (vs && vs.checked === true) return done({ state: 'OK', credits: vs.credits, points: pts, report: '签到成功' + (pts ? '，本次 +' + pts : '') + '（回查确认）' });
    if (vs && vs.checked === false) break;
  }
  return done({ state: 'OK_UNVERIFIED', points: pts, report: '领取接口说成功（' + (pts ? '+' + pts : '无点数') + '）但回查没确认到账 —— 下个时段再核对' });
}