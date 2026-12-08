/**
 * .atw 目录级租约锁 —— 让两个 agent 不会同时往同一个工作目录里写。
 *
 * 和 lib/lock.mjs 的分工（别混）：
 *   lib/lock.mjs      锁「一个 agent 的输入框/CLI」—— 同一路通道同时只能打一次字；
 *   lib/dir-work.mjs  锁「一个工作目录的 .atw」—— 两个 agent 不能同时派活写产物。
 * 前者防串字，后者防互相踩账本与产物目录（本仓库 2026-12-07 出过一次：一次 commit 夹带了别人 24 个 staged 文件）。
 *
 * 为什么不是一把普通的锁：
 *   · 普通的锁怕「持有者死了，锁永远不放」→ 于是有租约（ttl）；
 *   · 租约又怕「活得太久被误判成死了」→ 于是有心跳（renew）；
 *   · 心跳又怕「进程还在但卡死」→ 于是同机看 pid 还在不在，不在就立刻算过期，不等 ttl。
 *
 * 纪律：
 *   · 只在「会写 .atw」的动词上拿锁；读类动词不拿（拿了就把并行读也堵死）；
 *   · 拿不到锁不是错误，是「等一会儿再来」—— 文案固定，好让 lib/error-codes.mjs 认出来；
 *   · 释放要认令牌：别人不能替你放锁，除非显式 --force。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

export const LOCK_CONTRACT = 'atwo-dirlock/1';
export const LOCK_REL = '.atw/.lock';
export const DEFAULT_TTL_MS = 15 * 60 * 1000;
export const DEFAULT_WAIT_MS = 8000;
const OWNER = 'owner.json';
const NL = String.fromCharCode(10);

export function lockDir(cwd) {
  return path.join(cwd || process.cwd(), '.atw', '.lock');
}

function hostName() {
  try { return os.hostname() || '?'; } catch { return '?'; }
}

/** 同机才判 pid 死活：跨机看到的是别人的 pid，判了就是误判。 */
function pidAlive(pid, host) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (host && host !== hostName()) return null;
  try { process.kill(pid, 0); return true; } catch (e) { return e && e.code === 'EPERM'; }
}

function nowMs() { return Date.now(); }

/** 读当前持有者；没有锁返回 null。owner 缺失（刚 mkdir 还没写）返回「刚出生」的占位，不当成没锁。 */
export function readLock(cwd) {
  return readAt(lockDir(cwd));
}

/**
 * 从锁目录本身读。续租必须用它：拿着 holder.dir 的人可能不在原来那个 cwd 里
 * （心跳的回调里没有 cwd），而 readLock(undefined) 会落到 process.cwd() 上，
 * 拿别人的目录去核自己的令牌 —— 那必然核不过，续租就静默失效（2026-12-08 实测踩到）。
 */
export function readAt(dir) {
  let st = null;
  try { st = fs.statSync(dir); } catch { return null; }
  try {
    const raw = fs.readFileSync(path.join(dir, OWNER), 'utf8');
    const o = JSON.parse(raw);
    if (o && o.contract === LOCK_CONTRACT) return { ...o, dir };
    return { contract: LOCK_CONTRACT, who: '?', pid: 0, host: hostName(), at: st.mtimeMs, ttlMs: 0, token: null, why: 'owner.json 契约不认识', dir };
  } catch {
    return { contract: LOCK_CONTRACT, who: '?', pid: 0, host: hostName(), at: st.mtimeMs, ttlMs: 0, token: null, why: '刚拿到目录、还没来得及写 owner', dir };
  }
}

/** 过期判定：pid 明确不在 → 立刻过期；ttl 到 → 过期；跨机或 pid 未知 → 只认 ttl。 */
export function staleOf(owner, now = nowMs()) {
  if (!owner) return { stale: false, why: null };
  const age = now - Number(owner.at || 0);
  const ttl = Number(owner.ttlMs || 0);
  const alive = pidAlive(Number(owner.pid), owner.host);
  if (alive === false) return { stale: true, why: '持有进程 ' + owner.pid + ' 已经不在了' };
  if (ttl > 0 && age > ttl) return { stale: true, why: '租约到期（' + Math.round(age / 1000) + 's > ' + Math.round(ttl / 1000) + 's）' };
  return { stale: false, why: null };
}

function sleep(ms) {
  const end = nowMs() + Math.max(0, ms);
  while (nowMs() < end) {
    try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(100, Math.max(1, end - nowMs()))); }
    catch { break; }
  }
}

function staleKill(dir) {
  const to = dir + '.stale.' + nowMs();
  try { fs.renameSync(dir, to); } catch { return false; }
  try { fs.rmSync(to, { recursive: true, force: true }); } catch { /* 清不掉只是留垃圾，不影响正确性 */ }
  return true;
}

/**
 * 拿锁。成功 { ok:true, holder }；拿不到 { ok:false, holder, why }（holder 是当前占着的人）。
 * opts: { who, why, ttlMs, waitMs, taskId }
 */
export function acquire(cwd, opts = {}) {
  const dir = lockDir(cwd);
  const ttlMs = Number(opts.ttlMs) > 0 ? Number(opts.ttlMs) : DEFAULT_TTL_MS;
  const waitMs = opts.waitMs == null ? DEFAULT_WAIT_MS : Math.max(0, Number(opts.waitMs) || 0);
  const deadline = nowMs() + waitMs;
  let lastHolder = null;
  for (;;) {
    try {
      fs.mkdirSync(path.join(cwd || process.cwd(), '.atw'), { recursive: true });
      fs.mkdirSync(dir);
      const holder = {
        contract: LOCK_CONTRACT,
        who: String(opts.who || 'unknown'),
        pid: process.pid,
        host: hostName(),
        at: nowMs(),
        ttlMs,
        taskId: opts.taskId == null ? null : String(opts.taskId),
        why: opts.why == null ? null : String(opts.why).slice(0, 200),
        token: crypto.randomBytes(8).toString('hex'),
      };
      fs.writeFileSync(path.join(dir, OWNER), JSON.stringify(holder, null, 2));
      return { ok: true, holder: { ...holder, dir } };
    } catch (e) {
      if (!e || e.code !== 'EEXIST') return { ok: false, holder: lastHolder, why: '锁目录建不出来：' + (e && e.message ? e.message : String(e)) };
      const cur = readLock(cwd) || lastHolder;
      lastHolder = cur;
      const st = staleOf(cur);
      if (st.stale && staleKill(dir)) continue;   // 抢到「清理权」的人直接重来一轮
      if (nowMs() >= deadline) {
        return { ok: false, holder: cur, why: st.stale ? '过期锁清不掉（' + st.why + '）' : '等 ' + Math.round(waitMs / 1000) + 's 也没等到' };
      }
      sleep(Math.min(150, Math.max(20, deadline - nowMs())));
    }
  }
}

/** 续租：只认令牌。持有者活着但活太久时，靠它避免被误判过期。 */
export function renew(holder, opts = {}) {
  if (!holder || !holder.token) return { ok: false, why: '没有令牌' };
  const dir = holder.dir || lockDir(opts.cwd);
  const cur = readAt(dir);
  if (!cur || cur.token !== holder.token) return { ok: false, why: cur ? '锁已被别人接管' : '锁已不在' };
  const next = { ...cur, at: nowMs(), ttlMs: Number(opts.ttlMs) > 0 ? Number(opts.ttlMs) : (Number(cur.ttlMs) || DEFAULT_TTL_MS) };
  delete next.dir;
  try { fs.writeFileSync(path.join(dir, OWNER), JSON.stringify(next, null, 2)); return { ok: true, at: next.at }; }
  catch (e) { return { ok: false, why: e && e.message ? e.message : String(e) }; }
}

/** 心跳：每 everyMs 续一次。返回 stop()。定时器 unref，不拖住进程退出。 */
export function heartbeat(holder, opts = {}) {
  const ttl = Number((holder && holder.ttlMs) || DEFAULT_TTL_MS);
  const everyMs = Math.max(1000, Number(opts.everyMs) || Math.floor(ttl / 3));
  const t = setInterval(() => { try { renew(holder, opts); } catch { /* 续不上就让它过期，不抛 */ } }, everyMs);
  if (t.unref) t.unref();
  return () => { try { clearInterval(t); } catch { /* 已经停了 */ } };
}

/** 释放：只认令牌。force 才允许替别人放（人手动救场）。 */
export function release(cwd, holder, opts = {}) {
  const cur = readLock(cwd);
  if (!cur) return { ok: true, why: '本来就没有锁' };
  if (!opts.force && (!holder || !holder.token || cur.token !== holder.token)) {
    return { ok: false, why: '锁不是你的（持有者 ' + String(cur.who || '?') + ' · pid ' + String(cur.pid) + '）' };
  }
  try { fs.rmSync(cur.dir, { recursive: true, force: true }); return { ok: true }; }
  catch (e) { return { ok: false, why: e && e.message ? e.message : String(e) }; }
}

/** 拆锁：锁已过期时不加 --force 也拆；还活着就必须 --force（人确认过才拆）。 */
export function breakLock(cwd, opts = {}) {
  const cur = readLock(cwd);
  if (!cur) return { ok: true, broke: false, holder: null, why: '本来就没有锁' };
  if (!opts.force) {
    const st = staleOf(cur);
    if (!st.stale) return { ok: false, broke: false, holder: cur, why: '锁还活着（' + String(cur.who || '?') + '），要拆得加 --force' };
  }
  try { fs.rmSync(cur.dir, { recursive: true, force: true }); return { ok: true, broke: true, holder: cur }; }
  catch (e) { return { ok: false, broke: false, holder: cur, why: e && e.message ? e.message : String(e) }; }
}

export function status(cwd) {
  const cur = readLock(cwd);
  if (!cur) return { contract: LOCK_CONTRACT, held: false, dir: lockDir(cwd), holder: null, ageMs: null, stale: false, why: null };
  const st = staleOf(cur);
  return { contract: LOCK_CONTRACT, held: true, dir: cur.dir, holder: cur, ageMs: nowMs() - Number(cur.at || 0), stale: st.stale, why: st.why };
}

export function formatStatus(s) {
  if (!s.held) return '锁：没人在写 .atw';
  const h = s.holder || {};
  const age = Math.round(Number(s.ageMs || 0) / 1000);
  const ttl = Math.round(Number(h.ttlMs || 0) / 1000);
  const head = s.stale ? '锁：过期了（但还占着）' : '锁：有人在写 .atw';
  return [
    head,
    '  持有者 ' + String(h.who || '?') + ' · pid ' + String(h.pid) + ' · ' + String(h.host || '?') + ' · 起于 ' + age + 's 前 · 租约 ' + ttl + 's',
    h.taskId ? '  任务 ' + h.taskId : '',
    h.why ? '  为什么 ' + h.why : '',
    s.stale ? '  要拆：atwo lock break --force（' + String(s.why || '') + '）' : '',
  ].filter(Boolean).join(NL);
}

/** 拿不到锁时的统一文案：这句必须机器认得出（error-codes 的 atw-locked 认「正在写 .atw」）。 */
export function busyText(holder, why) {
  const h = holder || {};
  return [
    '✗ 另一个会话正在写 .atw —— 这次没有派活、没有改任何东西。',
    '  持有者 ' + String(h.who || '?') + ' · pid ' + String(h.pid) + ' · 起于 ' + Math.round((nowMs() - Number(h.at || nowMs())) / 1000) + 's 前' + (h.why ? ' · ' + h.why : ''),
    why ? '  ' + why : '',
    '  看一眼：atwo lock',
    '  等一会儿再来，或确认它死了以后：atwo lock break --force',
  ].filter(Boolean).join(NL);
}
