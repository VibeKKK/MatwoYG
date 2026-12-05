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

// CDP 路线（2026-11-28 落地）：带 WORKBUDDY_REMOTE_DEBUGGING_PORT=9224 启动后，
// renderer 里自带登录态 —— 同源 fetch 连 token 都不用拿，cookie 都在。
// 这一版只做只读探测（status 端点），不盲 POST：签没签过看不出来时乱打一发，
// 会把「今天已签」变成「重复请求被风控」。

// ── UI 签到（2026-12-05 打通，唯一的真路） ────────────────────────────────
// 为什么只能点 UI：主进程给请求挂的那个 token（日志实测 1262~1270 字符）不落盘、
// 不进 DPAPI，渲染进程裸 fetch 一定是 401（origin 是 file://，cookie 也带不过去）。
// 所以「签到」这件事只能让客户端自己去做 —— 我们去点那颗「立即领取」。
//
// 判据不看按钮消失，看 localStorage['pcfc.lastClaimBjDay'] 变成今天（北京时间日序数）。
// 原因：卡片本身会轮换（「Buddy加油站」只是轮播里的一屏），按钮消失可能只是轮播翻页了。
export function bjDayOrdinal(now = Date.now()) {
  return Math.floor((now + 8 * 3600e3) / 864e5);
}

const CLAIM_RE = /^立即领取$/;

async function cdpClaimUi() {
  const port = Number(process.env.WORKBUDDY_REMOTE_DEBUGGING_PORT || 9224);
  const { attachUrl } = await import('../../lib/cdp.mjs');
  let c = null;
  try { c = await attachUrl(port, 'app.asar'); }
  catch (e) {
    // ATWO_WB_AUTOSTART=1 时自己把客户端带端口拉起来（默认关：那会每天弹一次窗口，
    // 是不是愿意被弹窗该由人决定，不该由签到程序替他决定）。
    if (process.env.ATWO_WB_AUTOSTART !== '1') {
      return { err: 'CDP 连不上（端口 ' + port + '）：' + String((e && e.message) || e).slice(0, 100) };
    }
    try {
      const { spawn } = await import('node:child_process');
      const cmdPath = path.join(process.env.USERPROFILE || '', '.dsh', 'tools', 'workbuddy-debug.cmd');
      spawn('cmd.exe', ['/c', 'start', '', cmdPath], { detached: true, stdio: 'ignore' }).unref();
      for (let i = 0; i < 40 && !c; i += 1) {
        await new Promise((s) => setTimeout(s, 1000));
        try { c = await attachUrl(port, 'app.asar'); } catch { /* 再等 */ }
      }
    } catch { /* 拉不起来就走下面的 err */ }
    if (!c) return { err: 'CDP 连不上（端口 ' + port + '，自动拉起也没成）：' + String((e && e.message) || e).slice(0, 100) };
  }
  try {
    const today = bjDayOrdinal();
    const dayBefore = await c.js("localStorage.getItem('pcfc.lastClaimBjDay')", 20000);
    if (String(dayBefore) === String(today)) return { already: true, day: today };
    const locate = "(() => { const out = []; const walk = (root, depth) => { if (!root || depth > 14) return;"
      + " for (const el of root.querySelectorAll('*')) { if (el.shadowRoot) walk(el.shadowRoot, depth + 1);"
      + " if (el.children.length > 2) continue; if ((el.textContent || '').trim() !== '立即领取') continue;"
      + " const r = el.getBoundingClientRect(); if (r.width < 4 || r.height < 4) continue;"
      + " out.push({ tag: el.tagName, x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }); } };"
      + " walk(document, 0); return out; })()";
    let btn = null;
    for (let i = 0; i < 12 && !btn; i += 1) {
      const f = await c.js(locate, 20000).catch(() => []);
      if (f && f.length) btn = f.find((x) => x.tag === 'BUTTON') || f[0];
      else await new Promise((s) => setTimeout(s, 1000));
    }
    if (!btn) return { err: '主页轮播里没出现「立即领取」（可能停在别的通知页，或客户端不在主页）', day: dayBefore };
    await c.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: btn.x, y: btn.y }, 10000);
    await new Promise((s) => setTimeout(s, 400));
    await c.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: btn.x, y: btn.y, button: 'left', clickCount: 1 }, 10000);
    await c.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: btn.x, y: btn.y, button: 'left', clickCount: 1 }, 10000);
    for (let i = 0; i < 6; i += 1) {
      await new Promise((s) => setTimeout(s, 1000));
      const d = await c.js("localStorage.getItem('pcfc.lastClaimBjDay')", 20000).catch(() => null);
      if (String(d) === String(today)) {
        const credit = await c.js("(window.__ACTIVITY_DATA__ && window.__ACTIVITY_DATA__.checkinDailyCredit) || null", 20000).catch(() => null);
        return { claimed: true, day: today, credit: Number(credit) || null, click: btn };
      }
    }
    return { err: '点了「立即领取」但 claimDay 没变成今天（' + today + '）', day: dayBefore, click: btn };
  } catch (e) {
    return { err: 'UI 签到失败：' + String((e && e.message) || e).slice(0, 160) };
  } finally { if (c) c.close(); }
}

async function cdpProbe() {
  const port = Number(process.env.WORKBUDDY_REMOTE_DEBUGGING_PORT || 9224);
  const { attachUrl } = await import('../../lib/cdp.mjs');
  let c = null;
  try { c = await attachUrl(port, 'app.asar'); }
  catch (e) {
    return { err: 'CDP 连不上（端口 ' + port + '）：' + String((e && e.message) || e).slice(0, 140), port };
  }
  try {
    // renderer 的 origin 是 file://（app.asar），相对 fetch 没有 base → 「Failed to fetch」。
    // 所以这一步只做一件事：把登录态里的 token 原样拿到 Node 侧，由 Node 去打接口。
    const env = await c.js(`(() => {
      const out = { origin: location.origin, keys: 0, tokens: [], cookieNames: [] };
      try {
        const ks = Object.keys(localStorage);
        out.keys = ks.length;
        for (const k of ks) {
          if (!/token/i.test(k)) continue;
          const v = String(localStorage.getItem(k) || '');
          if (v.length > 16) out.tokens.push({ key: k, val: v.slice(0, 1200) });
        }
      } catch (e) { /* 有些 context 关了 storage */ }
      out.cookieNames = String(document.cookie || '').split(';').map((s) => s.split('=')[0].trim()).filter(Boolean).slice(0, 10);
      return out;
    })()`, 60000);
    return { env };
  } catch (e) {
    return { err: 'CDP 已连上但 renderer 求值失败：' + String((e && e.message) || e).slice(0, 160) };
  } finally { if (c) c.close(); }
}

// renderer 里能直接打绝对 URL：这条 client 的 fetch 走主进程那条通道，登录态是它自己挂的
// （2026-11-28 实测：`/v2/billing/meter` → 404 Route Not Found，`checkin-activity-status` → 401
// invalid_token —— 404 说明端点写错了，401 说明**端点存在、只是会话过期**）。
// 所以探测一律在 renderer 里发，不在 Node 里发：Node 没有登录态。
async function cdpFetchRows() {
  const port = Number(process.env.WORKBUDDY_REMOTE_DEBUGGING_PORT || 9224);
  const { attachUrl } = await import('../../lib/cdp.mjs');
  let c = null;
  try { c = await attachUrl(port, 'app.asar'); }
  catch (e) { return { err: 'CDP 连不上（端口 ' + port + '）：' + String((e && e.message) || e).slice(0, 140) }; }
  try {
    const rows = await c.js(`(async () => {
      const hosts = ['https://www.workbuddy.cn', 'https://www.codebuddy.cn'];
      const eps = ['/v2/billing/meter/checkin-activity-status', '/v2/billing/meter/checkin-status', '/v2/user/info'];
      const out = [];
      for (const h of hosts) for (const ep of eps) {
        try {
          const r = await fetch(h + ep, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', credentials: 'include' });
          out.push({ url: h.replace('https://', '') + ep, status: r.status, body: (await r.text()).slice(0, 140) });
        } catch (e) { out.push({ url: h.replace('https://', '') + ep, err: String(e).slice(0, 70) }); }
      }
      return out;
    })()`, 90000);
    return { rows };
  } catch (e) {
    return { err: 'renderer 求值失败：' + String((e && e.message) || e).slice(0, 160) };
  } finally { if (c) c.close(); }
}

export async function checkin() {
  const t0 = Date.now();
  const done = (o) => Object.assign({ provider: meta.name, label: meta.label, ms: Date.now() - t0 }, o);
  const a = loadAuth();
  // 注意：加密那个分支同时带了 err 和 plain:false —— 先判 plain===false，
  // 否则会被上面的通用 err 分支截走，CDP 那条路永远走不到（2026-11-28 踩到）。
  if (a.err && a.plain !== false) return done({ state: 'BLOCKED', report: a.err, next: '带 CDP 重启客户端（WORKBUDDY_REMOTE_DEBUGGING_PORT=9224）在 renderer 里直接调接口；或从 --serve 的本地端点调' });
  if (a.plain === false) {
    // 先走 UI 签到（2026-12-05：这条是唯一真能签上的路，实测 claimDay 20782 → 20792）。
    const ui = await cdpClaimUi();
    if (ui && ui.already) return done({ state: 'ALREADY', report: '今天已签（客户端 claimDay=' + ui.day + '）' });
    if (ui && ui.claimed) {
      return done({
        state: 'OK', points: ui.credit || null,
        report: '点「立即领取」签上了：claimDay → ' + ui.day + (ui.credit ? '，每日 ' + ui.credit + ' 分' : ''),
        next: '这是客户端自己发的请求（token 只在主进程），所以签到必须客户端在跑且带 CDP 9224',
      });
    }
    // UI 那条没成 → 退回只读探测，把「接口存在但会话过期」这类事实照实报出来。
    const p = await cdpFetchRows();
    const uiWhy = (ui && ui.err) ? ('；UI 签到：' + ui.err) : '';
    if (p && p.err) return done({ state: 'BLOCKED', report: a.err + uiWhy + '；CDP 也不行：' + p.err, next: '带端口启动客户端（C:/Users/kkk/.dsh/tools/workbuddy-debug.cmd）并确保停在主页，再跑 atwo signin --only workbuddy' });
    const rows = (p && p.rows) || [];
    const brief = rows.slice(0, 6).map((r) => r.url + ' → ' + (r.err ? 'err ' + r.err : r.status)).join(' · ');
    const hits = rows.filter((r) => r.status >= 200 && r.status < 300);
    const authFail = rows.filter((r) => r.status === 401 || r.status === 403);
    if (hits.length) {
      return done({
        state: 'OK_UNVERIFIED',
        report: '接口通了（renderer 带登录态）：' + brief + '｜样例 ' + String(hits[0].body || '').replace(/\s+/g, ' ').slice(0, 90),
        next: '端点已确认存在；日签 POST 还没打（先不盲打，免得把已签变成风控重复请求）',
      });
    }
    if (authFail.length) {
      return done({
        state: 'NO_AUTH',
        report: '端点存在但会话已过期（renderer 直连回来：' + brief + '）—— 这是登录态本身过期，不是端点写错',
        next: '在 WorkBuddy 窗口里重新登录一次，再跑 signin --probe workbuddy',
      });
    }
    return done({ state: 'FAIL', report: 'renderer 直连六个端点都没回明确结果：' + brief });
  }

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