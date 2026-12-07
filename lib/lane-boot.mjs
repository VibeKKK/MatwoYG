// lib/lane-boot.mjs —— 派活前把通道自己拉起来。
//
// 为什么有这个文件（2026-12-07 用户令）：
//   四个 GUI 通道的 ensure 函数早就写好了（trae / workbuddy / doubao / qwen），
//   但没有一个被 fanout 调用过。于是派活时通道没开 → 每路等满超时 → 报「通道失败」。
//   这跟「codebuddy 撞 180s、而修复只接到了 swarm」是同一类问题：能力齐了，没接线。
//
// 六条约束：
//   1) 幂等：端口已在就立刻返回，不重启（ensureXxx 自己判）。
//   2) **不许为了开端口而关掉用户正在用的窗口**（2026-12-07 实测踩到的真风险）：
//      Trae 正开着 11 个进程，但 9222 没监听 —— 因为它是被用户正常启动的，没带
//      --remote-debugging-port。这时去 ensure 只会启一个被单实例锁吞掉的第二进程，
//      然后等满 90s 超时；而「重启它」等于关掉用户正在编辑的东西。
//      → 进程在、端口不在：如实报「需要你重开它」，绝不自己动手。
//      唯一例外：显式 ATWO_BOOT_RESTART=1（用户说了可以关）。
//   3) 拉起失败不许拦住派活：它只提高成功率，不是闸门。
//   4) 只拉用户点了名的通道，不顺手拉起没在用的 App。
//   5) GUI 串行拉：Electron 同时起多个互相抢焦点，且每个 10–40s。
//   6) HTTP/CLI 通道不需要「拉起」：探活不通就如实报，别假装修好了。
//
// 2026-12-07 实测端口与进程名：
//   trae 9222（不是 9223，2026-12-01 定案；进程名 "Trae CN.exe"，会有十几个）
//   workbuddy 9224（进程名实际是 "WorkBuddy-app.exe"，不是 "WorkBuddy.exe"）
//   doubao 9232 · qwen 9234 · ollama 11434
import path from 'node:path';
import fs from 'node:fs';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';

const OLLAMA_APP = process.env.OLLAMA_APP_EXE
  || 'C:\\Users\\kkk\\AppData\\Local\\Programs\\Ollama\\ollama app.exe';
const CODEBUDDY_CLI = process.env.CODEBUDDY_CLI
  || 'C:\\Users\\kkk\\Tools\\codebuddy-cli\\package\\bin\\codebuddy';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const bootWait = () => Number(process.env.ATWO_BOOT_WAIT_MS || 90000);
const mayRestart = () => process.env.ATWO_BOOT_RESTART === '1';

/** 端口在不在听。比 HTTP 探活更底层：有的 App 只开 CDP 不开 HTTP 首页。 */
export function portOpen(port, timeoutMs = 400) {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port });
    let settled = false;
    const fin = (v) => { if (!settled) { settled = true; try { s.destroy(); } catch { /* ignore */ } resolve(v); } };
    s.setTimeout(timeoutMs);
    s.once('connect', () => fin(true));
    s.once('timeout', () => fin(false));
    s.once('error', () => fin(false));
  });
}

/** 一次拿全进程列表（小写）。别按 IMAGENAME 精确匹配：真名和记忆里的名字经常不一致。 */
export function processList() {
  try {
    const out = execFileSync('tasklist', ['/NH'], { windowsHide: true, timeout: 8000, encoding: 'utf8' });
    return String(out).toLowerCase();
  } catch {
    return '';
  }
}

const GUI = {
  trae: {
    port: 9222,
    hint: 'trae',
    label: 'Trae CN',
    ensure: async () => (await import('../agents/trae.mjs')).ensureTrae({ waitMs: bootWait() }),
  },
  workbuddy: {
    port: 9224,
    hint: 'workbuddy',
    label: 'WorkBuddy',
    ensure: async () => (await import('../agents/workbuddy.mjs')).ensureWorkbuddy({ waitMs: bootWait() }),
  },
  doubao: {
    port: 9232,
    hint: 'doubao',
    label: '豆包',
    ensure: async () => (await import('../agents/doubao.mjs')).ensureDoubao({}),
  },
  qwen: {
    port: 9234,
    hint: 'qwen',
    label: '千问办公',
    ensure: async () => (await import('../agents/qwen.mjs')).ensureQwen({}),
  },
};

const SERVICES = {
  ollama: {
    exe: OLLAMA_APP,
    label: 'Ollama',
    waitMs: Number(process.env.ATWO_OLLAMA_BOOT_WAIT_MS || 45000),
    probe: async () => {
      const m = await import('../agents/ollama.mjs');
      const r = await m.probeOllama(2500);
      return !!(r && r.available === true);
    },
  },
};

const CLI_CHECKS = {
  codebuddy: async () => {
    const p = path.resolve(CODEBUDDY_CLI);
    return fs.existsSync(p)
      ? { ok: true, why: 'CLI 在（登录态由 codebuddy 自己维护，跑不通它会报）' }
      : { ok: false, why: '找不到 codebuddy CLI：' + p };
  },
  qoder: async () => {
    const m = await import('../agents/qoder.mjs');
    const r = await m.probeQoder();
    return { ok: !!(r && r.available), why: (r && r.why) || '' };
  },
  codex: async () => {
    const m = await import('../agents/codex.mjs');
    const r = await m.probeCodex();
    return { ok: !!(r && r.available), why: (r && r.why) || '' };
  },
  deepseek: async () => {
    const m = await import('../agents/deepseek.mjs');
    const r = await m.probeDeepSeek();
    return { ok: !!(r && r.available), why: (r && r.why) || '' };
  },
};

/**
 * 拉一个通道。永远是「尽力」，永不抛。
 * @param {string} lane
 * @param {{onProgress?:Function, capMs?:number, procs?:string}} opts procs = 预先取好的进程列表（小写）
 * @returns {{lane:string, ok:boolean, started:boolean, why:string, ms:number, kind:string, needsManual?:boolean}}
 */
export async function bootLane(lane, { onProgress = null, capMs = null, procs = null } = {}) {
  const t = Date.now();
  const done = (patch) => {
    const out = { lane, ok: false, started: false, why: '', ms: Date.now() - t, kind: 'unknown', ...patch };
    if (onProgress) onProgress({ phase: 'lane-boot', ...out });
    return out;
  };

  try {
    // ── GUI ────────────────────────────────────────────────
    if (GUI[lane]) {
      const g = GUI[lane];
      if (await portOpen(g.port)) {
        return done({ kind: 'gui', ok: true, started: false, why: '本来就在跑（' + g.port + ' 已监听）' });
      }
      const list = procs == null ? processList() : procs;
      const running = !!(list && list.includes(g.hint));
      if (running && !mayRestart()) {
        // 关键分支：进程在、端口不在 → 它是被正常启动的，没带调试端口。
        // 去 ensure 只会起一个被单实例锁吞掉的第二进程然后等满超时；重启它等于关掉用户的窗口。
        return done({
          kind: 'gui', needsManual: true,
          why: g.label + ' 开着但调试端口 ' + g.port + ' 没开 —— 要你重开一次它才会带端口。我没动它（重启会关掉你正在用的窗口）',
        });
      }
      const p = g.ensure();
      const r = await (capMs ? Promise.race([p, sleep(capMs).then(() => ({ __timeout: true }))]) : p);
      if (r && r.__timeout) return done({ kind: 'gui', why: g.label + ' 拉起超时 ' + capMs + 'ms，不等了' });
      if (r && r.error) return done({ kind: 'gui', why: g.label + ' 拉起失败：' + String(r.error.message || r.error).slice(0, 160) });
      const started = !!(r && (r.started || r.restarted));
      const up = await portOpen(g.port, 1200);
      return done({
        kind: 'gui', ok: up, started,
        why: up ? (started ? '已拉起来' : '本来就在跑') : (g.label + ' 起不来（' + g.port + ' 仍无监听）'),
      });
    }

    // ── 服务型（ollama）────────────────────────────────────
    if (SERVICES[lane]) {
      const svc = SERVICES[lane];
      if (await svc.probe().catch(() => false)) {
        return done({ kind: 'service', ok: true, started: false, why: '本来就在跑' });
      }
      if (!fs.existsSync(svc.exe)) {
        return done({ kind: 'service', needManual: true, why: '找不到可执行文件：' + svc.exe });
      }
      try {
        // detached + unref：不能挂在派活进程树上，否则派活结束它就被回收（2026-11-03 踩过三次）
        const child = spawn(svc.exe, [], { detached: true, stdio: 'ignore', windowsHide: true });
        child.unref();
      } catch (e) {
        return done({ kind: 'service', why: '启动失败：' + String(e.message || e).slice(0, 140) });
      }
      const deadline = Date.now() + svc.waitMs;
      while (Date.now() < deadline) {
        await sleep(700);
        if (await svc.probe().catch(() => false)) {
          return done({ kind: 'service', ok: true, started: true, why: '已拉起来（' + Math.round((Date.now() - t) / 1000) + 's）' });
        }
      }
      return done({ kind: 'service', started: true, why: '拉起来了但 ' + Math.round(svc.waitMs / 1000) + 's 内没就绪（8B 首次装载偏慢）' });
    }

    // ── CLI ────────────────────────────────────────────────
    if (CLI_CHECKS[lane]) {
      const r = await CLI_CHECKS[lane]();
      return done({ kind: 'cli', ok: !!r.ok, why: r.why || '' });
    }

    return done({ why: '这个通道没有拉起实现（不是 GUI / 服务 / CLI 三者之一）' });
  } catch (e) {
    return done({ why: String(e && e.message ? e.message : e).slice(0, 160) });
  }
}

/**
 * 拉一批通道。GUI 串行（抢焦点），服务与 CLI 并行。
 * @returns {{results:Array, guiStarted:number, failed:Array, needManual:Array}}
 */
export async function bootLanes(lanes, { onProgress = null, perLaneCapMs = 120000 } = {}) {
  const ids = [...new Set((lanes || []).filter(Boolean))];
  const gui = ids.filter((l) => GUI[l]);
  const rest = ids.filter((l) => !GUI[l]);
  const procs = gui.length ? processList() : '';

  const results = [];
  results.push(...await Promise.all(rest.map((l) => bootLane(l, { onProgress, capMs: perLaneCapMs }))));
  for (const l of gui) {
    results.push(await bootLane(l, { onProgress, capMs: perLaneCapMs, procs }));
  }
  results.sort((a, b) => ids.indexOf(a.lane) - ids.indexOf(b.lane));

  return {
    results,
    guiStarted: results.filter((r) => r.kind === 'gui' && r.started).length,
    failed: results.filter((r) => !r.ok),
    needManual: results.filter((r) => r.needsManual),
  };
}

/** 一行摘要，给 CLI 打在派活之前。要人动手的必须单独标出来。 */
export function formatBoot(summary) {
  if (!summary || !summary.results || !summary.results.length) return '';
  const okLine = summary.results
    .map((r) => (r.ok ? r.lane + (r.started ? '(已拉起)' : '') : r.lane + '✗'))
    .join(' · ');
  const fail = summary.failed.filter((r) => !r.needsManual);
  const manual = summary.needManual || [];
  return '  · 通道预检 ' + okLine
    + (fail.length ? '\n  ⚠ ' + fail.map((r) => r.lane + '：' + (r.why || '未知原因')).join('\n  ⚠ ') : '')
    + (manual.length ? '\n  ⚠ 要你动手：' + manual.map((r) => r.why).join('；') : '');
}

export const BOOTABLE = Object.keys(GUI);
export const SERVICE_LANES = Object.keys(SERVICES);
export const bootPorts = Object.fromEntries(Object.entries(GUI).map(([k, v]) => [k, v.port]));
