#!/usr/bin/env node
// VOW 命令行：parse（愿望 → 可判条目）与 forge（可判条目 → 能跑的断言）。
// 铁律：forge 铸不出来的条目一律 skeleton（test.skip），绝不用空断言冒充判官。
import fs from 'node:fs';
import path from 'node:path';
import { parseWish, formatWish } from './lib/vow.mjs';
import { forge, writeForged } from './lib/vow-forge.mjs';

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
// 第一个位置参数是子命令（forge），第二个才是愿望文本 —— 别把 'forge' 当愿望喂给解析器
const positional = args.filter((a) => !a.startsWith('--') && a !== opt('--file') && a !== opt('--out') && a !== opt('--root'));
const textArg = opt('--file') ? fs.readFileSync(opt('--file'), 'utf8') : positional.find((a) => a !== 'forge');
const cmd = args[0] === 'forge' ? 'forge' : 'parse';

if (!textArg) {
  console.log('用法：node vow.mjs "把 200 张照片按日期分文件夹…"');
  console.log('      node vow.mjs forge --file wish.txt --root <目录> [--out <输出目录>]');
  process.exit(2);
}

const wish = parseWish(textArg);
if (cmd === 'parse') {
  console.log(formatWish(wish));
  process.exit(0);
}

const r = forge(wish, { root: path.resolve(opt('--root', process.cwd())) });
const outDir = path.resolve(opt('--out', path.join(process.cwd(), '.atw', 'vow')));
const file = writeForged(r, outDir);
console.log('铸出 ' + r.forged + ' 条可机械判 · ' + r.skeleton + ' 条 skeleton · 判不了的 ' + r.unjudgeable.length + ' 处');
for (const u of r.unjudgeable) console.log('  · 判不了：' + u.text + '（' + u.why + '）');
console.log('产物：' + path.relative(process.cwd(), file));
console.log('跑它：node --test ' + path.relative(process.cwd(), file));
