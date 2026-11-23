#!/usr/bin/env node
// owta/test/all.mjs —— 一个入口跑全部。跑完顺手报一下世界有没有被测试污染。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const files = fs.readdirSync(HERE).filter((f) => f.endsWith('.test.mjs')).sort();
const t0 = Date.now();
const r = spawnSync(process.execPath, ['--test', ...files.map((f) => path.join(HERE, f))], { stdio: 'inherit' });
const ms = Date.now() - t0;
process.stdout.write(String.fromCharCode(10) + '[all] ' + files.length + ' 个文件 · ' + ms + 'ms · exit=' + r.status + String.fromCharCode(10));
process.exit(r.status == null ? 1 : r.status);
