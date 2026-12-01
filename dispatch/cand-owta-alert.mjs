import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';

const DEDUP_WINDOW_MS = 10 * 60 * 1000;
const DEDUP_MS = DEDUP_WINDOW_MS / 1000;

const lastSent = new Map();

function keyOf(title, body) {
  return String(title) + '\u0000' + String(body);
}

function ensureDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    /* 目录建不出来也不许抛 */
  }
}

function appendLog(cwd, level, title, body) {
  const dir = path.join(cwd, 'memory');
  ensureDir(dir);
  const file = path.join(dir, 'alerts.log');
  const line = '[' + level + '] ' + new Date().toISOString() + ' ' + String(title) + ' :: ' + String(body) + '\n';
  try {
    fs.appendFileSync(file, line, 'utf8');
    return true;
  } catch {
    return false;
  }
}

function tryNotify(title, body) {
  return new Promise((resolve) => {
    try {
      const script = 'display notification ' + JSON.stringify(String(body)) + ' with title ' + JSON.stringify(String(title));
      execFile('osascript', ['-e', script], { timeout: 3000 }, () => resolve());
    } catch {
      resolve();
    }
  });
}

export function sendAlert(title, body, opts) {
  const options = opts || {};
  const cwd = options.cwd || process.cwd();
  const quiet = options.quiet === true;
  const now = typeof options.now === 'number' ? options.now : Date.now();
  const level = options.level || 'info';

  const key = keyOf(title, body);
  const prev = lastSent.get(key);
  if (typeof prev === 'number' && now - prev < DEDUP_WINDOW_MS) {
    return { logged: false, sent: false, deduped: true };
  }
  lastSent.set(key, now);

  const logged = appendLog(cwd, level, title, body);

  let sent = false;
  if (!quiet) {
    try {
      tryNotify(title, body);
      sent = true;
    } catch {
      sent = false;
    }
  }

  return { logged, sent, deduped: false };
}

export function alertStop(reason, detail, opts) {
  const options = opts || {};
  const body = String(reason) + '：' + String(detail);
  return sendAlert('无人值守已停止', body, Object.assign({}, options, { level: 'warn' }));
}