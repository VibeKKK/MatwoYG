// 题面保真规则的回归测试。
// 这些断言对应三条真实事故，不是语法练习：
//   R1 契约常量（STALL_MS 猜错 → 58 例卡 1 例）
//   R2 多用例文件（只搬 1 个 → 隔离题满分、仓库里测试红）
//   R3 判据原文（只给文件名 → 模型盲猜，0 分 → 1.0 全靠喂原文）
import {
  KIND,
  extractContractConstants,
  detectImplicitTolerance,
  buildFidelitySection,
  checkFidelity,
  formatFidelity,
} from '../lib/fidelity.mjs';

let pass = 0;
let fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; return; }
  fail++;
  console.log('  ✗ ' + name + (extra ? '  → ' + extra : ''));
}

const NL = String.fromCharCode(10);

// ---- R1: 导出常量 ----
{
  const src = [
    'export const STALL_MS = 20000;',
    'export const MIN_BYTES = 8;',
    'export const LONG = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";',
    'const PRIVATE_ONE = 42;',
    'export function f() { return 1; }',
  ].join(NL);
  const c = extractContractConstants(src);
  ok('R1 抓到 2 个导出常量', c.length === 2, 'got ' + c.length);
  ok('R1 抓到 STALL_MS=20000', c.some((x) => x.name === 'STALL_MS' && x.value === '20000'));
  ok('R1 跳过超长字面值', !c.some((x) => x.name === 'LONG'));
  ok('R1 不把非导出当契约', !c.some((x) => x.name === 'PRIVATE_ONE'));
  ok('R1 kind 正确', c.every((x) => x.kind === KIND.EXPORTED));
}

// ---- R1b: 隐式容差 ----
{
  const src = [
    'const FLOOR_MS = 2000;',
    'export function judge(sinceMs, mtimeMs) {',
    '  const floor = Number(sinceMs) - 2000;',
    '  if (Math.abs(mtimeMs - floor) < 0.001) return true;',
    '  return (sinceMs / 1000) > 0;',
    '}',
    'function fmt(ms) { return (ms / 1000).toFixed(2); }',
  ].join(NL);
  const t = detectImplicitTolerance(src);
  const kinds = new Set(t.map((x) => x.kind));
  ok('R1b 抓到内部常量', t.some((x) => x.kind === KIND.INTERNAL && x.name === 'FLOOR_MS'));
  ok('R1b 抓到魔法偏移', t.some((x) => x.kind === KIND.OFFSET && x.value === '-2000'));  ok('R1b 抓到 epsilon', t.some((x) => x.kind === KIND.EPSILON && x.value === '0.001'));
  ok('R1b 抓到单位换算', kinds.has(KIND.SCALE));
  ok('R1b 抓到舍入', t.some((x) => x.kind === KIND.ROUND && x.value === 'toFixed(2)'));
  ok('R1b 带行号', t.every((x) => typeof x.line === 'number' && x.line >= 1));
  ok('R1b 去重（1000 不重复出现两次）', t.filter((x) => x.kind === KIND.SCALE && x.value === '/1000').length === 1);
}

// ---- 题面片段 ----
{
  const sec = buildFidelitySection({
    constants: [{ kind: KIND.EXPORTED, name: 'STALL_MS', value: '20000' }],
    tolerances: [{ kind: KIND.INTERNAL, name: 'FLOOR_MS', value: '2000', line: 3 }],
  });
  ok('片段含契约常量标题', sec.includes('## 契约常量'));
  ok('片段含 STALL_MS = 20000', sec.includes('STALL_MS = 20000'));
  ok('片段含隐式容差标题', sec.includes('## 隐式容差与换算'));
  ok('片段标注原实现行号', sec.includes('第 3 行'));
  const empty = buildFidelitySection({ constants: [], tolerances: [] });
  ok('没有内容时返回空串（不产出空标题）', empty === '');
}

// ---- R2 / R3: 体检 ----
{
  const good = checkFidelity({
    constants: [{ kind: KIND.EXPORTED, name: 'A', value: '1' }],
    tolerances: [],
    testFiles: ['a.test.mjs', 'b.test.mjs'],
    cases: 58,
    contextFiles: [{ text: 'x'.repeat(400) }, { text: 'y'.repeat(400) }],
  });
  ok('完整题面判 ok', good.verdict === 'ok', JSON.stringify(good.reasons));
  ok('counts 正确', good.counts.cases === 58 && good.counts.contextFiles === 2);
}
{
  const noCtx = checkFidelity({ testFiles: ['a.test.mjs'], cases: 10, contextFiles: [] });
  ok('R3 缺判据原文判 bad', noCtx.verdict === 'bad');
  ok('R3 原因点名 context', noCtx.reasons.some((r) => r.why.includes('context')));
}
{
  const shell = checkFidelity({ testFiles: ['a.test.mjs'], cases: 10, contextFiles: [{ text: 'ok(1)' }] });
  ok('R3 空壳判官给 warn 而不是 ok', shell.verdict === 'warn');
  ok('R3 warn 提到空壳', shell.reasons.some((r) => r.why.includes('空壳')));
}
{
  const zero = checkFidelity({ testFiles: ['a.test.mjs'], cases: 0, contextFiles: [{ text: 'x'.repeat(400) }] });
  ok('R2 例数为 0 判 bad', zero.verdict === 'bad');
  ok('R2 原因点名判官', zero.reasons.some((r) => r.why.includes('判官')));
}
{
  const blind = checkFidelity({
    constants: [],
    tolerances: [
      { kind: KIND.INTERNAL, value: '1' }, { kind: KIND.OFFSET, value: '-1' }, { kind: KIND.EPSILON, value: '0.1' },
    ],
    testFiles: ['a.test.mjs'],
    cases: 5,
    contextFiles: [{ text: 'x'.repeat(400) }],
  });
  ok('多处隐式约定且无锚点 → warn', blind.verdict === 'warn');
  ok('warn 提到「只能靠猜」', blind.reasons.some((r) => r.why.includes('靠猜')));
}
{
  const unknown = checkFidelity({});
  ok('全空判 unknown 而不是 ok', unknown.verdict === 'unknown');
}

// ---- 输出格式 ----
{
  const v = checkFidelity({ testFiles: ['a.test.mjs'], cases: 3, contextFiles: [{ text: 'x'.repeat(400) }] });
  const s = formatFidelity(v);
  ok('formatFidelity 有中文标题', s.startsWith('题面体检：'));
  ok('formatFidelity 带计数', s.includes('例数 3'));
  // 全空是 unknown（判不了），不该出现 ✗；要拿 bad 得真给出「有单元、有测试、但零例数」
  ok('全空格式化不含 ✗', !formatFidelity(checkFidelity({})).includes('✗'));
  const bad = formatFidelity(checkFidelity({ testFiles: ['a.test.mjs'], cases: 0, contextFiles: [] }));
  ok('bad 用 ✗ 标出', bad.includes('✗'));
}

console.log(pass + ' 通过 / ' + fail + ' 失败');
if (fail > 0) process.exit(1);
