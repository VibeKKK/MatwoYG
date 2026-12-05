// Qoder CLI CN 驱动 —— 2026-11-19 新接入（用户提供的第三个真 CLI 通道）
//
// 为什么值得接：它的命令行形态跟 codebuddy 几乎一样 ——
//   `-p/--print` 非交互、`--permission-mode bypass_permissions`、`--tools` 限工具、`-w` 指定工作目录。
// 这三点决定它能当「写手」用（能读能写），而不像 GUI 通道只能当评审。
//
// 当前唯一阻塞：未登录。`Not logged in · Please run /login`（2026-11-19 实测）。
// 登录必须在 Qoder 客户端里做一次（浏览器 OAuth），命令行无法代办。
// 未登录时 askQoder 会抛明确错误，探活判 ready=false —— 绝不假装通道可用。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// QwenWorkCN 的版本目录名形如 2.3.4-26113001。升级会换目录名，所以按版本号取最大的一层，
// 而不是把版本写死（写死的话客户端一升级，默认路径就指向一个不存在的目录）。
const QODER_ROOT = 'D:\\code app\\ai code\\Qwen work\\QwenWorkCN';

function versionRank(name) {
  const m = String(name).match(/^(\d+(?:\.\d+)*)/);
  return m ? m[1].split('.').map(Number) : null;
}

function cmpVersion(a, b) {
  const va = versionRank(a) || [];
  const vb = versionRank(b) || [];
  for (let i = 0; i < Math.max(va.length, vb.length); i += 1) {
    const d = (va[i] || 0) - (vb[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

function latestQoderExe() {
  let dirs = [];
  try {
    dirs = fs.readdirSync(QODER_ROOT, { withFileTypes: true })
      .filter((d) => d.isDirectory() && versionRank(d.name))
      .map((d) => d.name)
      .sort(cmpVersion)
      .reverse();
  } catch { return ''; }
  for (const name of dirs) {
    const exe = path.join(QODER_ROOT, name, 'resources', 'bin', 'qoderclicn.exe');
    if (fs.existsSync(exe)) return exe;
  }
  return dirs.length ? path.join(QODER_ROOT, dirs[0], 'resources', 'bin', 'qoderclicn.exe') : '';
}

/** 解析好的可执行文件路径：QODER_CLI 优先，否则取 QwenWorkCN 下版本号最大的目录。 */
export const QODER_EXE = process.env.QODER_CLI || latestQoderExe();

export const meta = {
  name: 'qoder',
  kind: 'cli-agent',
  transport: 'cli',
  port: 'stdin',
  strengths: ['能读能写（canRead）', '--print 非交互', '可限工具'],
  costModel: 'Qoder 账号额度',
};

/** 跑一次 CLI；退出码非 0 也返回，由调用方判断 */
function runCli(args, opts = {}) {
  const { cwd, timeoutMs = 300000, stdinData = null } = opts;
  return new Promise((resolve) => {
    const e = { ...process.env };
    delete e.ELECTRON_RUN_AS_NODE;
    delete e.NODE_OPTIONS;
    const child = spawn(QODER_EXE, args, {
      cwd: cwd || process.cwd(),
      env: e,
      shell: false,
      windowsHide: true,
      stdio: [stdinData == null ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    });
    if (stdinData != null && child.stdin) {
      child.stdin.on('error', () => { /* 子进程提前退出时写 stdin 会 EPIPE */ });
      child.stdin.end(String(stdinData));
    }
    let out = '', err = '', done = false;
    const finish = (code, extra = {}) => {
      if (done) return; done = true; clearTimeout(t);
      resolve({ code, out, err, ...extra });
    };
    child.stdout.on('data', (d) => { out += d.toString('utf8'); });
    child.stderr.on('data', (d) => { err += d.toString('utf8'); });
    child.on('error', (e2) => finish(-1, { spawnError: e2.message }));
    child.on('close', (code) => finish(code ?? -1));
    const t = setTimeout(() => { try { child.kill(); } catch { } finish(-2, { timedOut: true }); }, timeoutMs);
  });
}

const NOT_LOGGED = /not logged in|please run \/login|未登录/i;

/** 探活：不真调模型，只看 CLI 起不起得来、凭据在不在 */
export async function probeQoder() {
  const r = await runCli(['-p', '--no-session-persistence', 'ping'], { timeoutMs: 60000 });
  const all = (r.out || '') + (r.err || '');
  if (r.spawnError) return { available: false, why: ' 起不来：' + r.spawnError.slice(0, 120) };
  if (NOT_LOGGED.test(all)) return { available: false, why: '未登录（在 Qoder 客户端里 /login 一次即可）' };
  if (r.timedOut) return { available: false, why: '60s 无响应' };
  return { available: r.code === 0, why: r.code === 0 ? '' : 'exit ' + r.code + '：' + all.slice(0, 120) };
}

/**
 * 问一次。prompt 一律走 stdin —— Windows 命令行上限约 32767 字符，
 * 父审/变异提示常常更长，直接当参数会 ENAMETOOLONG（codebuddy 那边踩过，三票全丢）。
 */
export async function askQoder(prompt, opts = {}) {
  const { cwd, timeoutMs = 300000, model, tools } = opts;
  const args = ['-p', '--permission-mode', 'bypass_permissions', '--no-session-persistence', '--thinking', 'disabled', '-m', String(model || process.env.QODER_MODEL || 'Fast')];
  if (cwd && fs.existsSync(cwd)) args.push('-w', cwd); // 2026-12-01：不存在的 cwd 会让 CLI 直接 exit 42 且零输出（fanout 子会话的 worktree 会传进来）
  if (tools) args.push('--tools', tools);
  if (model) args.push('-m', model);
  const safeCwd = (cwd && fs.existsSync(cwd)) ? cwd : undefined; // 不存在的 cwd 会让 spawn 直接 ENOENT（fanout 子会话传 worktree）
  let r = await runCli(args.concat([prompt]), { cwd: safeCwd, timeoutMs });
  if ((!r.out || !String(r.out).trim()) && !r.timedOut && !r.spawnError) {
    r = await runCli(args, { cwd: safeCwd, timeoutMs, stdinData: prompt }); // 位置参数没吐出东西时退回 stdin
  }
  const text = String(r.out || '').trim();
  const all = text + (r.err || '');
  if (NOT_LOGGED.test(all)) throw new Error('qoder 通道未登录：在 Qoder 客户端里 /login 一次，命令行无法代办');
  if (r.spawnError) throw new Error('qoder 起不来：' + r.spawnError);
  if (r.timedOut) throw new Error('qoder 超时（' + timeoutMs + 'ms）');
  if (!text) throw new Error('qoder 没有输出（exit ' + r.code + '）：' + String(r.err || '').slice(0, 200));
  return { ok: true, addedText: text, text, code: r.code };
}