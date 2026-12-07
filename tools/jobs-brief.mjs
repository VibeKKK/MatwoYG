#!/usr/bin/env node
// jobs-brief.mjs —— 把 .atw/jobs/<id>.json 读成一行。
//
// 为什么要有这个：子 agent 回来给我 800 字，那 800 字占着我的上下文整个会话。
// 而账本里的事实（改了什么、验没验、什么结论）一行就够。
//
// 用法：
//   node tools/jobs-brief.mjs                 最近 10 条，每条一行
//   node tools/jobs-brief.mjs --unseen        只看没收过的
//   node tools/jobs-brief.mjs --id <jobId>    看一条（含全量字段）
//   node tools/jobs-brief.mjs --json          结构化输出
//
// 设计口径：只读，不写、不改 seen 标记（那是 mg job 的事）。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const JOBS = process.env.ATWO_JOBS_DIR || path.join(ROOT, '.atw', 'jobs');

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const arg = (f, d) => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};

const TTY = process.stdout.isTTY;
const C = TTY
  ? { ok: '\x1b[32m', bad: '\x1b[31m', warn: '\x1b[33m', off: '\x1b[0m' }
  : { ok: '', bad: '', warn: '', off: '' };

function sec(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n < 0) return '?';
  return n >= 60000 ? (n / 60000).toFixed(1) + 'm' : (n / 1000).toFixed(0) + 's';
}

function spanMs(m) {
  if (Number.isFinite(Number(m.durationMs))) return Number(m.durationMs);
  const a = Date.parse(m.startedAt || '');
  const b = Date.parse(m.endedAt || '');
  return Number.isFinite(a) && Number.isFinite(b) ? b - a : NaN;
}

// patch：改了哪些文件、跑没跑验收、合没合入
function briefPatch(d) {
  const parts = Array.isArray(d.parts) ? d.parts : [];
  const changed = new Set();
  let tested = 0;
  let failed = 0;
  for (const p of parts) {
    for (const f of p.changed || []) changed.add(f);
    const t = p.tests;
    if (t && t.cmd) {
      if (t.ok) tested += 1;
      else failed += 1;
    }
  }
  const bits = [];
  if (changed.size) {
    const list = [...changed];
    bits.push('改 ' + list.length + ' 个文件（' + list.slice(0, 3).join(', ') + (list.length > 3 ? ' …' : '') + '）');
  } else {
    bits.push('一个文件都没改');
  }
  if (failed) bits.push(C.bad + '验收失败 ' + failed + ' 路' + C.off);
  else if (tested) bits.push('验收通过 ' + tested + ' 路');
  else bits.push(C.warn + '没跑验收' + C.off);
  const ap = d.apply;
  if (ap && ap.ok) bits.push('已合入');
  else if (ap && !ap.ok) bits.push(C.bad + '合入失败' + C.off);
  return bits.join(' · ');
}

// fanout：几过几重做几没票、几路、结论、几张弱证据
function briefFanout(d) {
  const s = d.summary || {};
  const c = s.counts || {};
  const bits = [
    (c.PASS || 0) + ' 过 / ' + (c.REVISE || 0) + ' 重做 / ' + (c.unreviewed || 0) + ' 没票',
    (s.total || 0) + ' 路',
  ];
  if (s.state) bits.push('结论 ' + s.state);
  const weak = (d.reviews || []).filter((r) => r && (r.weak || r.downgraded)).length;
  if (weak) bits.push(C.warn + '其中 ' + weak + ' 张弱证据' + C.off);
  const bad = (d.children || []).filter((x) => x && x.ok === false).length;
  if (bad) bits.push(C.bad + bad + ' 路没回来' + C.off);
  return bits.join(' · ');
}

// should 拒派：哪几条信号把它拦下的
function briefShould(d) {
  const bits = ['should 拒了（score ' + d.score + '）'];
  for (const sg of (d.signals || []).slice(0, 2)) bits.push(sg.evidence + ' → ' + sg.why);
  return bits.join(' · ');
}

const BY_VERB = { patch: briefPatch, fanout: briefFanout, should: briefShould };

export function briefOf(meta) {
  if (!meta || typeof meta !== 'object') return '读不懂这份记录';
  if (meta.data && meta.data.refusedBy) {
    return (meta.code === 0 ? C.ok + '✓' : C.bad + '✗ ' + meta.data.refusedBy) + ' · ' + briefShould(meta.data);
  }
  const fn = BY_VERB[meta.verb];
  const detail = fn ? fn(meta.data || {}) : (meta.data && meta.data.ok === false ? '产物不 ok' : '有结果（未定义摘要）');
  const head = meta.code === 0
    ? C.ok + '✓ ' + meta.verb + C.off
    : C.bad + '✗ ' + meta.verb + '（code ' + meta.code + '）' + C.off;
  return head + ' · ' + detail + ' · ' + sec(spanMs(meta));
}

function readAll() {
  if (!fs.existsSync(JOBS)) return [];
  return fs.readdirSync(JOBS)
    .filter((f) => f.endsWith('.json'))
    .map((f) => {
      try {
        const m = JSON.parse(fs.readFileSync(path.join(JOBS, f), 'utf8'));
        return { ...m, _file: f };
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function main() {
  const id = arg('--id');
  const all = readAll();
  if (!all.length) {
    console.log('没有账本：' + JOBS);
    return 0;
  }

  if (id) {
    const m = all.find((x) => x.id === id);
    if (!m) {
      console.error('没有这个 job：' + id);
      return 2;
    }
    if (has('--json')) {
      console.log(JSON.stringify(m, null, 2));
    } else {
      console.log(briefOf(m));
      console.log('');
      console.log('文件：' + path.join(JOBS, m._file));
      console.log('起止：' + m.startedAt + ' → ' + m.endedAt);
      console.log('触发：' + (m.trigger || '未记') + ' · 看过：' + (m.seen === true ? '是' : '否'));
      if (m.note) console.log('注：' + m.note);
    }
    return 0;
  }

  const list = all
    .filter((m) => (has('--unseen') ? m.seen !== true : true))
    .sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')));
  const limit = Number(arg('--limit', 10)) || 10;
  const page = list.slice(0, limit);

  if (has('--json')) {
    console.log(JSON.stringify(page.map((m) => ({ id: m.id, verb: m.verb, code: m.code, seen: m.seen === true, brief: briefOf(m) })), null, 2));
    return 0;
  }

  const unseen = all.filter((m) => m.seen !== true).length;
  console.log('账本 ' + all.length + ' 条 · 没看过 ' + unseen + ' 条' + (has('--unseen') ? '（只列没看过的）' : ''));
  console.log('');
  for (const m of page) {
    console.log('  ' + briefOf(m));
    console.log('  ' + C.off + '    ' + m.id + '  ' + String(m.startedAt || '').slice(5, 16).replace('T', ' ') + (m.seen === true ? '' : '  ' + C.warn + '未看' + C.off));
  }
  return 0;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) process.exit(main());
