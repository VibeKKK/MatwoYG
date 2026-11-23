// owta/demo/fib/judge.mjs —— 双约束：算得对（跨精度边界）+ 算得快（超时即失败）。
//
// 2026-11-19 契约化：期望值、用例数、时间预算全部从 judge-contract.json 读，
// 代码里不再写任何一个字面量。理由是 atwo 那条判据 —— 「阈值只许在契约里定义一次」。
// 写死在代码里等于尺子藏在代码里：改了没人知道，改完旧结论还算不算也没人知道。
//
// 另一条踩过的坑：期望值写成 Number 字面量（2880067194370816120）时，JS 在解析那一刻
// 就已经把它舍入成 2880067194370816000 —— 尺子自己说谎，而且看不出来。
// 所以契约里存字符串，这里转 BigInt。
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

const HERE = import.meta.dirname;
const CONTRACT_FILE = path.join(HERE, 'judge-contract.json');

function bail(why) {
  console.log(JSON.stringify({ passed: 0, total: 1, detail: [why] }));
  process.exit(0);
}

let contract;
try { contract = JSON.parse(fs.readFileSync(CONTRACT_FILE, 'utf8')); }
catch (e) { bail('契约读不到：' + CONTRACT_FILE + '（' + String(e.message).slice(0, 60) + '）'); }
if (!contract || !Array.isArray(contract.expected) || !contract.expected.length) bail('契约里没有 expected');

let CASES;
try { CASES = contract.expected.map(([n, v]) => [Number(n), BigInt(v)]); }
catch (e) { bail('契约里的期望值不是合法整数：' + String(e.message).slice(0, 60)); }
const TOTAL = Number(contract.cases) || CASES.length;
const BUDGET_MS = Number(contract.budgetMs) || 400;

const out = (passed, detail) => console.log(JSON.stringify({ passed, total: TOTAL, detail }));
let mod;
try { mod = await import(pathToFileURL(process.argv[2]).href); }
catch (e) { out(0, ['import 失败：' + String(e.message).slice(0, 120)]); process.exit(0); }
const f = mod.f || mod.default;
if (typeof f !== 'function') { out(0, ['没有导出 f']); process.exit(0); }
let passed = 0; const detail = [];
const t0 = Date.now();
for (const [n, want] of CASES) {
  if (Date.now() - t0 > BUDGET_MS) { detail.push('n=' + n + ' 没轮到就超时了（预算 ' + BUDGET_MS + 'ms）'); break; }
  let got;
  try { got = f(n); } catch (e) { detail.push('f(' + n + ') 抛错 ' + String(e.message).slice(0, 60)); continue; }
  let okv = false;
  try { okv = BigInt(got) === want; } catch { okv = false; }
  if (okv) passed += 1;
  else detail.push('f(' + n + ') 得 ' + String(got) + '，要 ' + String(want));
}
out(passed, detail);