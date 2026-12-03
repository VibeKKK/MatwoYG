#!/usr/bin/env node
// 判官两条纪律的静态检查（第 31 轮两条教训的机制化）：
//   1) 候选模块格式必须与上游一致（上游 CJS 就不能喂 ESM，否则 require 直接炸）
//   2) 候选里抛的错误消息必须在「上游源码」原文出现过（自己重述必然改大小写/标点）
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();

function readOr (p, d = '') { try { return fs.readFileSync(p, 'utf8'); } catch { return d; } }

function formatOf (src) {
  const hasExport = /^\s*export\s+(function|const|class|default|\{)/m.test(src);
  const hasCjs = /\bmodule\.exports\s*=|\bexports\.[A-Za-z_$]+\s*=/.test(src);
  if (hasExport && !hasCjs) return 'esm';
  if (hasCjs && !hasExport) return 'cjs';
  if (hasExport && hasCjs) return 'mixed';
  return 'unknown';
}

function walk (dir, out = []) {
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(c|m)?js$/.test(e.name)) out.push(p);
  }
  return out;
}

// 上游源码池：矿脉下的 upstream/ 与 __ref*；用来核「消息原文」
// 有些矿脉只快照了测试、没快照实现（实现太大），这里显式指上游实现文件，
// 否则「错误消息必须原文出现」会全部误报。
const SOURCES = { coreutil: [`_external/undici/lib/core/util.js`] };

function upstreamPool (mineDir) {
  const files = walk(path.join(mineDir, 'upstream'));
  let text = '';
  const extra = (SOURCES[path.basename(mineDir)] || []).map((r) => path.join(ROOT, r));
  for (const f of files.concat(extra)) {
    const rel = path.relative(ROOT, f).split(String.fromCharCode(92)).join('/');
    if (/\/test\//.test(rel)) continue;
    text += readOr(f) + '\n';
  }
  return text;
}

function messagesIn (src) {
  const out = [];
  const re = /new\s+([A-Za-z_$][\w$]*(?:Error|Exception))\s*\(\s*'([^']{4,})'|new\s+([A-Za-z_$][\w$]*(?:Error|Exception))\s*\(\s*"([^"]{4,})"/g;
  let m;
  while ((m = re.exec(src))) out.push(m[2] || m[4]);
  return out;
}

function checkPair (mineDir, candAbs) {
  const problems = [];
  const cand = readOr(candAbs);
  if (!cand) return [{ rule: 'exists', msg: '候选文件不存在：' + path.relative(ROOT, candAbs).split(String.fromCharCode(92)).join('/') }];

  const upFiles = walk(path.join(mineDir, 'upstream')).filter((f) => !/\/test\//.test(f.split(String.fromCharCode(92)).join('/')));
  if (upFiles.length) {
    const upFmt = formatOf(readOr(upFiles[0]));
    const candFmt = formatOf(cand);
    if (upFmt !== 'unknown' && candFmt !== 'unknown' && upFmt !== candFmt) {
      problems.push({ rule: 'format', msg: `上游是 ${upFmt}，候选是 ${candFmt} —— 判官会按上游格式加载候选，格式不一致必然崩` });
    }
  }

  const pool = upstreamPool(mineDir);
  if (pool) {
    for (const msg of messagesIn(cand)) {
      const key = msg.split(String.fromCharCode(46)).map(function(c){return c;}).join(String.fromCharCode(46));
      if (pool.indexOf(msg) < 0) {
        problems.push({ rule: 'message', msg: `候选的错误消息在上游源码里找不到原文：'${msg.slice(0, 60)}'` });
      }
    }
  }
  return problems;
}

// --pairs <mineDir>:<candFile> 追加一对（测试用：塞假候选证明闸会红，而不是恒绿）
const EXTRA = [];
if (process.env.LINT_DEBUG) console.log('argv: ' + JSON.stringify(process.argv.slice(2)));
for (let a = 2; a < process.argv.length; a++) {
  if (process.argv[a] !== '--pairs') continue;
  const v = process.argv[a + 1] || '';
  const k = Math.max(v.lastIndexOf('|'), v.lastIndexOf(':'));
  if (k > 0) EXTRA.push([v.slice(0, k), v.slice(k + 1)]);
  a++;
}
const PAIRS = [
  ['dispatch/mines/coreutil', 'exp/coreutil/util.js'],
  ['dispatch/mines/mock-utils', 'exp/mockutils/mock-utils.cjs'],
  ['dispatch/mines/errors', 'exp/errors/errors.cjs'],
  ['dispatch/mines/socks5-utils', 'exp/socks5/socks5.js'],
];

let bad = 0;
for (const [m, c] of EXTRA) PAIRS.push([m, c]);
for (const [mine, cand] of PAIRS) {
  const probs = checkPair(path.join(ROOT, mine), path.join(ROOT, cand));
  const tag = path.basename(cand);
  if (!probs.length) { console.log(`✓ ${tag}`); continue; }
  bad += probs.length;
  console.log(`✗ ${tag}`);
  for (const p of probs) console.log(`   [${p.rule}] ${p.msg}`);
}
console.log(bad ? `共 ${bad} 处问题` : '全部通过');
process.exit(bad ? 4 : 0);
