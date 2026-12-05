import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';

const DEDUP_WINDOW_MS = 10 * 60 * 1000;
const DEDUP_MS = DEDUP_WINDOW_MS / 1000;

const lastSent = new Map();

function hashKey(title, message) {
  return String(title) + '\u0000' + String(message);
}

function ensureDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    /* ignore */
  }
}

function appendLog(cwd, level, title, message) {
  const dir = path.join(cwd, 'memory');
  ensureDir(dir);
  const file = path.join(dir, 'alerts.log');
  const line = '[' + level + '] ' + new Date().toISOString() + ' ' + String(title) + ' - ' + String(message) + '\n';
  fs.appendFileSync(file, line, 'utf8');
}

function tryDesktopNotify(title, message) {
  return new Promise((resolve) => {
    try {
      const script = 'display notification ' + JSON.stringify(String(message)) + ' with title ' + JSON.stringify(String(title));
      execFile('osascript', ['-e', script], { timeout: 3000 }, () => resolve());
    } catch {
      resolve();
    }
  });
}

export function sendAlert(title, message, options) {
  const opts = options || {};
  const cwd = opts.cwd || process.cwd();
  const quiet = opts.quiet === true;
  const now = typeof opts.now === 'number' ? opts.now : Date.now();
  const level = opts.level || 'info';

  const key = hashKey(title, message);
  const prev = lastSent.get(key);
  if (prev !== undefined && now - prev < DEDUP_WINDOW_MS) {
    return { logged: false, sent: false, deduped: true };
  }
  lastSent.set(key, now);

  let logged = false;
  try {
    appendLog(cwd, level, title, message);
    logged = true;
  } catch {
    logged = false;
  }

  let sent = false;
  if (!quiet) {
    try {
      tryDesktopNotify(title, message);
      sent = true;
    } catch {
      sent = false;
    }
  }

  return { logged, sent, deduped: false };
}

export function alertStop(reason, detail, options) {
  const opts = options || {};
  const title = '无人值守已停止';
  const message = String(reason) + (detail ? '：' + String(detail) : '');
  return sendAlert(title, message, Object.assign({}, opts, { level: 'warn' }));
}