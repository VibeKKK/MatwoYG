#!/usr/bin/env node
/**
 * 哪些改动还没生效（插件改了必须重启宿主，一次 75–90 秒）。
 *
 * 为什么要有这个：2026-11-30 一晚上重启了两次，每次只带一个插件改动 ——
 * 90 秒 × 2 白等，且第二次重启前还得回忆「刚才那个到底生效没有」。
 * 正确做法是：插件改动攒着 → 一轮改完 → 一次性重启 → 按清单逐条验。
 * 这个脚本负责「攒着」那半边的记账。
 *
 * 用法：
 *   node tools/pending-restart.mjs                  # 列出未生效的插件改动 + 验证清单
 *   node tools/pending-restart.mjs --mark           # 记下「刚刚重启过」（写时间戳）
 *   node tools/pending-restart.mjs --json           # 机器可读
 *   node tools/pending-restart.mjs --since 2026-11-30T00:00:00Z   # 手指定基准时间
 *
 * 判据：插件源码（plugins-src/<plugin>/lib/*.js|mjs）的 mtime 晚于基准时间 → 未生效。
 * 基准时间来自 ~/.dsh/logs/last-restart.txt（--mark 写），没有就用最近一次进程启动的近似值。
 *
 * 退出码：有未生效改动 0（这是正常状态，不是错）/ --mark 成功 0。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const HOME = process.env.USERPROFILE || process.env.HOME || os.homedir();
const PLUGINS = path.join(HOME, '.dsh', 'plugins-src');
const LOGS = path.join(HOME, '.dsh', 'logs');
const STAMP = path.join(LOGS, 'last-restart.txt');

const argv = process.argv.slice(2);
const asJson = argv.includes('--json');
const mark = argv.includes('--mark');
const sinceAt = argv.indexOf('--since');
const sinceArg = sinceAt >= 0 ? argv[sinceAt + 1] : null;

function readSince() {
  if (sinceArg) return new Date(sinceArg);
  try {
    const t = fs.readFileSync(STAMP, 'utf8').trim();
    const d = new Date(t);
    if (Number.isFinite(d.getTime())) return d;
  } catch { /* 没记过 */ }
  // 没记过基准：退回「今天 0 点」。宁可多报，也不假装都生效了。
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

if (mark) {
  fs.mkdirSync(LOGS, { recursive: true });
  const now = new Date().toISOString();
  fs.writeFileSync(STAMP, now + '\n', 'utf8');
  console.log('已记：' + STAMP + ' = ' + now + '（重启生效基准已刷新）');
  process.exit(0);
}

const since = readSince();
const rows = [];

function walk(dir, depth = 0) {
  if (depth > 4) return;
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    if (e.name === 'node_modules' || e.name === '.git' || e.name === 'test') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { walk(p, depth + 1); continue; }
    if (!/\.(m?js|cjs)$/.test(e.name)) continue;
    const st = fs.statSync(p);
    if (st.mtime > since) {
      rows.push({
        plugin: path.relative(PLUGINS, p).split(path.sep)[0],
        file: path.relative(PLUGINS, p).replaceAll(path.sep, '/'),
        mtime: st.mtime.toISOString(),
        agoMin: Math.round((Date.now() - st.mtime.getTime()) / 60000),
      });
    }
  }
}
if (fs.existsSync(PLUGINS)) walk(PLUGINS);

// 同一个插件可能改了多个文件，按插件归并
const byPlugin = new Map();
for (const r of rows) {
  if (!byPlugin.has(r.plugin)) byPlugin.set(r.plugin, []);
  byPlugin.get(r.plugin).push(r);
}

// 每个插件重启后该怎么验 —— 写在这里而不是靠记性，因为记住的东西会在第三次重启时变成猜
const VERIFY = {
  'dsh-mg': ['node _verify.mjs  （应 26/26）', 'mg_dev list  （应 exit 0，不是 2）'],
  'dsh-model-fallback': ['node test/model_fallback.test.mjs  （应 15/15）', '看日志文件里有没有新的 "armed" 行'],
};

if (asJson) {
  console.log(JSON.stringify({ since: since.toISOString(), plugins: [...byPlugin.entries()].map(([p, files]) => ({ plugin: p, files, verify: VERIFY[p] || [] })) }, null, 2));
  process.exit(0);
}

console.log('重启基准：' + since.toISOString().slice(0, 16).replace('T', ' '));
console.log('');

if (!byPlugin.size) {
  console.log('✓ 没有未生效的插件改动（改过的都已经在这次重启前）');
  process.exit(0);
}

console.log('✗ ' + byPlugin.size + ' 个插件有改动还没生效 —— 攒着，一轮改完再重启：');
console.log('');
for (const [plugin, files] of byPlugin) {
  console.log('  ' + plugin + '  （' + files.length + ' 个文件，最近 ' + files[0].agoMin + ' 分钟前）');
  for (const f of files.slice(0, 6)) console.log('      ' + f.file);
  if (files.length > 6) console.log('      … 另有 ' + (files.length - 6) + ' 个');
  const v = VERIFY[plugin] || [];
  if (v.length) {
    console.log('    重启后验：');
    for (const line of v) console.log('      · ' + line);
  }
  console.log('');
}

console.log('重启：pwsh -File "C:\\Users\\kkk\\.dsh\\tools\\dsh-restart.ps1"（约 75–90s）');
console.log('重启起来后：node tools/pending-restart.mjs --mark');
