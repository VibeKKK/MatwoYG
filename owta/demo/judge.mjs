// owta/demo/judge.mjs —— 世界的尺子。只认跑出来的数，不认说法。
import { pathToFileURL } from 'node:url';
const file = process.argv[2];
const CASES = [[0, 0], [1, 1], [3, 6], [10, 55], [100, 5050]];
const TOTAL = CASES.length;
const out = (passed, detail) => console.log(JSON.stringify({ passed, total: TOTAL, detail }));
let mod;
try { mod = await import(pathToFileURL(file).href); }
catch (e) { out(0, ['import 失败：' + String(e.message).slice(0, 160)]); process.exit(0); }
const f = mod.f || mod.default;
if (typeof f !== 'function') { out(0, ['没有导出 f']); process.exit(0); }
let passed = 0; const detail = [];
for (const [n, want] of CASES) {
  let got;
  try { got = f(n); } catch (e) { detail.push('f(' + n + ') 抛错 ' + String(e.message).slice(0, 80)); continue; }
  if (got === want) passed += 1;
  else detail.push('f(' + n + ') 得 ' + JSON.stringify(got) + '，要 ' + want);
}
out(passed, detail);
