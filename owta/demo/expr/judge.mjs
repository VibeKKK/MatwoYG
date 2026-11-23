// owta/demo/expr/judge.mjs —— 十档难度，从「只认数字」到「嵌套括号 + 小数 + 负号」。
import { pathToFileURL } from 'node:url';
const CASES = [
  ['1', 1],
  ['1+2', 3],
  ['1+2*3', 7],
  ['(1+2)*3', 9],
  ['10-3-2', 5],
  ['8/2/2', 2],
  ['1.5+2.5', 4],
  ['-3+5', 2],
  ['((2+3)*(4-1))', 15],
  [' 1 + 2 * 3 ', 7],
];
const TOTAL = CASES.length;
const out = (passed, detail) => console.log(JSON.stringify({ passed, total: TOTAL, detail }));
let mod;
try { mod = await import(pathToFileURL(process.argv[2]).href); }
catch (e) { out(0, ['import 失败：' + String(e.message).slice(0, 120)]); process.exit(0); }
const f = mod.f || mod.default;
if (typeof f !== 'function') { out(0, ['没有导出 f']); process.exit(0); }
let passed = 0; const detail = [];
for (const [src, want] of CASES) {
  let got;
  try { got = f(src); } catch (e) { detail.push(JSON.stringify(src) + ' 抛错 ' + String(e.message).slice(0, 60)); continue; }
  if (got === want) passed += 1;
  else detail.push(JSON.stringify(src) + ' 得 ' + JSON.stringify(got) + '，要 ' + want);
}
out(passed, detail);
