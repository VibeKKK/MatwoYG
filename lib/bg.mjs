// lib/bg.mjs —— 后台任务：把一次 atwo 跑成「起完就返回」，日志与 meta 落 .atw/jobs/。
//
// 为什么不用一行 spawn 解决：**meta 是跑完之后才写得出来的**。
// 父进程 spawn 完立刻 process.exit，谁来写「exit 0 / exit 5 / 用时多久」？
// 所以是两段式：父进程起一个 runner（本文件的 --run 分支，detached + unref），
// runner 再去跑 atwo.mjs，把 stdout/stderr 全量 pipe 进 <jobId>.log，close 时落 meta。
// 同一个文件两副身份，是为了不新增第三个文件 —— 这个仓库的 lib/ 已经 230 个了。
//
// 另一条必须照做的老经验（插件层注释原文）：
//   「detached + stdio:'ignore' 时 spawn 失败是静默的（历史上丢过任务）—— 落一份失败 meta」。
// 所以 startBg 会等一次 spawn/error 竞速再 unref，失败也写 meta，绝不"看起来起来了"。
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const NL = String.fromCharCode(10);

/** 目录约定：.atw/jobs 是既有事实，不要另起炉灶。 */
export function jobsDir(mgDir) {
  return path.join(String(mgDir), '.atw', 'jobs');
}

/** 既有命名：20261118-030657-n6zd（本地时间 + 4 位 base36 随机）。 */
export const JOB_ID_RE = /^\d{8}-\d{6}-[a-z0-9]{4}$/;

const pad2 = (v) => String(v).padStart(2, '0');

function stampLocal(d = new Date()) {
  return String(d.getFullYear()) + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '-' +
    pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds());
}

function rand4() {
  // 和 .atw/jobs 里既有的那批同一个算法（Math.random().toString(36).slice(2,6)）
  return Math.random().toString(36).slice(2, 6).padEnd(4, '0');
}

/** jobId 撞了就重摇（同一秒连起两个任务时会撞）。 */
function newJobId(dir) {
  for (let i = 0; i < 8; i++) {
    const id = stampLocal() + '-' + rand4();
    if (!fs.existsSync(path.join(dir, id + '.json'))) return id;
  }
  return stampLocal() + '-' + rand4() + 'x';
}

/** jobId 前缀就是本地时间，meta 丢了也能排出个大概（不要因为缺字段就把它当垃圾丢掉）。 */
function idToIso(jobId) {
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-/.exec(String(jobId || ''));
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function readMeta(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
}

function writeMeta(p, obj) {
  // 先写临时文件再 rename：读到半截 JSON 的读方（atwo jobs 正好在此时被叫起）会当成坏 meta。
  const tmp = p + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + NL);
  fs.renameSync(tmp, p);
}

/** JSON 尾巴解析：先整体解，再从后往前逐个 '{' 起点试（最多回退 40 个）。 */
function lastJson(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  try { return JSON.parse(t); } catch { /* 落下去找 */ }
  const starts = [];
  for (let i = t.length - 1; i >= 0 && starts.length < 40; i--) if (t.charCodeAt(i) === 123) starts.push(i);
  for (const i of starts) {
    try { return JSON.parse(t.slice(i)); } catch { /* 下一个起点 */ }
  }
  return null;
}

/**
 * 起一个后台任务。**立刻返回**，不等它跑完。
 * 返回 { jobId, logPath, metaPath, ok, error? }；ok:false 表示「连 runner 都没起来」。
 */
export async function startBg({ mgDir, verb, args = [] }) {
  const dir = jobsDir(mgDir);
  fs.mkdirSync(dir, { recursive: true });
  const jobId = newJobId(dir);
  const logPath = path.join(dir, jobId + '.log');
  const metaPath = path.join(dir, jobId + '.json');
  const flat = (Array.isArray(args) ? args : [args]).map(String);

  // 日志先占位：调用方起完立刻 tail 不该看到 ENOENT。
  fs.writeFileSync(logPath, '');

  const payload = JSON.stringify({ verb: String(verb), args: flat });
  const child = spawn(process.execPath, [SELF, '--run', String(mgDir), jobId, payload], {
    cwd: String(mgDir),
    detached: true,
    windowsHide: true,
    stdio: 'ignore', // 全部由 runner 自己落到 log；父进程不持有任何管道
  });

  // spawn 的错误在下一 tick 才来，而 atwo.mjs 主流程拿到返回值就 process.exit ——
  // 不等这一下，失败 meta 永远写不出去，任务就「静默消失」了。
  const outcome = await new Promise((resolve) => {
    let settled = false;
    const done = (v) => { if (settled) return; settled = true; clearTimeout(timer); child.removeListener('error', onErr); resolve(v); };
    const onErr = (e) => done({ error: e });
    child.once('error', onErr);
    child.once('spawn', () => done({ spawn: true }));
    const timer = setTimeout(() => done({ spawn: true, slow: true }), 250);
  });

  if (outcome.error) {
    const msg = String((outcome.error && outcome.error.message) || outcome.error);
    writeMeta(metaPath, {
      id: jobId,
      verb: String(verb),
      args: [String(verb), ...flat],
      startedAt: new Date().toISOString(),
      endedAt: new Date().toISOString(),
      code: null,
      ok: false,
      seen: false,
      note: '这是任务的退出码不是验收结论',
      error: msg,
    });
    return { jobId, logPath, metaPath, ok: false, error: msg };
  }

  child.unref();
  return { jobId, logPath, metaPath, ok: true };
}

/**
 * 列任务：只读 meta，不起进程，不读日志。
 * 按 startedAt 倒序（缺字段时退回 jobId 字典序 —— 它本身就是时间前缀）。
 */
export function listJobs(mgDir, limit = 20) {
  const dir = jobsDir(mgDir);
  let names;
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const n of names) {
    if (!n.endsWith('.json')) continue;
    const jobId = n.slice(0, -'.json'.length);
    if (!JOB_ID_RE.test(jobId)) continue; // 不是本约定的文件就不当 job，别把别人的东西读成任务
    const meta = readMeta(path.join(dir, n));
    const argVerb = meta && Array.isArray(meta.args) ? String(meta.args[0] || '') : '';
    const startedAt = (meta && meta.startedAt) || idToIso(jobId);
    const endedAt = (meta && meta.endedAt) || null;
    out.push({
      jobId,
      verb: meta && meta.verb != null ? String(meta.verb) : argVerb,
      startedAt,
      endedAt,
      ok: meta && meta.ok !== undefined ? meta.ok : null,
      code: meta && meta.code !== undefined ? meta.code : null,
      running: !endedAt,
    });
  }
  out.sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')) || String(b.jobId).localeCompare(String(a.jobId)));
  const n = Math.max(1, Math.floor(Number(limit) || 20));
  return out.slice(0, n);
}

/** 读日志尾巴：只读文件末 64KB，几十 MB 的日志也不会被整个读进内存。 */
function tailLines(p, n) {
  let st;
  try { st = fs.statSync(p); } catch { return { lines: [], bytes: 0 }; }
  if (!st.size) return { lines: [], bytes: 0 };
  const len = Math.min(st.size, 64 * 1024);
  const fd = fs.openSync(p, 'r');
  const buf = Buffer.alloc(len);
  try { fs.readSync(fd, buf, 0, len, st.size - len); } finally { fs.closeSync(fd); }
  const lines = buf.toString('utf8').split(/\r?\n/).filter((l) => l.length > 0);
  return { lines: lines.slice(-Math.max(1, n)), bytes: st.size, clipped: len < st.size };
}

/**
 * 查一个任务。**id 不存在时返回 { found:false }，不抛。**
 * 状态：running（endedAt 还是 null）/ done / failed。
 */
export function readJob(mgDir, jobId, opts = {}) {
  const id = String(jobId || '').trim();
  // 先卡格式：jobId 会被拼进路径，不校验等于开了个 ../.. 的相对路径口子。
  if (!JOB_ID_RE.test(id)) return { found: false, jobId: id, reason: 'bad-id' };
  const dir = jobsDir(mgDir);
  const metaPath = path.join(dir, id + '.json');
  const logPath = path.join(dir, id + '.log');
  if (!fs.existsSync(metaPath)) return { found: false, jobId: id, reason: 'no-meta', metaPath, logPath };

  const meta = readMeta(metaPath);
  // 已读标记：只在调用方要 markSeen 且还没标过时才写一次；写失败（只读目录、并发 rename）不许打断查询。
  let seen = !!(meta && meta.seen === true);
  const seenBefore = seen;
  if (opts.markSeen && !seen && meta) {
    try { writeMeta(metaPath, { ...meta, seen: true }); seen = true; } catch { /* 标记写不进去也不影响查任务 */ }
  }
  const startedAt = (meta && meta.startedAt) || idToIso(id);
  const endedAt = (meta && meta.endedAt) || null;
  const ok = meta && meta.ok !== undefined ? meta.ok : null;
  const code = meta && meta.code !== undefined ? meta.code : null;
  const state = !endedAt ? 'running' : ok ? 'done' : 'failed';
  const t = tailLines(logPath, Number(opts.tail) || 20);
  const durationMs = startedAt && endedAt ? Date.parse(endedAt) - Date.parse(startedAt) : null;

  return {
    found: true,
    jobId: id,
    state,
    verb: meta && meta.verb != null ? String(meta.verb) : (meta && Array.isArray(meta.args) ? String(meta.args[0] || '') : ''),
    args: meta && Array.isArray(meta.args) ? meta.args.map(String) : [],
    startedAt,
    endedAt,
    durationMs: Number.isFinite(durationMs) ? durationMs : null,
    ok,
    code,
    seen,
    seenBefore,
    error: (meta && meta.error) || null,
    metaPath,
    logPath,
    logBytes: t.bytes,
    logClipped: !!t.clipped,
    tail: t.lines,
    broken: meta == null, // meta 存在但解析不出来：如实标，不假装查到了
  };
}

// ─────────────────────────── 完成通知 ───────────────────────────
// 后台任务跑完必须吭一声。--bg 的规矩是「立刻返回 jobId，你自己查」，
// 但没有人会天天去物流站问包裹到没到。2026-12-07 实测：18:27 派的三路
// 18:35 就跑完了、结论 REVISE，我 19:45 才在 jobs-brief 里看见 —— 中间
// 70 分钟以为它还在跑。这不是算错，是没人告诉我。
//
// 两件事：
//   ① 落标记 .atw/jobs/.done/<id>.json —— 可靠的那一半，mg status 和
//      jobs-brief 都能读，不依赖任何桌面环境；
//   ② 桌面 toast —— 只给「等了一会儿」或失败的，5 秒完成的任务不打扰人。
//      ATWO_NOTIFY=0 整个关掉。
const NOTIFY_MIN_MS = 60000;

export function humanMs(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  if (ms < 1000) return Math.round(ms) + 'ms';
  if (ms < 60000) return Math.round(ms / 1000) + 's';
  const m = ms / 60000;
  return (m >= 10 ? m.toFixed(0) : m.toFixed(1)) + 'm';
}

export function notifyDone(dir, meta) {
  if (process.env.ATWO_NOTIFY === '0') return;
  const started = Date.parse(meta.startedAt);
  const ended = Date.parse(meta.endedAt);
  const ms = Number.isFinite(started) && Number.isFinite(ended) ? Math.max(0, ended - started) : 0;
  const ok = meta.ok === true;
  const line = (ok ? '✓ ' : '✗ ') + meta.verb +
    (ok ? '' : '（code ' + meta.code + '）') + ' · ' + humanMs(ms);

  try {
    const mark = path.join(dir, '.done', String(meta.id) + '.json');
    fs.mkdirSync(path.dirname(mark), { recursive: true });
    fs.writeFileSync(mark, JSON.stringify({
      id: meta.id, verb: meta.verb, ok, code: meta.code, ms, line, at: meta.endedAt,
    }, null, 2), 'utf8');
  } catch { /* 标记写不出来不影响任务本身的结论 */ }

  if (ok && ms < NOTIFY_MIN_MS) return;

  try {
    const ps = path.join(path.dirname(SELF), '..', 'tools', 'toast.ps1');
    if (!fs.existsSync(ps)) return;
    const p = spawn('powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps, '-Title', line,
       '-Body', 'MG 后台任务完成 · ' + String(meta.id || '')],
      { detached: true, stdio: 'ignore', windowsHide: true });
    p.unref();
  } catch { /* 弹不出来算了，标记文件已经在 */ }
}

// 读「跑完了但还没被看过」的那些标记。mg status 用它把「刚完成 N 个」顶到第一屏。
export function readDoneMarks(mgDir, { withinMs = 12 * 3600 * 1000, limit = 200 } = {}) {
  const dir = path.join(jobsDir(mgDir), '.done');
  let names = [];
  try { names = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { return []; }
  const now = Date.now();
  const out = [];
  for (const f of names) {
    let m = null;
    try { m = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { continue; }
    const at = Date.parse(m.at);
    if (Number.isFinite(at) && withinMs > 0 && now - at > withinMs) continue;
    out.push(m);
  }
  out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return out.slice(0, limit);
}

// ─────────────────────────── runner 身份 ───────────────────────────
// node lib/bg.mjs --run <mgDir> <jobId> '<json {verb,args}>'
async function runJob(mgDir, jobId, jsonArgs) {
  let payload = {};
  try { payload = JSON.parse(jsonArgs); } catch { /* 坏参数：按空任务跑，最后照样落 meta */ }
  const verb = String(payload.verb || '');
  const args = Array.isArray(payload.args) ? payload.args.map(String) : [];
  const dir = jobsDir(mgDir);
  fs.mkdirSync(dir, { recursive: true });
  const metaPath = path.join(dir, jobId + '.json');
  const logPath = path.join(dir, jobId + '.log');
  const startedAt = new Date().toISOString();

  // 先落一份 running meta：readJob 靠 endedAt === null 区分「还在跑」与「根本没这个任务」，
  // 不先写的话，起完 0.2 秒去看会得到「不存在」，比没有 meta 更误导。
  writeMeta(metaPath, { id: jobId, verb, args: [verb, ...args], startedAt, endedAt: null, code: null, ok: null, seen: false, note: '这是任务的退出码不是验收结论' });

  const sink = fs.createWriteStream(logPath, { flags: 'a' });
  let finished = false;

  const finish = (code, error) => {
    if (finished) return;
    finished = true;
    const end = () => {
      let text = '';
      try { text = fs.readFileSync(logPath, 'utf8'); } catch { /* 日志都没落下来也要写 meta */ }
      const j = lastJson(text);
      const meta = {
        id: jobId,
        verb: (j && j.verb) || verb,
        args: [verb, ...args],
        startedAt,
        endedAt: new Date().toISOString(),
        code: code == null ? null : code,
        ok: code === 0,
        seen: false,
        note: '这是任务的退出码不是验收结论',
      };
      if (error) meta.error = String((error && error.message) || error);
      if (j && j.data !== undefined) meta.data = j.data;
      writeMeta(metaPath, meta);
      notifyDone(dir, meta);
      process.exit(0);
    };
    // 不能用 sink.end(end) 等回调：child.stdout.pipe(sink) 在 stdout 关闭时会自动
    // end 一次 sink，等 close 事件触发、这里再 end 时 sink 已经 ended，回调永远不触发 ——
    // 终态 meta 就写不出来，任务在 mg job 里一直显示「还在跑」。
    // 2026-12-03 实测：后台跑 27 分钟、日志 0 字节、没有终态，就是这个。
    try { sink.end(); } catch { /* 已经关了也算 */ }
    const timer = setTimeout(end, 2000);
    sink.once('close', () => { clearTimeout(timer); end(); });
    sink.once('error', () => { clearTimeout(timer); end(); });
  };

  const env = { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', PYTHONIOENCODING: 'utf-8' };
  let child;
  try {
    child = spawn(process.execPath, [path.join(String(mgDir), 'atwo.mjs'), verb, ...args, '--json'], {
      cwd: String(mgDir),
      windowsHide: true,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    finish(null, e);
    return;
  }
  child.stdout.pipe(sink);
  child.stderr.pipe(sink);
  child.on('error', (e) => finish(null, e));
  child.on('close', (code) => finish(code == null ? null : code));
}

function isMain() {
  try {
    return process.argv[1] && path.resolve(process.argv[1]) === path.resolve(SELF);
  } catch { return false; }
}

if (isMain() && process.argv[2] === '--run') {
  const [, , , mgDir, jobId, jsonArgs] = process.argv;
  if (!mgDir || !jobId) {
    process.stderr.write('用法：node lib/bg.mjs --run <mgDir> <jobId> ' + "'<json {verb,args}>'" + NL);
    process.exit(2);
  }
  await runJob(mgDir, jobId, jsonArgs || '{}');
}

// 分类只影响屏幕上的说法，不改任何判定 —— 判定看 code，不看 label。
export function classifyFailure(meta, logText) {
  // 分类是给人看的，不是给机器判的。
  // 规则顺序有讲究：越具体的越靠前，兜底那条永远在最后。
  const m = meta && typeof meta === 'object' ? meta : {};
  const text = String(logText == null ? '' : logText);
  const low = text.toLowerCase();
  if (text.includes('ruler-touched')) {
    return { kind: 'ruler', label: '被尺子门拦下（改了判定器或 test/）', advice: '这是设计如此，需要人来改' };
  }
  if (text.includes('超出授权')) {
    return { kind: 'permission', label: '超授权，等人放话', advice: 'mg grant set 放开对应通道的写权限' };
  }
  if (text.includes('降级为没结论') || text.includes('没有可核对')) {
    return { kind: 'novote', label: '父审说了不，但没给「文件:行」', advice: '结果里已经有降级票，可以补问，不是没干活' };
  }
  if (text.includes('Max turns')) {
    return { kind: 'turns', label: '回合耗尽，任务拆得太大', advice: '拆成一个文件一件再派' };
  }
  if (text.includes('硬超时') || low.includes('timeout') || low.includes('etimedout')) {
    return { kind: 'timeout', label: '通道超时', advice: '换通道或重试' };
  }
  if (text.includes('pre-gate')) {
    return { kind: 'pregate', label: '前置闸门拒了', advice: '先看 pre-gate 的具体理由' };
  }
  if (m.code === 0) {
    return { kind: 'ok', label: '成功', advice: '（这是任务退出码，验收还要另外跑）' };
  }
  // 兜底那条必须在最后：前面任何一条命中都会提前返回。
  return { kind: 'failed', label: '真失败', advice: '读完整日志再定' };
}
