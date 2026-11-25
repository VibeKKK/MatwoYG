// 投递入口（atwo offer）
//
// 为什么要有这个动词：
//  . `atwo drain` 早就配了计划任务（AtwoQueueSupervisor，每 5 分钟），日志 2.7 万行，
//    但每一轮都写「收件箱是空的（没有 *.task.json）」—— 上工的人一直在，派活的入口没有。
//  . 在此之前想投一条任务，只能手写 JSON 落到 .atw/inbox/。手写 JSON 这件事看着小，
//    实际上把「想到一件事」到「它开始跑」之间插了一个格式关卡，于是没人投。
//
// 这个文件只做一件事：把一句话变成 drain 认得的那张纸。它不派活、不执行、不判断。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { KINDS, inboxDir, taskHash } from './inbox.mjs';

export const OFFER_CONTRACT = 'atwo-offer/1';

function compactStamp(d = new Date()) {
  return d.toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
}

// id 要能被人读，也要能不撞。时间戳给「什么时候投的」，短哈希给「投的是什么」——
// 同一个任务重复投两次会得到同一个哈希后缀，于是撞名，而不是悄悄覆盖上一份。
export function makeId(task, at = new Date()) {
  const h = crypto.createHash('sha256').update(String(task || '')).digest('hex').slice(0, 6);
  return compactStamp(at) + '-' + h;
}

function freePath(dir, id) {
  let p = path.join(dir, id + '.task.json');
  let n = 1;
  while (fs.existsSync(p)) {
    n += 1;
    p = path.join(dir, id + '-' + n + '.task.json');
  }
  return p;
}

export function offerTask(cwd, opts = {}) {
  const task = String(opts.task || '').trim();
  const kind = String(opts.kind || 'patch');
  if (!KINDS.includes(kind)) {
    return { ok: false, exit: 2, reason: '未知的任务种类：' + kind + '（能投的是 ' + KINDS.join(' / ') + '）' };
  }
  // gate 不需要任务文本（它就是把闸门跑一遍），patch 必须有 —— 空任务的 patch 会白占一轮。
  if (kind === 'patch' && !task) {
    return { ok: false, exit: 2, reason: 'patch 类任务必须有一句话说明要改什么（空任务投进去只会白占一轮）' };
  }
  const dir = inboxDir(cwd);
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) {
    return { ok: false, exit: 6, reason: '建不了收件箱目录：' + (e && e.message) };
  }
  const id = String(opts.id || '').trim() || makeId(task || kind);
  const file = freePath(dir, id);
  const spec = { kind };
  if (task) spec.task = task;
  if (opts.lane) spec.lane = String(opts.lane);
  if (opts.report) spec.asReport = true;
  if (opts.maxTurns) spec.maxTurns = Number(opts.maxTurns);
  try {
    fs.writeFileSync(file, JSON.stringify(spec) + String.fromCharCode(10), 'utf8');
  } catch (e) {
    return { ok: false, exit: 6, reason: '写不进收件箱：' + (e && e.message) };
  }
  return {
    ok: true,
    exit: 0,
    contract: OFFER_CONTRACT,
    id: path.basename(file).replace(/\.task\.json$/, ''),
    file,
    spec,
    hash: taskHash(spec),
  };
}

export function formatOffer(r) {
  if (!r || !r.ok) return '✗ 没投出去：' + ((r && r.reason) || '未知原因');
  const L = [];
  L.push('✓ 已投递 ' + r.id + '（' + r.spec.kind + '）');
  if (r.spec.task) L.push('  任务：' + String(r.spec.task).slice(0, 100) + (String(r.spec.task).length > 100 ? '…' : ''));
  if (r.spec.lane) L.push('  通道：' + r.spec.lane);
  L.push('  落点：' + r.file);
  L.push('');
  L.push('接下来不用你管：计划任务 AtwoQueueSupervisor 每 5 分钟跑一次 drain，认领 → 执行 → 验收 → 归档。');
  L.push('想立刻看它跑：atwo drain --limit 1');
  L.push('想先确认真会认领：atwo drain --dry-run');
  return L.join(String.fromCharCode(10));
}
