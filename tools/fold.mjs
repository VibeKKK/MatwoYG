// tools/fold.mjs —— 给一个真批次目录出折叠表。
//
// 用法：node tools/fold.mjs <批次目录> [--file lib/x.mjs] [--out .atw/fold] [--json] [--print]
// 产物：<out>/<批次名>/FOLD.md（另存 FOLD.json 供后续门控读）
// 注意：核验默认按批次 SNAPSHOT.json 的快照行号，不是 HEAD —— 拿 HEAD 核老批次会把真引文判成找不到。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { foldBatch, FOLD_CONTRACT } from '../lib/fold.mjs';

const argv = process.argv.slice(2);
const flag = (name, def) => { const i = argv.indexOf('--' + name); return i >= 0 && argv[i + 1] ? argv[i + 1] : def; };
const positional = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--') && !['--json', '--print'].includes(argv[i - 1])));
const lane = null;
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dir = positional[0] || flag('dir', '');
if (!dir) { console.log('用法：node tools/fold.mjs <批次目录> [--file lib/x.mjs] [--out .atw/fold] [--json] [--print]'); process.exit(2); }

const table = foldBatch(root, dir, { file: flag('file', '') || undefined });
const outRoot = path.resolve(root, flag('out', path.join('.atw', 'fold')));
const outDir = path.join(outRoot, table.taskId);
fs.mkdirSync(outDir, { recursive: true });
const mdPath = path.join(outDir, 'FOLD.md');
const jsonPath = path.join(outDir, 'FOLD.json');
fs.writeFileSync(mdPath, table.markdown);
fs.writeFileSync(jsonPath, JSON.stringify({ contract: FOLD_CONTRACT, taskId: table.taskId, at: table.at, fileHint: table.fileHint, snapFiles: table.snapFiles, gate: table.gate, children: table.children }, null, 2));

if (argv.includes('--json')) console.log(JSON.stringify({ taskId: table.taskId, gate: table.gate, mdPath: path.relative(root, mdPath).replace(/\\/g, '/'), jsonPath: path.relative(root, jsonPath).replace(/\\/g, '/') }, null, 2));
else if (argv.includes('--print')) console.log(table.markdown);
else {
  const g = table.gate;
  console.log('折叠 ' + table.taskId + '：' + g.children + ' 个子会话 · ' + g.total + ' 条折叠行 · 核过 ' + g.passed + ' · 核不过 ' + g.failed + ' · ' + g.verdict);
  console.log('机械核过率 ' + (g.passRate * 100).toFixed(1) + '% · ' + g.why);
  console.log('产物 → ' + path.relative(root, mdPath).replace(/\\/g, '/'));
}
process.exit(table.gate.ok ? 0 : 4);
