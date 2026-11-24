import fs from 'node:fs';
import path from 'node:path';

const DEDUP_WINDOW_MS = 10 * 60 * 1000;
const DEDUP_DIVISOR = 1000;

const lastSent = new Map();

function dedupKey(title, message) {
  return String(title) + '\u0000' + String(message);
}

function formatLine(level, title, message) {
  const ts = new Date().toISOString();
  const parts = ['[' + ts + ']', '[' + level + ']', String(title)];
  if (message !== undefined && message !== null && String(message).length > 0) {
    parts.push('-', String(message));
  }
  return parts.join(' ') + '\n';
}

function appendLog(cwd, line) {
  const dir = path.join(cwd, 'memory');
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(path.join(dir, 'alerts.log'), line, 'utf8');
}

function tryNotify(title, message) {
  try {
    if (typeof process !== 'undefined' && typeof process.emit === 'function') {
      // 桌面通知走不通是本机常态，这里只是尽力而为
      return false;
    }
  } catch {
    /* 通知失败不影响主流程 */
  }
  return false;
}

function shouldDedup(key, now) {
  const prev = lastSent.get(key);
  if (prev === undefined) return false;
  const delta = now - prev;
  if (delta < 0) return false;
  return delta < DEDUP_WINDOW_MS;
}

function recordSent(key, now) {
  lastSent.set(key, now);
}

function doAlert(level, title, message, opts) {
  const options = opts || {};
  const cwd = options.cwd || process.cwd();
  const quiet = options.quiet === true;
  const now = typeof options.now === 'number' ? options.now : Date.now();

  const key = dedupKey(title, message);
  const deduped = shouldDedup(key, now);

  let logged = false;
  let sent = false;

  if (!deduped) {
    try {
      appendLog(cwd, formatLine(level, title, message));
      logged = true;
    } catch {
      logged = false;
    }
    if (!quiet) {
      sent = tryNotify(title, message);
    }
    recordSent(key, now);
  }

  return { logged, sent, deduped };
}

export function sendAlert(title, message, opts) {
  try {
    return doAlert('info', title, message, opts);
  } catch {
    return { logged: false, sent: false, deduped: false };
  }
}

export function alertStop(reason, detail, opts) {
  try {
    const title = '无人值守已停止';
    const message = detail !== undefined && detail !== null && String(detail).length > 0
      ? String(reason) + '：' + String(detail)
      : String(reason);
    return doAlert('warn', title, message, opts);
  } catch {
    return { logged: false, sent: false, deduped: false };
  }
}