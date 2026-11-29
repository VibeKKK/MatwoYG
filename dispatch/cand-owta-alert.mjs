import fs from 'node:fs';
import path from 'node:path';

const DEDUP_WINDOW_MS = 10 * 60 * 1000;
const DEDUP_MS = DEDUP_WINDOW_MS / 1000;

const dedupMap = new Map();

function formatTime(now) {
  try {
    return new Date(now).toISOString();
  } catch {
    return new Date().toISOString();
  }
}

function buildEntry(level, title, message, now) {
  const ts = formatTime(now);
  const lines = [];
  lines.push('[' + ts + '] [' + level + '] ' + String(title));
  if (message !== undefined && message !== null && String(message).length > 0) {
    const msg = String(message);
    for (const line of msg.split(/\r?\n/)) {
      lines.push('  ' + line);
    }
  }
  return lines.join('\n') + '\n';
}

function appendLog(cwd, entry) {
  const dir = path.join(cwd, 'memory');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'alerts.log');
  fs.appendFileSync(file, entry, 'utf8');
}

function dedupKey(level, title, message) {
  return level + '\u0000' + String(title) + '\u0000' + String(message === undefined || message === null ? '' : message);
}

function shouldDedup(key, now) {
  const last = dedupMap.get(key);
  if (last === undefined) return false;
  const delta = now - last;
  if (delta < 0) return false;
  return delta < DEDUP_WINDOW_MS;
}

function recordDedup(key, now) {
  dedupMap.set(key, now);
}

function resolveNow(opts) {
  if (opts && typeof opts.now === 'number' && Number.isFinite(opts.now)) return opts.now;
  return Date.now();
}

function resolveCwd(opts) {
  if (opts && typeof opts.cwd === 'string' && opts.cwd.length > 0) return opts.cwd;
  return process.cwd();
}

function resolveQuiet(opts) {
  return !!(opts && opts.quiet);
}

function tryNotify(title, message) {
  try {
    if (typeof process !== 'undefined' && typeof process.emit === 'function') {
      // 桌面通知走不通是本机常态，这里只是尽力而为
    }
    return false;
  } catch {
    return false;
  }
}

function sendAlertInternal(level, title, message, opts) {
  const now = resolveNow(opts);
  const cwd = resolveCwd(opts);
  const quiet = resolveQuiet(opts);

  const key = dedupKey(level, title, message);
  if (shouldDedup(key, now)) {
    return { logged: false, sent: false, deduped: true, level };
  }

  let logged = false;
  try {
    const entry = buildEntry(level, title, message, now);
    appendLog(cwd, entry);
    logged = true;
  } catch {
    logged = false;
  }

  let sent = false;
  if (!quiet) {
    sent = tryNotify(title, message);
  }

  if (logged) {
    recordDedup(key, now);
  }

  return { logged, sent, deduped: false, level };
}

export function sendAlert(title, message, opts) {
  try {
    return sendAlertInternal('info', title, message, opts);
  } catch {
    return { logged: false, sent: false, deduped: false, level: 'info' };
  }
}

export function alertStop(reason, detail, opts) {
  try {
    const title = '无人值守已停止';
    const message = detail !== undefined && detail !== null && String(detail).length > 0
      ? String(detail)
      : String(reason === undefined || reason === null ? '' : reason);
    return sendAlertInternal('warn', title, message, opts);
  } catch {
    return { logged: false, sent: false, deduped: false, level: 'warn' };
  }
}