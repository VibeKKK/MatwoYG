#!/usr/bin/env node
// exp/timers/harness.mjs —— undici timers 复刻实验的夹具（缺口①②的验收装置）。
//
// 判据只有一个，而且是别人写的：undici 自带的 test/timers.js，14 条。
// 本文件不做任何评判，只负责「把候选实现放进 undici 的目录形状里，让原版测试跑起来，数通过几条」。
//
// 为什么要这样：MG 自己的测试永远偏袒自己的实现。这套夹具的价值在于
// **尺子是别人写的**，所以它给出的分数不归我们解释。
//
// 用法：
//   node exp/timers/harness.mjs                       # 跑参考实现（应当 14/14）
//   node exp/timers/harness.mjs --impl <文件.mjs>      # 跑候选实现
//   node exp/timers/harness.mjs --stub                 # 跑空壳（看"什么都不做能骗到几分"）
//   node exp/timers/harness.mjs --json
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MG_ROOT = path.resolve(HERE, '..', '..');
const UNDICI = path.join(MG_ROOT, '_external', 'undici');
const REF_IMPL = path.join(UNDICI, 'lib', 'util', 'timers.js');
const TEST_FILE = path.join(UNDICI, 'test', 'timers.js');
const ELB = path.join(UNDICI, 'test', 'utils', 'event-loop-blocker.js');

const STUB = `'use strict'
// 空壳：只给形状，不给行为。它存在的意义是量出"这个判官能被多少白拿的分骗到"。
function setTimeoutStub (fn, delay) {
  const t = Object.create(null)
  t._idleStart = -1
  t._idleTimeout = delay
  t._destroyed = false
  t.ref = () => t
  t.unref = () => t
  t.hasRef = () => true
  t.refresh = () => t
  t.close = () => t
  return t
}
function clearTimeoutStub () {}
module.exports = { setTimeout: setTimeoutStub, clearTimeout: clearTimeoutStub }
`;

function parseArgs(argv) {
  const arg = (n, d = '') => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
  return { impl: arg('--impl'), stub: argv.includes('--stub'), json: argv.includes('--json'), keep: argv.includes('--keep'), raw: argv.includes('--raw') };
}

/** 在临时目录里搭出 undici 的最小目录形状，只替换 lib/util/timers.js。 */
function buildTree(implPath, implSource) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'timers-'));
  fs.mkdirSync(path.join(root, 'lib', 'util'), { recursive: true });
  fs.mkdirSync(path.join(root, 'test', 'utils'), { recursive: true });
  // 原版测试依赖这三样：tspl / fake-timers（走 undici 的 node_modules）+ 自己的 event-loop-blocker
  fs.copyFileSync(TEST_FILE, path.join(root, 'test', 'timers.js'));
  if (fs.existsSync(ELB)) fs.copyFileSync(ELB, path.join(root, 'test', 'utils', 'event-loop-blocker.js'));
  if (implSource != null) fs.writeFileSync(path.join(root, 'lib', 'util', 'timers.js'), implSource);
  else fs.copyFileSync(implPath, path.join(root, 'lib', 'util', 'timers.js'));
  // undici 的 package.json 里 type=commonjs，测试用 require；照抄一份防止 ESM 误判
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'timers-fixture', private: true, type: 'commonjs' }, null, 2));
  // 依赖从 undici 的 node_modules 借（本机没有 npm，装不了新的）
  try { fs.symlinkSync(path.join(UNDICI, 'node_modules'), path.join(root, 'node_modules'), 'junction'); } catch { /* 已有或权限不足都不致命 */ }
  return root;
}

function runSuite(dir) {
  const r = spawnSync(process.execPath, ['--test', 'test/timers.js'], {
    cwd: dir, encoding: 'utf8', timeout: 180000,
    env: { ...process.env, NODE_PATH: path.join(UNDICI, 'node_modules') },
  });
  const out = String(r.stdout || '') + String(r.stderr || '');
  const num = (k) => { const m = out.match(new RegExp('(?:^|\\n)[^\\n]*?\\b' + k + '\\s+(\\d+)')); return m ? Number(m[1]) : null; };
  const pass = num('pass'); const fail = num('fail'); const total = num('tests');
  const failed = [...out.matchAll(/✖\s+([^\n(]+)/g)].map((m) => m[1].trim()).slice(0, 20);
  return { ok: r.status === 0, status: r.status, pass, fail, total, failed, raw: out.slice(-4000) };
}

const args = parseArgs(process.argv);
let label = '参考实现';
let dir = null;
let implSource = null;
if (args.stub) { label = '空壳'; implSource = STUB; }
else if (args.impl) { label = path.basename(args.impl); if (!fs.existsSync(args.impl)) { console.error('✗ 找不到实现：' + args.impl); process.exit(3); } }
else { label = '参考实现（undici lib/util/timers.js）'; }

try {
  dir = buildTree(args.impl || REF_IMPL, implSource);
  const r = runSuite(dir);
  const total = r.total || 14;
  const pass = r.pass == null ? 0 : r.pass;
  const result = { ok: r.ok, contract: 'atwo-timers-harness/1', label, pass, fail: r.fail, total, ratio: +(pass / total).toFixed(3), failed: r.failed };
  if (args.json) {
    process.stdout.write(JSON.stringify(args.stub ? result : { ...result, raw: undefined }, null, 2) + '\n');
  } else {
    console.log('夹具：undici 自带 test/timers.js（' + total + ' 条）');
    console.log('被测：' + label);
    console.log('结果：' + pass + '/' + total + ' 通过（' + Math.round((pass / total) * 100) + '%）' + (r.ok ? ' · 全绿' : ''));
    if (r.failed && r.failed.length) { console.log('红的：'); for (const f of r.failed) console.log('  ✗ ' + f); }
    if (args.raw) console.log(r.raw);
  }
  if (!args.keep && dir) fs.rmSync(dir, { recursive: true, force: true });
  process.exit(r.ok ? 0 : 4);
} catch (e) {
  if (dir && !args.keep) fs.rmSync(dir, { recursive: true, force: true });
  console.error('✗ 夹具自身出错：' + String((e && e.message) || e));
  process.exit(5);
}
