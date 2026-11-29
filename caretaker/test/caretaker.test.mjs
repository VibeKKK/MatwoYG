// caretaker 扫描器判据：每条都成对写「该报的必须报」与「不该报的一条都不许报」。
// 三个家族各自的反面样本都是真踩过的坑（.atw 噪声、工具链依赖被冤枉、seams 为空静默）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  scanDocs, scanMutant, scanDeps, planForRepo, loadRepos, formatPlan, SKIP_DIR, isTooling,
} from '../caretaker.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let pass = 0, fail = 0;
const marks = [];
function ok(name, cond, extra) {
  if (cond) { pass += 1; marks.push('✓ ' + name); }
  else { fail += 1; marks.push('✗ ' + name + (extra ? '　' + extra : '')); }
}

// ---------- 夹具 ----------
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'caretaker-test-'));

function mkRepo(id, files) {
  const dir = path.join(TMP, id);
  fs.mkdirSync(dir, { recursive: true });
  for (const [rel, body] of Object.entries(files)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, body);
  }
  return { id, label: id, path: dir, pin: 'test', families: ['docs', 'mutant', 'deps'], tests: 'test' };
}

// 一个「文档里示例 import 悬空」的仓库：三条围栏 —— 一条坏、一条好、一条非 js 语种（必须忽略）
const repoDocs = mkRepo('docs', {
  'lib/exists.mjs': 'export const a = 1;\n',
  'README.md': [
    '# 说明',
    '',
    '好的示例：',
    '',
    '```js',
    "import { a } from './lib/exists.mjs';",
    '```',
    '',
    '坏的示例：',
    '',
    '```js',
    "require('./lib/ghost.mjs');",
    '```',
    '',
    '非 JS 语种的围栏不判：',
    '',
    '```bash',
    'node ./lib/ghost2.mjs',
    '```',
    '',
    '裸包名不判：',
    '',
    '```js',
    "import fs from 'node:fs';",
    "import x from 'lodash';",
    '```',
    '',
  ].join('\n'),
});

// 一个「有导出没测试」的仓库 + 一个 `.atw/` 噪声目录
const repoMutant = mkRepo('mutant', {
  'lib/unit.mjs': 'export function covered() { return 1; }\nexport function lonely() { return 2; }\n',
  'test/unit.test.mjs': "import { covered } from '../lib/unit.mjs';\nconsole.log(covered());\n",
  '.atw/fanout/child-1.md': '# 历史产物\n\n```js\n' + "import { x } from '../lib/worktree.mjs';\n" + '```\n',
});

// 一个「声明了工具链依赖 + 一个真没人用的依赖」的仓库
const repoDeps = mkRepo('deps', {
  'package.json': JSON.stringify({
    name: 'deps-fixture',
    scripts: { build: 'tsc -p . && cross-env NODE_ENV=prod node ./lib/a.mjs' },
    dependencies: { 'left-pad': '1.0.0', used: '1.0.0' },
    devDependencies: { typescript: '5.0.0', husky: '9.0.0', '@types/node': '20.0.0' },
  }, null, 2),
  'lib/a.mjs': "import used from 'used';\nconsole.log(used);\n",
});
for (const name of ['left-pad', 'used', 'typescript', 'husky', '@types/node']) {
  const p = path.join(repoDeps.path, 'node_modules', name, 'package.json');
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify({ name, version: '1.0.0' }));
}

// ---------- docs ----------
{
  const f = scanDocs(repoDocs);
  const ghosts = f.map((x) => x.detail).join(' | ');
  ok('docs 报出悬空相对路径', f.length === 1 && ghosts.includes('ghost.mjs'), '实际：' + ghosts);
  ok('docs 不报存在的文件', !ghosts.includes('exists.mjs'), ghosts);
  ok('docs 不报非 JS 围栏', !ghosts.includes('ghost2.mjs'), ghosts);
  ok('docs 不报裸包名', !ghosts.includes('lodash') && !ghosts.includes('node:fs'), ghosts);
  ok('docs 证据带行号', Number(f[0].line) > 0 && Number(f[0].blockLine) > 0, JSON.stringify(f[0] || {}));
  ok('docs 的 weight 是 3', f[0] && f[0].weight === 3, JSON.stringify(f[0] && f[0].weight));
}

// ---------- mutant ----------
{
  const seams = [{ id: 'unit', unit: 'lib/unit.mjs', cases: 2, exports: ['covered', 'lonely'] }];
  const m = scanMutant(repoMutant, { seams });
  const detail = (m.findings[0] || {}).detail || '';
  ok('mutant 报出没被测的导出', m.findings.length === 1 && detail.includes('lonely'), detail);
  ok('mutant 不冤枉已被测的导出', !detail.includes('covered'), detail);

  // seams 为空必须明说，不许静默返回 0 条（这是 undici 上被静默过的那个坑）
  const empty = scanMutant(repoMutant, { seams: [] });
  ok('seams 为空时给出 note 而不是空手而归', empty.findings.length === 0 && !!empty.note, JSON.stringify(empty));

  // 注入 seams 后不该再 spawn 真扫描：夹具里没有 quarry 也要能跑完
  ok('注入 seams 时不触发真扫描', empty.note.includes('0 个单元'), empty.note);
}

// ---------- deps ----------
{
  const d = scanDeps(repoDeps);
  const all = d.findings.map((x) => x.detail).join(' | ');
  ok('deps 报出真没人用的依赖', all.includes('left-pad'), all);
  ok('deps 不冤枉用在 scripts 里的依赖', !all.includes('typescript') && !all.includes('husky'), all);
  ok('deps 不冤枉 @types/*', !all.includes('@types/node'), all);
  ok('deps 不报被源码引用的依赖', !all.includes('used'), all);
  ok('isTooling 认工具链、不认业务包', isTooling('husky') && isTooling('@types/node') && !isTooling('left-pad'));
}

// ---------- plan / 跳过规则 ----------
{
  const docsFindings = scanDocs(repoMutant);
  ok('.atw 目录被跳过（历史产物不算文档）', docsFindings.length === 0, JSON.stringify(docsFindings));
  ok('SKIP_DIR 里有 .atw', SKIP_DIR.has('.atw'));

  const workDir = path.join(TMP, 'work');
  const { plan, file } = planForRepo(repoMutant, { seams: [], workDir });
  ok('plan 契约字段齐', plan.contract === 'mg-caretaker/1' && plan.repo === 'mutant' && plan.total === plan.findings.length);
  ok('plan 落盘到指定 workDir', fs.existsSync(file) && file.startsWith(workDir));
  ok('plan 家族计数与实际一致',
    plan.byFamily.docs === undefined || plan.byFamily.docs === 0,
    JSON.stringify(plan.byFamily));
  ok('plan 不产生 family=undefined 的幽灵候选',
    plan.findings.every((x) => typeof x.family === 'string' && x.family.length > 0),
    JSON.stringify(plan.findings));

  const text = formatPlan(plan, file);
  // 落盘行打的是相对 ROOT 的路径（人看的是仓库内位置），所以断「有这行 + 文件名 + 候选数」，
  // 不断绝对路径 —— 那是给自己挖坑。
  ok('报告含候选数与落盘路径',
    text.includes('候选 ' + plan.total + ' 条') && text.includes('计划落盘：') && text.includes('plan.json'),
    text);
  ok('报告不出现 undefined', !text.includes('undefined'), text);
}

// ---------- 仓表 ----------
{
  const repos = loadRepos();
  ok('仓表能被解析且至少两条', Array.isArray(repos) && repos.length >= 2, JSON.stringify(repos));
  ok('仓表每条都有 path/pin/families', (repos || []).every((r) => r.path && r.pin && Array.isArray(r.families)));
  ok('undici 的 pin 是版本号而非分支名', (repos.find((r) => r.id === 'undici') || {}).pin === '8.13.1');
}

fs.rmSync(TMP, { recursive: true, force: true });

console.log(marks.join('\n'));
console.log('');
console.log(pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
