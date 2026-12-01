// test/impact.test.mjs —— 跨文件影响：改了什么 → 谁会被弄坏
//
// 为什么值得测：这是「不用模型也能判」的那一类结论里最硬的一条。
// 如果调用方 import 的名字在改动后不存在了，这不需要父审的心证 —— 它跑起来就会炸。
// 所以断言必须是：真能红、红在正确的位置（文件:行）、且不误报（没改的、新文件、没人引用的都不许红）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { exportsOf, paramCounts, importsOf, impactOf, formatImpact } from '../lib/impact.mjs';

let pass = 0;
let fail = 0;
const ok = (c, m) => { if (c) { pass += 1; } else { fail += 1; console.log('  ✗ ' + m); } };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-impact-'));
const git = (...a) => spawnSync('git', a, { cwd: tmp, encoding: 'utf8' });
const w = (rel, text) => { const p = path.join(tmp, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text, 'utf8'); };

git('init', '-q');
git('config', 'user.email', 't@t.t');
git('config', 'user.name', 't');
w('lib/fmt.mjs', 'export function fmt(a) { return String(a); }\nexport const helper = 1;\nexport function unusedFn(a, b) { return a + b; }\n');
w('lib/solo.mjs', 'export function onlyHere(a) { return a; }\n');
w('use.mjs', "import { fmt, helper } from './lib/fmt.mjs';\nimport { onlyHere } from './lib/solo.mjs';\nconsole.log(fmt(1), helper, onlyHere(2));\n");
git('add', '.');
git('commit', '-q', '-m', 'init');

// —— 基线：什么都没改，必须干净
{
  const imp = impactOf(tmp);
  ok(imp.ok, '没改动时必须干净：' + (imp.err || ''));
  ok(imp.breaking.length === 0, '没改动时 breaking 必须 0');
}

// —— 改名 fmt → format（调用方还在 import fmt）
w('lib/fmt.mjs', 'export function format(a) { return String(a); }\nexport const helper = 1;\nexport function unusedFn(a, b) { return a + b; }\n');
{
  const imp = impactOf(tmp);
  ok(!imp.ok, '删掉被引用的导出必须判红');
  ok(imp.breaking.length === 1, '应恰好 1 处 breaking，实得 ' + imp.breaking.length);
  const b = imp.breaking[0] || {};
  ok(b.removed === 'fmt', '断的名字应是 fmt，实得 ' + b.removed);
  ok(b.importer === 'use.mjs', '应点名调用方 use.mjs，实得 ' + b.importer);
  ok(b.line === 1, '要带行号（第 1 行 import），实得 ' + b.line);
  const txt = formatImpact(imp);
  ok(/BREAKING/.test(txt) && /use\.mjs:1/.test(txt), '人类可读输出必须带「文件:行」');
  ok(/新增导出 format/.test(txt), '改名后的新名字要作为新增导出被列出');
}

// —— 参数个数变化 → WARN，不是 BREAKING
w('lib/fmt.mjs', 'export function fmt(a, b) { return String(a) + b; }\nexport const helper = 1;\nexport function unusedFn(a, b) { return a + b; }\n');
{
  const imp = impactOf(tmp);
  ok(imp.ok, '只改参数个数不应判红（还可能能跑）：' + imp.breaking.length);
  ok(imp.warn.length === 1, '应报 1 处签名变动，实得 ' + imp.warn.length);
  const w0 = imp.warn[0] || {};
  ok(w0.name === 'fmt' && w0.from === 1 && w0.to === 2, '参数个数应 1 → 2，实得 ' + w0.from + ' → ' + w0.to);
}

// —— 没人引用的导出 / 未跟踪新文件，都不许红
w('lib/solo.mjs', 'export const brandNew = 1;\n');           // onlyHere 被 use.mjs 用着 → 这才是红的来源
w('lib/fresh.mjs', 'export const x = 1;\n');                  // 未跟踪
{
  const imp = impactOf(tmp);
  const names = imp.breaking.map((x) => x.removed);
  ok(names.includes('onlyHere'), '被 import 的 onlyHere 被删必须报');
  ok(!imp.breaking.some((x) => x.file === 'lib/fresh.mjs'), '未跟踪的新文件不参与 breaking');
}

// —— 解析器本身的边界
{
  const ex = exportsOf("export { a as b, c } from './x';\nexport default function () {}\nexport class K {}\n");
  ok(ex.has('b') && ex.has('c'), 'export { a as b } 要记别名 b');
  ok(ex.has('default'), 'export default function () {} 要记 default');
  ok(ex.has('K'), 'export class 要记');
  const im = importsOf("import d, { a as b } from './q.mjs';\nconst { z } = require('./r.cjs');\n");
  ok(im.some((r) => r.kind === 'named' && r.names.some((n) => n.imported === 'a' && n.local === 'b')), '具名 import 的别名要记');
  ok(im.some((r) => r.kind === 'default' && r.names[0].local === 'd'), '默认 import 要记');
  ok(im.some((r) => r.names.some((n) => n.imported === 'z')), 'require 解构要记');
  ok(paramCounts('export const f = (a, b) => a;\nexport function g(x) {}\n').get('f') === 2, '箭头函数的参数个数要数');
}

console.log((fail === 0 ? '✓' : '✗') + ' impact ' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail === 0 ? 0 : 1);
