// lib/drift.mjs —— 「今天会拦住你的，但你现在不会去看」。
//
// 为什么单独一层：doctor 现在只回答「通道能不能连」。
// 而真正让人出一身汗的是签到没了、端口被占、产物攒成没人读的垃圾 ——
// 这些不会让任何东西当场报错，只会让某天突然不能干活，然后花半天找原因。
//
// 判据（三条全满足才进这张表，防止这里变成大杂烩）：
//   1) 它会失效（不会失效的不需要检查）
//   2) 失效能被机器发现（发现不了的只能写进文档）
//   3) 修法能写成「试 A → 试 B → 报需要人做什么」
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

export const PORT_PROBES = [
  { port: 11434, what: 'ollama 本地模型' },
  { port: 9224, what: 'WorkBuddy CDP' },
  { port: 18899, what: 'Kilo 免费网关' },
];

/** 探一个本地端口是否在听。不开连接就发数据，只握手 —— 探测不该改变对方状态。 */
export function probePort(port, timeoutMs = 400) {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port });
    let done = false;
    const end = (ok) => { if (done) return; done = true; try { s.destroy(); } catch { /* 已经关了 */ } resolve(ok); };
    s.setTimeout(timeoutMs);
    s.once('connect', () => end(true));
    s.once('timeout', () => end(false));
    s.once('error', () => end(false));
  });
}

/** 签到账的最后一条。坏行返回 null 而不是抛错 —— 自检不该因为脏数据崩掉。 */
export function lastSignin(cwd) {
  let raw;
  try { raw = fs.readFileSync(path.join(cwd, 'memory', 'signin.jsonl'), 'utf8'); } catch { return null; }
  const lines = raw.split(/\r?\n/).filter(Boolean);
  if (!lines.length) return null;
  try { return JSON.parse(lines[lines.length - 1]); } catch { return null; }
}

/** 今天签了没、谁签不下来。ALREADY 算签过（不是失败）。 */
export function signinDrift(cwd, today = new Date()) {
  const r = lastSignin(cwd);
  if (!r) return { id: 'signin', ok: false, line: '从没签过（没有 memory/signin.jsonl）', fix: 'atwo signin' };
  const at = r.at ? new Date(r.at) : null;
  if (!at || at.toDateString() !== today.toDateString()) {
    return { id: 'signin', ok: false, line: '今天还没签（上次 ' + (r.at || '?') + '）', fix: 'atwo signin' };
  }
  const all = r.results || [];
  const bad = all.filter((x) => x.state === 'BLOCKED' || x.state === 'FAIL');
  const good = all.length - bad.length;
  return {
    id: 'signin',
    ok: bad.length === 0,
    line: good + ' 正常 / ' + bad.length + ' 有问题' + (bad.length ? '：' + bad.map((b) => b.provider + '·' + b.state).join('、') : ''),
    fix: bad.length ? '凭据加密的通道只能走 CDP（WORKBUDDY_REMOTE_DEBUGGING_PORT=9224）；503 是对方风控挂了，等' : null,
  };
}

/** 产物堆：攒了多少批次、最近一批什么时候。没人读的产物不是资产，是负债。 */
export function pileDrift(cwd) {
  const dir = path.join(cwd, '.atw', 'fanout');
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => !n.startsWith('.')); } catch { return { id: 'pile', ok: true, line: '没有 .atw/fanout（还没派过活）', fix: null }; }
  let newest = null;
  for (const n of names) {
    try { const st = fs.statSync(path.join(dir, n)); if (!newest || st.mtime > newest) newest = st.mtime; } catch { /* 目录刚被删 */ }
  }
  const days = newest ? Math.floor((Date.now() - newest.getTime()) / 86400000) : null;
  return {
    id: 'pile',
    ok: names.length < 400,
    line: names.length + ' 批产物' + (days == null ? '' : ' · 最近一批 ' + days + ' 天前'),
    fix: names.length >= 400 ? '该清了：老批次里能被引用的先立标，其余归档' : null,
  };
}

/** 组合：一次问完所有「会悄悄失效」的东西。 */
export async function checkDrifts(cwd, opts = {}) {
  const today = opts.today || new Date();
  const items = [signinDrift(cwd, today), pileDrift(cwd)];
  for (const p of (opts.ports || PORT_PROBES)) {
    const up = await probePort(p.port, opts.timeoutMs || 400);
    items.push({ id: 'port-' + p.port, ok: up, line: p.what + ' ' + (up ? '在听' : '没在听（' + p.port + '）'), fix: up ? null : '按需拉起；本地通道掉了就得靠云端，配额一满就全停' });
  }
  return { items, bad: items.filter((i) => !i.ok).length };
}

export function formatDrifts(r) {
  const lines = ['会悄悄失效的（不会当场报错，只会让某天突然不能干活）：'];
  for (const i of r.items) lines.push('  ' + (i.ok ? '✓' : '✗') + ' ' + i.line + (i.fix ? N_L + '    ' + i.fix : ''));
  return lines.join('\n');
}
const N_L = String.fromCharCode(10);