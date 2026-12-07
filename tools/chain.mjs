#!/usr/bin/env node
// tools/chain.mjs —— 给一次派活的产物盖章 / 校验（薄壳，逻辑在 lib/evidence-chain.mjs）
// 用法：node tools/chain.mjs <批次目录> [--seal] [--force] [--json]
import fs from 'node:fs';
import path from 'node:path';
import { seal, verify, formatVerify } from '../lib/evidence-chain.mjs';

const argv = process.argv.slice(2);
const asJson = argv.includes('--json');
const doSeal = argv.includes('--seal');
const force = argv.includes('--force');
const dir = argv.filter((x) => !String(x).startsWith('--'))[0];
if (!dir) { console.error('用法：node tools/chain.mjs <批次目录> [--seal] [--force] [--json]'); process.exit(2); }
if (!fs.existsSync(dir)) { console.error('没有这个目录：' + dir); process.exit(3); }

if (doSeal) {
  const s = seal(dir, { force });
  if (asJson) console.log(JSON.stringify(s, null, 2));
  else console.log(s.already ? '[chain] 已经盖过章，未改动 · 头 ' + String(s.head).slice(0, 12) + '…' : '[chain] 盖章 · ' + s.entries + ' 个产物 · 头 ' + String(s.head).slice(0, 12) + '…');
}
const r = verify(dir);
if (asJson) console.log(JSON.stringify(r, null, 2));
else console.log(formatVerify(r));
process.exit(r.ok ? 0 : (r.sealed ? 4 : 5));