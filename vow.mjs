#!/usr/bin/env node
// vow.mjs —— 许愿机的命令行入口。它长在 MG 的脊柱上：判官走 lib/regress.mjs，账走 lib/witness.mjs。
//
// 用法：
//   node vow.mjs "把 200 张照片按日期分文件夹，模糊的挑出来，原文件不能少"
//   node vow.mjs --file wish.txt
//   node vow.mjs "…" --json
//
// 它只做「愿望 → 可判条目」。不生测试、不跑判官 —— 那是下一步（forge）的事。

import fs from 'node:fs';
import { parseWish, formatWish, VOW_CONTRACT } from './lib/vow.mjs';

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const val = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : '';
};

let wish = val('--file') ? fs.readFileSync(val('--file'), 'utf8') : argv.filter((a) => !a.startsWith('--') && a !== val('--file')).join(' ');

const r = parseWish(wish);
if (has('--json')) {
  process.stdout.write(JSON.stringify({ contract: VOW_CONTRACT, ...r }, null, 2) + '\n');
} else {
  console.log(formatWish(r));
}
process.exit(r.ok ? 0 : 2);
