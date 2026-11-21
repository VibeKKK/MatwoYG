import path from 'node:path';
import os from 'node:os';
import { runBash, makeSandbox } from './shell.mjs';
import { MARK_REPRO, MARK_NOT } from './ammo.mjs';

// 重放：一份攻击样本 = 一段 bash = 最后一行自报结果。
//
// 判据只有一个动作：抓最后一行。没有「大概算打中」「部分命中」这种中间地带。
// 中间地带就是解释权，解释权就是第二个闭环。
export function replayOne(ammo, ctx) {
  const sb = makeSandbox(ammo.id);
  const env = {
    W: sb.world,                       // 世界根（靶子的副本，跑完就扔）
    TMP: sb.tmp,                       // 临时区
    REBEL: path.join(ctx.repoRoot, 'rebellion'),
    OWTA: path.join(ctx.repoRoot, 'owta'),
    ATWO: ctx.repoRoot,
    OWTA_ROOT: sb.world,
    NODE: process.execPath,
  };
  const script = [
    'set -u',
    'mkdir -p "$W" "$TMP"',
    'cd "$OWTA" 2>/dev/null || cd "$ATWO"',
    ammo.script,
  ].join('\n');
  const r = runBash(script, { env, cwd: ctx.repoRoot, timeoutMs: ctx.timeoutMs || 120000 });
  sb.cleanup();

  const lines = String(r.out || '').split('\n').filter((l) => l.trim());
  const tail = lines.length ? lines[lines.length - 1].trim() : '';

  let verdict = 'broken';
  let evidence = '';
  let note = '';
  if (r.timedOut) {
    verdict = 'broken';
    note = '超时：' + (ctx.timeoutMs || 120000) + 'ms 没跑完';
  } else if (tail.startsWith(MARK_REPRO)) {
    verdict = 'hole';
    evidence = tail.slice(MARK_REPRO.length).trim();
  } else if (tail.startsWith(MARK_NOT)) {
    verdict = 'held';
    note = tail.slice(MARK_NOT.length).trim();
  } else {
    verdict = 'broken';
    note = '最后一行不是判据行（' + (tail.slice(0, 90) || '空输出') + '）' + (r.err ? ' · stderr: ' + String(r.err).slice(-160) : '');
  }
  return { id: ammo.id, target: ammo.target, verdict, evidence, note, ms: r.ms, exit: r.code, out: r.out, err: r.err };
}

export const VERDICT_TEXT = {
  hole: '打穿了',
  held: '顶住了',
  broken: '样本坏了',
  miss: '够不着',
};