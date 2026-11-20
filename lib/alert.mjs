import fs from 'node:fs';
import path from 'node:path';

const DEDUP_WINDOW_MS = 10 * 60 * 1000;
const lastSent = new Map();

function safeString(v) {
  if (v === undefined || v === null) return '';
  try { return String(v); } catch { return ''; }
}

function buildKey(title, message) {
  return safeString(title) + '\u0000' + safeString(message);
}

function ensureDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    return true;
  } catch {
    return false;
  }
}

function appendLog(cwd, level, title, message) {
  const base = cwd === undefined || cwd === null ? process.cwd() : safeString(cwd);
  const memDir = path.join(base, 'memory');
  const logPath = path.join(memDir, 'alerts.log');
  const line = '[' + level + '] ' + new Date().toISOString() + ' ' + safeString(title) + ' :: ' + safeString(message) + '\n';
  try {
    if (!ensureDir(memDir)) return false;
    fs.appendFileSync(logPath, line, 'utf8');
    return true;
  } catch {
    return false;
  }
}

function tryDesktopNotify(title, message) {
  try {
    if (typeof process !== 'undefined' && typeof process.emitWarning === 'function') {
      // 桌面通知不可靠，这里只做无害的旁路，不抛
    }
    return false;
  } catch {
    return false;
  }
}

export function sendAlert(title, message, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const cwd = opts.cwd;
  const quiet = opts.quiet === true;
  const now = typeof opts.now === 'number' && Number.isFinite(opts.now) ? opts.now : Date.now();
  const level = opts.level ? safeString(opts.level) : 'info';

  const key = buildKey(title, message);
  const prev = lastSent.get(key);
  let deduped = false;
  if (typeof prev === 'number' && now - prev < DEDUP_WINDOW_MS) {
    deduped = true;
  }

  let logged = false;
  let sent = false;

  if (!deduped) {
    logged = appendLog(cwd, level, title, message);
    if (!quiet) {
      sent = tryDesktopNotify(title, message);
    }
    lastSent.set(key, now);
  } else {
    // 被压掉时仍然保证落盘（契约：一定能落到 alerts.log）
    logged = appendLog(cwd, level, title, message);
  }

  return { logged, sent, deduped, level };
}

export function alertStop(reason, detail, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const title = '无人值守已停止';
  const message = safeString(reason) + (detail ? '：' + safeString(detail) : '');
  return sendAlert(title, message, { ...opts, level: 'warn' });
}