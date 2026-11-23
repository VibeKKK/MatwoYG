// 判官：只认跑出来的数，不认说法。
// 契约：node judge.mjs <artifact.mjs> → 单行 JSON {"passed","total","fail":[…],"detail":{…}}
import { pathToFileURL } from 'node:url';

const CASES = [
  { name: '空数组 → 空结果', in: [], want: { total: { changes: 0, cases: 0 }, families: {}, lastAt: null } },
  { name: 'null → 空结果（不抛）', in: null, want: { total: { changes: 0, cases: 0 }, families: {}, lastAt: null } },
  { name: '非数组 → 空结果', in: 'x', want: { total: { changes: 0, cases: 0 }, families: {}, lastAt: null } },
  {
    name: '单条有效',
    in: [{ task: 't1', ext: 'undici', cases: 14, at: '2026-11-23T01:00:00Z' }],
    want: { total: { changes: 1, cases: 14 }, families: { undici: { changes: 1, cases: 14 } }, lastAt: '2026-11-23T01:00:00Z' },
  },
  {
    name: '同一个 ext 两条累加',
    in: [{ task: 't1', ext: 'undici', cases: 14, at: '2026-11-23T01:00:00Z' }, { task: 't2', ext: 'undici', cases: 6, at: '2026-11-23T02:00:00Z' }],
    want: { total: { changes: 2, cases: 20 }, families: { undici: { changes: 2, cases: 20 } }, lastAt: '2026-11-23T02:00:00Z' },
  },
  {
    name: '两个 ext 按字典序',
    in: [{ task: 't1', ext: 'zeta', cases: 3, at: 'a' }, { task: 't2', ext: 'alpha', cases: 5, at: 'b' }],
    want: { total: { changes: 2, cases: 8 }, families: { alpha: { changes: 1, cases: 5 }, zeta: { changes: 1, cases: 3 } }, lastAt: 'b' },
  },
  { name: '缺 task → 跳过', in: [{ ext: 'e', cases: 3, at: 'a' }], want: { total: { changes: 0, cases: 0 }, families: {}, lastAt: null } },
  { name: 'task 空串 → 跳过', in: [{ task: '', ext: 'e', cases: 3, at: 'a' }], want: { total: { changes: 0, cases: 0 }, families: {}, lastAt: null } },
  { name: 'cases=0 → 跳过（不进 family）', in: [{ task: 't', ext: 'e', cases: 0, at: 'a' }], want: { total: { changes: 0, cases: 0 }, families: {}, lastAt: null } },
  { name: 'cases 负数 → 跳过', in: [{ task: 't', ext: 'e', cases: -1, at: 'a' }], want: { total: { changes: 0, cases: 0 }, families: {}, lastAt: null } },
  { name: 'cases 非整数 → 跳过', in: [{ task: 't', ext: 'e', cases: 2.5, at: 'a' }], want: { total: { changes: 0, cases: 0 }, families: {}, lastAt: null } },
  { name: 'cases 是字符串 → 跳过', in: [{ task: 't', ext: 'e', cases: '14', at: 'a' }], want: { total: { changes: 0, cases: 0 }, families: {}, lastAt: null } },
  {
    name: '缺 ext → unknown',
    in: [{ task: 't', cases: 2, at: 'a' }],
    want: { total: { changes: 1, cases: 2 }, families: { unknown: { changes: 1, cases: 2 } }, lastAt: 'a' },
  },
  {
    name: 'at 缺失只影响 lastAt',
    in: [{ task: 't1', ext: 'e', cases: 1 }, { task: 't2', ext: 'e', cases: 2, at: '2026-01-01' }],
    want: { total: { changes: 2, cases: 3 }, families: { e: { changes: 2, cases: 3 } }, lastAt: '2026-01-01' },
  },
  {
    name: 'at 全是空串 → lastAt null',
    in: [{ task: 't1', ext: 'e', cases: 1, at: '' }, { task: 't2', ext: 'e', cases: 2, at: '   ' }],
    want: { total: { changes: 2, cases: 3 }, families: { e: { changes: 2, cases: 3 } }, lastAt: null },
  },
  {
    name: '混合脏数据只留合法的',
    in: [
      { task: 'ok1', ext: 'undici', cases: 14, at: '2026-11-23T01:00:00Z' },
      { task: '', ext: 'undici', cases: 99 },
      null,
      { task: 'ok2', ext: 'quarry', cases: 3, at: '2026-11-24T00:00:00Z' },
      { task: 'bad', ext: 'quarry', cases: -5 },
    ],
    want: {
      total: { changes: 2, cases: 17 },
      families: { quarry: { changes: 1, cases: 3 }, undici: { changes: 1, cases: 14 } },
      lastAt: '2026-11-24T00:00:00Z',
    },
  },
];

const TOTAL = CASES.length;
const out = (passed, fail, detail) => console.log(JSON.stringify({ passed, total: TOTAL, fail, detail }));
const J = (x) => { try { return JSON.stringify(x) === undefined ? String(x) : JSON.stringify(x); } catch { return String(x); } };

const file = process.argv[2];
let mod;
try {
  mod = await import(pathToFileURL(file).href + '?t=' + Date.now());
} catch (e) {
  out(0, ['import 失败：' + String(e.message).slice(0, 160)], { pass: 0, fail: TOTAL });
  process.exit(0);
}
const f = mod.f || mod.default;
if (typeof f !== 'function') {
  out(0, ['没有导出 f'], { pass: 0, fail: TOTAL });
  process.exit(0);
}

const same = (a, b) => {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  const ka = Object.keys(a); const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  // 键顺序也要一致：这是契约为「人可 diff」付的代价
  for (let i = 0; i < ka.length; i += 1) if (ka[i] !== kb[i]) return false;
  return ka.every((k) => same(a[k], b[k]));
};

let passed = 0; const fail = []; const detail = [];
for (const c of CASES) {
  let got;
  const input = c.in === null || typeof c.in !== 'object' ? c.in : JSON.parse(JSON.stringify(c.in));
  try { got = f(input); } catch (e) { fail.push(c.name); detail.push(c.name + ' 抛错 ' + String(e.message).slice(0, 80)); continue; }
  let frozen = false;
  try { frozen = !same(input, c.in); } catch { frozen = true; }
  if (frozen) { fail.push(c.name); detail.push(c.name + ' 修改了入参'); continue; }
  if (same(got, c.want)) passed += 1;
  else { fail.push(c.name); detail.push(c.name + ' 得 ' + J(got).slice(0, 220) + '，要 ' + J(c.want).slice(0, 220)); }
}
out(passed, fail, { pass: passed, fail: TOTAL - passed });
