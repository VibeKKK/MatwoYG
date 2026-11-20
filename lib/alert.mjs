// lib/alert.mjs —— 无人值守时的「喊人」出口。
//
// 为什么必须有：今天的现实是「我在这里敲命令」，所以失败我自己看得见。
// 一旦丢到后台过夜，失败就只有日志知道 —— 而没人会早上第一件事去翻日志。
//
// 三条硬规矩：
//   1. 发不出去不许抛异常。告警是旁路，不能把正在收尾的活拖崩。
//   2. 同一条内容 10 分钟内只发一次。无人值守最容易干的事是「每分钟告警一次」。
//   3. 永远落盘一份到 memory/alerts.log —— 桌面通知可能被勿扰模式吃掉，日志不会。
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const DEFAULT_DEDUPE_MS = 10 * 60 * 1000;
const NOTIFY_PS1 = 'C:\\Users\\kkk\\.dsh\\tools\\notify-lead.ps1';

function alertsFile(cwd) {
  return path.join(cwd || process.cwd(), 'memory', 'alerts.log');
}

function dedupeFile(cwd) {
  return path.join(cwd || process.cwd(), 'memory', '.alert-dedupe.json');
}

function readDedupe(cwd) {
  try {
    return JSON.parse(fs.readFileSync(dedupeFile(cwd), 'utf8')) || {};
  } catch {
    return {};
  }
}

function writeDedupe(map, cwd) {
  try {
    const file = dedupeFile(cwd);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(map), 'utf8');
  } catch {
    /* 去重表写不进去就退化成「可能重复发」，不影响主流程 */
  }
}

function hash(text) {
  let h = 0;
  const s = String(text);
  for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) | 0;
  return String(h >>> 0);
}

/**
 * 发一条告警。
 * @returns {{ sent: boolean, deduped: boolean, logged: boolean, via: string }}
 */
export function sendAlert(title, body = '', { cwd, level = 'info', now = Date.now(), dedupeMs = DEFAULT_DEDUPE_MS, quiet = false } = {}) {
  const t = String(title || '(无标题)');
  const b = String(body || '');
  const line = '[' + new Date(now).toISOString() + '] [' + level + '] ' + t + (b ? ' —— ' + b.replace(/\s+/g, ' ').slice(0, 300) : '');

  let logged = false;
  try {
    const file = alertsFile(cwd);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, line + '\n', 'utf8');
    logged = true;
  } catch {
    /* 见上：告警失败不许影响主流程 */
  }

  const key = hash(level + '|' + t + '|' + b.slice(0, 120));
  const map = readDedupe(cwd);
  const last = Number(map[key]) || 0;
  if (last && now - last < dedupeMs) return { sent: false, deduped: true, logged, via: 'none' };
  map[key] = now;
  writeDedupe(map, cwd);

  if (quiet) return { sent: false, deduped: false, logged, via: 'quiet' };
  if (!fs.existsSync(NOTIFY_PS1)) return { sent: false, deduped: false, logged, via: 'log-only' };

  try {
    const child = spawn(
      'powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', NOTIFY_PS1, '-Title', t, '-Body', b.slice(0, 400)],
      { stdio: 'ignore', windowsHide: true, detached: true }
    );
    child.unref();
    return { sent: true, deduped: false, logged, via: 'toast' };
  } catch {
    return { sent: false, deduped: false, logged, via: 'log-only' };
  }
}

/** 无人值守停止时的统一喊人：把「为什么停」说清楚，别只留一句 failed。 */
export function alertStop(reason, detail = '', opts = {}) {
  return sendAlert('atwo 无人值守已停止', String(reason) + (detail ? ' · ' + detail : ''), { ...opts, level: 'warn' });
}
