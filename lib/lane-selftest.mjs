// 通道自测（lane selftest）：配置好才能使用
//
// 为什么需要它（2026-12-05 用户令「把这些东西写成软件的自测，配置好才能使用」）：
//   这一轮的两次踩坑都不是模型不行，是配置没到位却照样被派活：
//     ① doubao 停在「对话」模式 → 回「工具被禁用」，适配层白等 300 秒；
//     ② trae/deepseek/doubao 的正文在 addedText 而我读 out.text → 判成「0 字符」。
//   错不在失败，错在失败要到派完活才知道。自测把「能不能用」提到派活之前：
//   每条通道按它真正依赖的东西逐项验（端口 / 页面 / 模式 / 输入框），不通过就带一行「怎么修」，
//   并且不允许被派活（fanout 会把它从编队里摘掉并说出来）。
//
// 纪律：只读探活，不改配置；判据取实物证据（CDP 页面 + DOM + 模式），不取通道自我报告；缓存 120 秒。
import { execSync } from 'node:child_process';
import { CDP } from './cdp.mjs';
import { probeCodex } from '../agents/codex.mjs';
import { probeDeepSeek } from '../agents/deepseek.mjs';
import { probeOllama } from '../agents/ollama.mjs';
import { probeQoder } from '../agents/qoder.mjs';
import { probeQwen } from '../agents/qwen.mjs';
import { doubaoDoctor } from '../agents/doubao.mjs';
import { doctor as workbuddyDoctor } from '../agents/workbuddy.mjs';

export const SELFTEST_TTL_MS = 120000;
const cache = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function hasBin(name) {
  try { execSync("where " + name, { stdio: "pipe" }); return true; } catch { return false; }
}

// 适配层的探测器有两套返回形状：{ok} 与 {available}。混着读会把「可用」判成「不可用」——
// 2026-12-05 就踩了：probeDeepSeek 返回 available:true，我却读 p.ok === undefined → 判没配好。
export function probeOk(p) {
  if (!p || typeof p !== "object") return false;
  if (typeof p.ok === "boolean") return p.ok;
  if (typeof p.available === "boolean") return p.available;
  return false;
}
export function probeWhy(p) {
  if (!p || typeof p !== "object") return "没有返回";
  return p.reason || p.detail || p.error || p.err || (probeOk(p) ? "可用" : "不可用");
}

async function cdpList(port, ms = 900) {
  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), ms);
    const r = await fetch("http://127.0.0.1:" + port + "/json/list", { headers: { Host: "localhost:" + port }, signal: ac.signal });
    clearTimeout(timer);
    if (!r.ok) return null;
    const list = await r.json();
    return Array.isArray(list) ? list : null;
  } catch { return null; }
}

// 每条 GUI 通道「能干活」的判据。输入框只作提示（界面改版不该让整条通道判死），
// 页面与模式才是硬判据 —— 2026-12-05 豆包就是栽在模式上。
const GUI = {
  trae: { port: 9222, url: 'solo-lite', editor: 'div.tiptap.ProseMirror, .monaco-editor',
    fix: '启动 Trae 时带 --remote-debugging-port=9222；页面必须是 solo-lite（attachUrl 按 URL 子串匹配）' },
  workbuddy: { port: 9224, url: 'app.asar', editor: 'div[data-slate-editor="true"]',
    fix: '用 C:\\Users\\kkk\\.dsh\\tools\\workbuddy-debug.cmd 启动（内含 WORKBUDDY_REMOTE_DEBUGGING_PORT=9224），并保持登录' },
  doubao: { port: 9232, url: 'doubao-chat', editor: 'div.tiptap.ProseMirror',
    mode: { expr: 'document.body && document.body.innerText.indexOf(\'新工作任务\') >= 0', ok: '工作模式',
      fix: '把豆包左侧「豆包/工作」切到「工作」，执行目标选「本地电脑」（对话模式下工具被禁用）' },
    fix: '启动时带 --remote-debugging-port=9232（exe：D:\\code app\\ai code\\doubao\\app\\Doubao.exe）' },
  qwen: { port: 9234, url: 'renderer/index.html', editor: 'textarea, div[contenteditable="true"], div.ProseMirror',
    fix: '启动千问办公时带 --remote-debugging-port=9234（exe：D:\\code app\\ai code\\Qwen work\\QwenWorkCN\\2.3.4-26113001\\QwenWorkCN.exe）' },
};

async function guiCheck(lane) {
  const cfg = GUI[lane];
  const checks = [];
  const list = await cdpList(cfg.port);
  if (!list) {
    checks.push({ name: 'CDP ' + cfg.port, ok: false, detail: '端口连不上（客户端没开调试模式或没启动）' });
    return { checks, fix: cfg.fix };
  }
  checks.push({ name: 'CDP ' + cfg.port, ok: true, detail: '在听' });
  const t = list.find((x) => x.type === "page" && String(x.url || "").includes(cfg.url));
  if (!t || !t.webSocketDebuggerUrl) {
    checks.push({ name: '页面 ' + cfg.url, ok: false, detail: '没有匹配的页面（共 ' + list.length + ' 个 target）' });
    return { checks, fix: cfg.fix };
  }
  checks.push({ name: '页面 ' + cfg.url, ok: true, detail: String(t.title || '').slice(0, 30) || '（无标题）' });
  let c = null;
  try {
    c = await new CDP(t.webSocketDebuggerUrl).connect();
    if (cfg.mode) {
      let modeOk = false;
      for (let i = 0; i < 3; i++) {
        modeOk = String(await c.js(cfg.mode.expr)) === "true";
        if (modeOk) break;
        await sleep(500);
      }
      checks.push({ name: cfg.mode.ok, ok: modeOk, detail: modeOk ? '已是工作模式' : '不是工作模式（工具会被禁用）' });
      if (!modeOk) return { checks, fix: cfg.mode.fix };
    }
    if (cfg.editor) {
      const sel = JSON.stringify(cfg.editor);
      const hasEditor = String(await c.js("!!document.querySelector(" + sel + ")")) === "true";
      checks.push({ name: '输入框', ok: true, detail: hasEditor ? '在' : '没找到（' + cfg.editor + '）—— 可能改版了，派活前先跑 atwo selftest --lane ' + lane + ' --refresh' });
    }
    return { checks, fix: cfg.fix };
  } catch (e) {
    checks.push({ name: 'CDP 求值', ok: false, detail: String((e && e.message) || e).slice(0, 90) });
    return { checks, fix: cfg.fix };
  } finally { if (c) try { c.close(); } catch {} }
}

/** 单条通道自测。永不抛异常：探活失败本身就是一条结论。 */
export async function selftestLane(lane, opts = {}) {
  const id = String(lane || "").trim();
  if (!id) return { lane: '', ok: false, checks: [{ name: '通道名', ok: false, detail: '空' }], fix: '给一个通道 id' };
  const hit = cache.get(id);
  if (!opts.refresh && hit && Date.now() - hit.at < (Number(opts.ttlMs) || SELFTEST_TTL_MS)) return Object.assign({}, hit.result, { cached: true });
  let out;
  try {
    if (GUI[id]) {
      const g = await guiCheck(id);
      const ok = g.checks.every((x) => x.ok);
      out = { lane: id, ok, checks: g.checks, fix: ok ? null : g.fix };
    } else if (id === "codebuddy") {
      // 判据取适配层真正 spawn 的东西（node + 解压版 CLI + 凭据目录），
      // 不取 PATH 里的 cbc —— 这台机器上 codebuddy 从来不是从 PATH 起的。
      const fs = await import('node:fs');
      const os = await import('node:os');
      const path = await import('node:path');
      const node = process.env.CODEBUDDY_NODE || 'C:\\Users\\kkk\\.dsh\\dsh-runtimes\\dsh-primary-runtime\\dependencies\\node\\bin\\node.exe';
      const cli = process.env.CODEBUDDY_CLI || 'C:\\Users\\kkk\\Tools\\codebuddy-cli\\package\\bin\\codebuddy';
      const cred = path.join(os.homedir(), '.codebuddy', 'app');
      const checks = [
        { name: 'node 运行时', ok: fs.existsSync(node), detail: fs.existsSync(node) ? node : '缺 ' + node },
        { name: 'CLI 入口', ok: fs.existsSync(cli), detail: fs.existsSync(cli) ? cli : '缺 ' + cli },
        { name: '登录凭据 ~/.codebuddy/app', ok: fs.existsSync(cred), detail: fs.existsSync(cred) ? '有' : '没有（跑一次 cbc 后 /login）' },
      ];
      const ok = checks.every((c) => c.ok);
      out = { lane: id, ok, checks, fix: ok ? null : '修上面没打勾的那一项：CLI 解压到 C:\\Users\\kkk\\Tools\\codebuddy-cli，凭据靠跑一次 cbc 后 /login' };
    } else if (id === "codex") {
      const p = probeCodex();
      const forced = String(process.env.CODEX_LANE || "") === "1";
      const ok = probeOk(p) && forced;
      out = { lane: id, ok, checks: [{ name: 'app-server 可用', ok: probeOk(p), detail: probeWhy(p) }, { name: 'CODEX_LANE=1', ok: forced, detail: forced ? '已显式开启' : '未开启（默认不派它）' }], fix: !probeOk(p) ? '修 app-server（实测 os error 5：修/装 Codex CLI）' : (forced ? null : '要用它：设 CODEX_LANE=1') };
    } else if (id === "qoder") {
      const p = await probeQoder();
      out = { lane: id, ok: probeOk(p), checks: [{ name: 'qoder CLI 可用', ok: probeOk(p), detail: probeWhy(p) }], fix: probeOk(p) ? null : '打开 Qoder CLI 登录一次（qoderclicn.exe），再 atwo selftest --lane qoder --refresh' };
    } else if (id === "ollama") {
      const p = await probeOllama();
      out = { lane: id, ok: probeOk(p), checks: [{ name: 'HTTP 127.0.0.1:11434', ok: probeOk(p), detail: probeWhy(p) }], fix: p.ok ? null : '按需启动 ollama（C:\\Users\\kkk\\.dsh\\tools\\local-ai\\ask.ps1 内置拉起，或 ollama serve）' };
    } else if (id === "deepseek") {
      const p = await probeDeepSeek();
      out = { lane: id, ok: probeOk(p), checks: [{ name: 'DeepSeek API', ok: probeOk(p), detail: probeWhy(p) }], fix: p.ok ? null : '配 DEEPSEEK_API_KEY（或 ~/.dsh 里的凭据文件），再 atwo selftest --lane deepseek --refresh' };
    } else if (id === "doubao" || id === "workbuddy" || id === "qwen") {
      const g = await guiCheck(id);
      let layer = { ok: true, detail: "适配层可用" };
      try {
        if (id === "doubao") layer = await doubaoDoctor();
        else if (id === "workbuddy") layer = await workbuddyDoctor();
        else layer = await probeQwen();
      } catch (e) { layer = { ok: false, detail: String((e && e.message) || e).slice(0, 90) }; }
      const checks = [{ name: "适配层", ok: probeOk(layer), detail: probeWhy(layer) }].concat(g.checks);
      const ok = checks.every((x) => x.ok);
      out = { lane: id, ok, checks, fix: ok ? null : g.fix };
    } else {
      out = { lane: id, ok: false, checks: [{ name: '已知通道', ok: false, detail: '没有这条通道的自测项' }], fix: '通道 id 打错了？atwo lane list 看现有通道' };
    }
  } catch (e) {
    out = { lane: id, ok: false, checks: [{ name: '自测', ok: false, detail: String((e && e.message) || e).slice(0, 100) }], fix: '自测本身抛错，先看这条报错' };
  }
  cache.set(id, { at: Date.now(), result: out });
  return out;
}

/** 全部通道自测（并发跑，单条失败不影响其他）。 */
export async function selftestAll(lanes, opts = {}) {
  const ids = Array.isArray(lanes) && lanes.length ? lanes : Object.keys(GUI).concat(["codebuddy", "codex", "qoder", "ollama", "deepseek"]);
  const results = await Promise.all(ids.map((l) => selftestLane(l, opts)));
  const ready = results.filter((r) => r.ok).map((r) => r.lane);
  const unready = results.filter((r) => !r.ok);
  return { ok: unready.length === 0, results, ready, unready };
}

export function formatSelftest(r) {
  const lines = [];
  for (const x of r.results) {
    lines.push((x.ok ? '  ✓ ' : '  ✗ ') + x.lane.padEnd(10) + (x.ok ? '能干活' : '配好才能用') + (x.cached ? '（缓存）' : ''));
    for (const c of x.checks) if (!c.ok) lines.push("      ✗ " + c.name + "：" + c.detail);
    if (!x.ok && x.fix) lines.push("      → 怎么修：" + x.fix);
  }
  lines.push("");
  // unready 允许由调用方给（CLI 的 --lane 分支只填 results），这里现算，避免格式化函数被形状差异搞崩。
  const unready = Array.isArray(r.unready) ? r.unready : (r.results || []).filter((x) => !x.ok);
  lines.push(r.ok ? '✓ 全部通道自测通过' : '✗ ' + unready.length + ' 条通道没配好：' + unready.map((x) => x.lane).join(' / '));
  return lines.join("\n");
}

/**
 * 派活前的闸门：只留下自测通过的通道；被摘掉的必须说出来（不静默降级）。
 * opts.allowUnverified=true 时候不过闸（自测工具自己、或人明确要试一条没配好的通道）。
 */
export async function gateLanes(lanes, opts = {}) {
  if (opts.allowUnverified) return { ready: lanes.slice(), dropped: [], bypassed: true };
  const uniq = [...new Set(lanes)];
  const results = await Promise.all(uniq.map((l) => selftestLane(l, opts)));
  const map = new Map(results.map((r) => [r.lane, r]));
  const ready = [];
  const dropped = [];
  for (const l of lanes) {
    const r = map.get(l);
    if (r && r.ok) ready.push(l);
    else if (!dropped.some((d) => d.lane === l)) dropped.push({ lane: l, why: r ? (r.checks.filter((c) => !c.ok).map((c) => c.name + "：" + c.detail).join("；") || "自测不过") : "没有自测项", fix: r && r.fix });
  }
  return { ready, dropped, bypassed: false };
}
