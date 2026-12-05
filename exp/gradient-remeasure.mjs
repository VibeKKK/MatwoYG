#!/usr/bin/env node
// 重测矿脉梯度：把 gradient.json 里的历史数换成当轮实测。
//
// 判官统一约定 argv[2] = 候选路径（或目录）。表里给出参考实现与空壳，跑两遍写盘：
//   { ref, total, stub, at, by: 'remeasure', judge: <文件名> }
//
// 跑不动的矿脉不写盘（保留历史数并在输出里点名），绝不猜一个数出来。
//
// 用法：node exp/gradient-remeasure.mjs [--only id,id] [--dry]
// 退出码：0 全部重测成功 / 4 有矿脉重测失败（已跑成功的仍写盘）

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

// id → { judge, ref, stub }
const ENTRY = { 'readable': 'readable.cjs', 'mock-utils': 'mock-utils.cjs', 'snapshot-recorder': 'recorder.cjs', 'errors': 'errors.cjs', 'decorator-handler': 'index.js' };

// 这几条的判官不是「目录里放 entry」，ref 形态未接，重测会给出垃圾数（如 readable 2/1），
// 因此不重测、保留历史数并如实输出。
const SKIP = new Set(['readable', 'mock-utils', 'snapshot-recorder', 'decorator-handler']);

const TABLE = {
  'fixed-queue': { judge: 'judge.cjs', ref: '_external/undici/lib/dispatcher/fixed-queue.js', stub: 'dispatch/mines/fixed-queue/stub.cjs', flags: ['json', '--drive'] },
  'socks5-utils': { judge: 'judge.cjs', ref: '_external/undici/lib/core/socks5-utils.js', stub: 'dispatch/mines/socks5-utils/stub.cjs', flags: ['json', '--drive'] },
  'readable': { judge: 'judge.cjs', ref: '_external/undici/lib/api/readable.js', stub: 'dispatch/mines/readable/stub' },
  'errors': { judge: 'judge.cjs', ref: '_external/undici/lib/core/errors.js', stub: 'dispatch/mines/errors/stub/errors.cjs', flags: ['--drive'] },
  'mock-utils': { judge: 'judge.cjs', ref: '_external/undici/lib/mock/mock-utils.js', stub: 'dispatch/mines/mock-utils/stub' },
  'snapshot-recorder': { judge: 'judge.cjs', ref: '_external/undici/lib/core/snapshot-recorder.js', stub: 'dispatch/mines/snapshot-recorder/stub' },
  'decorator-handler': { judge: 'judge.cjs', ref: '_external/undici/lib/handler/decorator-handler.js', stub: 'dispatch/mines/decorator-handler/stub' },
  'dispatcher': { judge: 'judge.cjs', ref: '_external/undici/lib/dispatcher/dispatcher.js', stub: 'exp/dispatcher/stub.cjs', flags: ['--drive'] },
  'dlv': { judge: 'judge.cjs', ref: '_external/dlv/index.js', stub: 'dispatch/mines/dlv/stub/dlv.cjs', flags: ['--drive'] },
  'coreutil': { judge: 'judge.cjs', ref: '_external/undici/lib/core/util.js', stub: 'dispatch/mines/coreutil/stub/util.js' },
  'parse-http-date': { judge: 'judge.mjs', ref: '_external/undici/lib/util/date.js', stub: 'exp/date/stub.mjs', flags: ['--drive'] },
  'verified-change': { judge: 'judge.mjs', ref: 'dispatch/mines/verified-change/_ref.mjs', stub: 'dispatch/mines/verified-change/seed.mjs' },
  'nanoid-core': { judge: 'judge.mjs', ref: '_external/nanoid', stub: 'dispatch/mines/nanoid-core/stub' },
  'decompress': { judge: 'judge.cjs', ref: '_external/undici/lib/interceptor/decompress.js', stub: 'dispatch/mines/decompress/stub/decompress.js', flags: ['json', '--drive'] },
  'memory-cache-store': { judge: 'judge.cjs', ref: '_external/undici/lib/cache/memory-cache-store.js', stub: 'dispatch/mines/memory-cache-store/stub.cjs', flags: ['--drive'] },
  'response': { judge: 'judge.cjs', ref: '_external/undici/lib/web/fetch/response.js', stub: 'dispatch/mines/response/stub/response.js', flags: ['json', '--drive'] },
};

function materialize(p, entry) {
  const abs = path.resolve(ROOT, p);
  let st; try { st = fs.statSync(abs); } catch { return { dir: abs }; }
  if (!st.isFile() || !entry) return { dir: abs };
  const d = fs.mkdtempSync(path.join(ROOT, '.tmp-grad-'));
  const copy = path.join(d, entry);
  fs.copyFileSync(abs, copy);
  // 有的判官要吃「文件路径」（它自己做沙箱），有的要吃「目录」。两个都给，调用方按需取。
  return { dir: d, tmp: d, file: copy };
}

function runJudge(mineDir, judge, cand, flags) {
  const extra = Array.isArray(flags) ? flags : [];
  const r = spawnSync(process.execPath, [path.join(mineDir, judge), cand, ...extra], {
    cwd: ROOT, encoding: 'utf8', timeout: 180000,
  });
  const out = (r.stdout || '') + (r.stderr || '');
  let v = null;
  for (const line of out.split('\n')) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    try {
      const j = JSON.parse(t);
      if (j && Number.isFinite(Number(j.total != null ? j.total : j.tests))) v = j;
    } catch { /* 跳过非 JSON 行 */ }
  }
  return { v, out, code: r.status };
}

const only = (() => {
  const i = process.argv.indexOf('--only');
  return i > 0 ? String(process.argv[i + 1] || '').split(',').filter(Boolean) : null;
})();
const dry = process.argv.includes('--dry');

const ok = [];
const skipped = [];
const failed = [];
for (const [id, t] of Object.entries(TABLE)) {
  if (only && !only.includes(id)) continue;
  if (SKIP.has(id)) { skipped.push(id); continue; }
  const mineDir = path.join(ROOT, 'dispatch', 'mines', id);
  if (!fs.existsSync(path.join(mineDir, t.judge))) { failed.push(id + '（没有 ' + t.judge + '）'); continue; }
  const ra = materialize(t.ref, ENTRY[id]);
  const rb = materialize(t.stub, ENTRY[id]);
  const a = runJudge(mineDir, t.judge, ra.file || ra.dir, t.flags);
  const b = runJudge(mineDir, t.judge, rb.file || rb.dir, t.flags);
  if (ra.tmp) fs.rmSync(ra.tmp, { recursive: true, force: true });
  if (rb.tmp) fs.rmSync(rb.tmp, { recursive: true, force: true });
  if (!a.v || !b.v || a.v.total <= 0 || b.v.total <= 0) {
    failed.push(id + '（判官没给出 JSON 汇总：ref=' + (a.v && (a.v.total != null ? a.v.total : a.v.tests) > 0 ? 'ok' : 'no') + ' stub=' + (b.v && (b.v.total != null ? b.v.total : b.v.tests) > 0 ? 'ok' : 'no') + '）');
    continue;
  }
  const rec = {
    ref: Number(a.v.passed), total: Number(a.v.total != null ? a.v.total : a.v.tests), stub: Number(b.v.passed),
    at: new Date().toISOString(), by: 'remeasure', judge: t.judge,
  };
  if (!dry) {
    // 重测只刷新实测数，不许抹掉 shape/drive/note/upstream 这些人工记录
    const gp = path.join(mineDir, "gradient.json");
    let prev = {};
    try { prev = JSON.parse(fs.readFileSync(gp, "utf8")); } catch { prev = {} }
    fs.writeFileSync(gp, JSON.stringify({ ...prev, ...rec }, null, 2) + String.fromCharCode(10), "utf8");
  }
  ok.push(rec.stub >= rec.total ? id + '（无梯度 ' + rec.stub + '/' + rec.total + '）' : id + ' ' + rec.ref + '/' + rec.total + '·空壳 ' + rec.stub);
}

console.log('重测 ' + ok.length + ' 个' + (dry ? '（dry，未写盘）' : ''));
for (const s of ok) console.log('  ✓ ' + s);
if (skipped.length) console.log('未重测（ref 形态未接，保留历史数）：' + skipped.join(', '));
if (failed.length) {
  console.log('没测成的（保留历史数）：');
  for (const s of failed) console.log('  ✗ ' + s);
}
process.exit(failed.length ? 4 : 0);
