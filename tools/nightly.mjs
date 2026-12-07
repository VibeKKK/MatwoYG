#!/usr/bin/env node
// 每晚跑一次全量测试，结果落 .atw/nightly/<日期>.json
//
// 为什么不在 pre-push 里跑：push 时多等两分钟，跳过 --no-tests 就变成常态
// （实测 .atw/gate.log 里 tests 步被跳过 711 次，226 个测试在自动化里从不运行）。
// 夜里没人等，跑得起。
//
// 并行度用环境变量 TEST_PARALLEL=2（test/all.mjs 只认这个，没有 --parallel 参数）：
//   2026-12-02 实测 223 个测试文件 —— 1 路 160.9s（还带 14 个假红）/ 2 路 107.6s /
//   4 路 156.0s / 8 路 212.0s。每个测试自己 spawn 子进程，外层再并发只是抢 CPU。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 计划任务启动时带 --scheduled；人手动敲不带。这两个必须长得不一样，否则
// 「昨晚自动跑了」和「我三天前手跑过一次」在 status 上是同一个样子（2026-12-04 踩过）。
const SCHEDULED = process.argv.includes('--scheduled');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const DIR = path.join(ROOT, '.atw', 'nightly');
const KEEP = 30;
// 45 分钟：2026-12-04 是 259 个测试文件、2 路并行 689s，2026-12-05 长到 336 个，
// 线性外推 689s * 336 / 259 ≈ 894s（约 15 分钟）；再加几个 39s 级慢测试落在最后的长尾，
// 留到 45 分钟。20 分钟那档在 12-05 03:00 跑到 1200083ms 被杀，等于整晚白跑。
const TIMEOUT_MS = 45 * 60 * 1000;

const t0 = Date.now();
const r = spawnSync(process.execPath, ['test/all.mjs'], {
  cwd: ROOT,
  encoding: 'utf8',
  timeout: TIMEOUT_MS,
  env: { ...process.env, TEST_PARALLEL: '2', ATWO_COST: '0' },
});
const ms = Date.now() - t0;
const out = String(r.stdout || '') + String(r.stderr || '');

// test/all.mjs 的末行形如「✓ 通过 223 / 223 · 用时 107.6s」或「✗ 通过 221 / 223 …」
const nums = out.match(/通过\s*(\d+)\s*\/\s*(\d+)/);
const fails = [...new Set([...out.matchAll(/✗\s+(\S+\.test\.mjs)/g)].map((m) => m[1]))];

// 超时被杀时拿不到末行的「通过 N / M」，pass/total 只能留 null（不猜）；
// 但已经抓到的 fails 是实打实跑红的，可以反推「至少这么多个没过」，
// 否则落盘的三个 null 看不出是「没跑完」还是「全过」。
const timeoutMin = Number((ms / 60000).toFixed(1));

const rec = {
  at: new Date().toISOString(),
  code: r.status,
  ms,
  pass: nums ? Number(nums[1]) : null,
  total: nums ? Number(nums[2]) : null,
  fail: nums ? Math.max(0, Number(nums[2]) - Number(nums[1])) : null,
  fails: fails.slice(0, 30),
  timedOut: !!r.error,
  timeoutNote: r.error
    ? '跑满 ' + timeoutMin + ' 分钟被杀，通过数未知，已知失败 ' + fails.length + ' 个'
    : null,
  trigger: SCHEDULED ? 'scheduled' : 'manual',
};

fs.mkdirSync(DIR, { recursive: true });
const dest = path.join(DIR, rec.at.slice(0, 10) + '.json');
fs.writeFileSync(dest, JSON.stringify(rec, null, 2), 'utf8');

// 只留最近 KEEP 份
const all = fs.readdirSync(DIR).filter((f) => f.endsWith('.json')).sort();
for (const f of all.slice(0, Math.max(0, all.length - KEEP))) {
  try { fs.unlinkSync(path.join(DIR, f)); } catch { }
}

console.log((rec.pass == null ? '（没读到通过数）' : rec.pass + ' 通过 / ' + rec.total + ' 个')
  + ' · ' + (ms / 1000).toFixed(0) + 's'
  + (rec.fails.length ? ' · 失败 ' + rec.fails.length + ' 个：' + rec.fails.slice(0, 5).join(', ') : '')
  + ' · ' + (SCHEDULED ? '自动' : '手动'));
process.exit(r.status === 0 ? 0 : 1);
