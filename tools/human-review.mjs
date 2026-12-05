#!/usr/bin/env node
/** 人工复核账本 —— 让「人看过这个判定」有据可查。
 *
 * 为什么有这个文件：score/rubric.json 的 J10e 是整套体系最硬的一处空白 ——
 * 证词链 byWho 是 external 2 / ai 27 / human 0，所有「过了」都是 AI 自己说的。
 * 判据本该判 0，判 0 才是诚实的；但把判据删掉不是解法，让「人复核过」变成可查事实才是。
 * 所以这里只做一件事：记录谁在什么时候、对哪一次判定、给了什么复核结论。
 *
 * 用法：
 *   node tools/human-review.mjs list [--n 8]      待复核队列（最近几次判定 + 产物路径）
 *   node tools/human-review.mjs record <taskId> --verdict agree|disagree --note "..." [--by human]
 *   node tools/human-review.mjs show [--n 10]     账本
 *
 * 纪律：--by 默认 human，但填什么都照实记进 by 字段 —— 冒充人手点会在这行留下痕迹。
 * 复核不等于重判：agree 表示「这个判定我认」，不表示「我重新审了一遍每个子会话」。
 */
import fs from 'node:fs';
import path from 'node:path';

const HERE = path.resolve(import.meta.dirname, '..');
const FAN = path.join(HERE, '.atw', 'fanout');
const LEDGER = path.join(HERE, 'memory', 'review-human.jsonl');
const CONTRACT = 'atwo-human-review/1';

const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const line = (s) => process.stdout.write(s + String.fromCharCode(10));

function recent(n) {
  let names = [];
  try { names = fs.readdirSync(FAN).filter((x) => !x.startsWith('.')); } catch { return []; }
  const dirs = names
    .map((x) => ({ x, v: readJson(path.join(FAN, x, 'VERDICT.json')) }))
    .filter((d) => d.v && d.v.contract === 'atwo-verdict/1')
    .sort((a, b) => String(b.v.at || '').localeCompare(String(a.v.at || '')));
  return dirs.slice(0, n);
}

function cmdList(args) {
  const n = Number((args.find((a) => a.startsWith('--n=')) || '').slice(4)) || 8;
  const rows = recent(n);
  if (!rows.length) { line('还没有任何判定产物（.atw/fanout 里没有 VERDICT.json）'); return 0; }
  line('待复核队列（最近 ' + rows.length + ' 次判定）');
  line('');
  for (const { x, v } of rows) {
    const c = v.counts || {};
    line('  ' + String(v.at || '').slice(0, 16).replace('T', ' ') + '  ' + x);
    line('    ' + String(v.state || '?').padEnd(11) + ' 过 ' + (c.PASS || 0) + ' / 重做 ' + (c.REVISE || 0) + ' / 没票 ' + (c.unreviewed || 0) + ' · 父审 ' + (v.reviewLane || '?'));
    line('    任务：' + String(v.task || '').slice(0, 60));
    const un = (v.units || []).filter((u) => u.verdict === 'unreviewed');
    if (un.length) line('    有 ' + un.length + ' 条没结论（' + un.map((u) => u.id).join('、') + '）—— 这些是最该人看一眼的');
    line('    产物：.atw/fanout/' + x + '/FANOUT.md');
    line('');
  }
  line('复核：node tools/human-review.mjs record <taskId> --verdict agree|disagree --note "你的原话"');
  return 0;
}

function cmdRecord(args) {
  const taskId = args.find((a) => !a.startsWith('-'));
  if (!taskId) { line('要 taskId，例如 record 20261129-164043 --verdict agree --note "..."'); return 2; }
  // 两种写法都收：--k=v 与 --k v（用法行写的是后者；旧实现只认前者，照用法抄会得到「--verdict 只能是 agree 或 disagree」）
  const pick = (k) => {
    const eq = args.find((x) => x.startsWith('--' + k + '='));
    if (eq) return eq.slice(k.length + 3);
    const i = args.indexOf('--' + k);
    if (i >= 0 && i + 1 < args.length && !args[i + 1].startsWith('--')) return args[i + 1];
    return null;
  };
  const verdict = (pick('verdict') || '').toLowerCase();
  const note = pick('note') || '';
  const by = pick('by') || 'human';
  if (!['agree', 'disagree'].includes(verdict)) { line('--verdict 只能是 agree 或 disagree'); return 2; }
  if (!note.trim()) { line('--note 必填：复核结论要能被人读懂，空备注等于没复核'); return 2; }
  const dir = path.join(FAN, taskId);
  const v = readJson(path.join(dir, 'VERDICT.json'));
  if (!v) { line('找不到这次判定：.atw/fanout/' + taskId + '/VERDICT.json'); return 2; }
  const row = {
    contract: CONTRACT,
    at: new Date().toISOString(),
    taskId,
    dir: '.atw/fanout/' + taskId,
    task: String(v.task || '').slice(0, 200),
    judgeState: v.state || null,
    judgeCounts: v.counts || null,
    reviewLane: v.reviewLane || null,
    humanVerdict: verdict,
    note: note.trim().slice(0, 600),
    by,
  };
  fs.mkdirSync(path.dirname(LEDGER), { recursive: true });
  fs.appendFileSync(LEDGER, JSON.stringify(row) + String.fromCharCode(10));
  line('已记：' + taskId + ' → ' + verdict + '（by ' + by + '）');
  line('账本：memory/review-human.jsonl');
  return 0;
}

function cmdShow(args) {
  const n = Number((args.find((a) => a.startsWith('--n=')) || '').slice(4)) || 10;
  let rows = [];
  try {
    rows = fs.readFileSync(LEDGER, 'utf8').split(String.fromCharCode(10)).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { line('账本是空的：memory/review-human.jsonl 不存在（J10e 判 0 就是判在这里）'); return 0; }
  line('人工复核账本 ' + rows.length + ' 条（显示最近 ' + Math.min(n, rows.length) + '）');
  for (const r of rows.slice(-n)) {
    line('  ' + String(r.at || '').slice(0, 16).replace('T', ' ') + '  ' + r.taskId + '  ' + r.humanVerdict + '（by ' + r.by + '）判 ' + r.judgeState);
    line('    ' + String(r.note || '').slice(0, 100));
  }
  const humans = rows.filter((r) => r.by === 'human').length;
  line('');
  line('其中 by=human ' + humans + ' 条 / 其它 ' + (rows.length - humans) + ' 条');
  return 0;
}

const [cmd, ...rest] = process.argv.slice(2);
const code = cmd === 'list' ? cmdList(rest) : cmd === 'record' ? cmdRecord(rest) : cmd === 'show' ? cmdShow(rest) : (line('用法：list | record <taskId> --verdict agree|disagree --note "..." | show'), 2);
process.exit(code || 0);
