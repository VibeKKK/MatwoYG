// caretaker fix 的单测：只做机械能解的那一类，其余必须如实跳过。
// 判据：解析出唯一目标才改；多候选 / 找不到 / 历史记录 一律不改。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { buildFixes, applyFix, scanDocs, resolveDangling, isHistoricalFile, NO_FIX_PREFIX } from '../caretaker.mjs';

let pass = 0;
let fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? '　' + String(extra).slice(0, 400) : '')); }
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'caretaker-fix-'));
const put = (rel, text) => {
  const abs = path.join(TMP, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text, 'utf8');
  return abs;
};

// —— 夹具 ——
// 1) 可解：README 在 pkg/ 里却按仓库根写 ./pkg/index.mjs
put('pkg/index.mjs', 'export const v = 1;\n');
put('pkg/README.md', '# pkg\n\n```js\nimport { v } from \'./pkg/index.mjs\';\n```\n');
// 2) 有歧义：./in/inner.mjs 同时存在 docs2/inner.mjs 与 docs2/in/inner.mjs
put('docs2/inner.mjs', 'export const a = 1;\n');
put('docs2/in/inner.mjs', 'export const b = 2;\n');
put('docs2/README.md', '# docs2\n\n```js\nimport { a } from \'./in/inner.mjs\';\n```\n');
// 3) 目标真的不存在
put('gone/README.md', '# gone\n\n```js\nrequire(\'./ghost.mjs\');\n```\n');
// 4) 历史记录：信箱里的信不该被改
put('collab/mailbox/20260101-000000-from-x-旧信.md', '# 旧信\n\n```js\nimport x from \'./nope.mjs\';\n```\n');

const repo = { id: 'fixture', path: TMP, families: ['docs'] };

console.log('[fix] 解析与跳过');
const plan = { findings: scanDocs(repo) };
const fixes = buildFixes(repo, plan);
const byFile = (f) => fixes.find((x) => x.file === f);

const okFix = byFile('pkg/README.md');
ok('可解的条目被标为可改', !!okFix && !!okFix.to, JSON.stringify(okFix));
ok('可解的改写目标正确（./pkg/index.mjs → ./index.mjs）', !!okFix && okFix.to === './index.mjs', okFix && okFix.to);
ok('可解的条目带 resolved 相对仓库路径', !!okFix && okFix.resolved === 'pkg/index.mjs', okFix && okFix.resolved);

// 歧义必须手工构造：真扫描只会报「直接解析不到」的条目，而解析器对「找同名文件」
// 是贪心的唯一解策略（只搜文档同级），稳定造不出两个候选 —— 所以这里注入一个
// 双候选的 resolver，专门验证「多候选必须交给人」这条判据。
const ambPlan = {
  findings: [{
    family: 'docs', kind: 'dangling-import', weight: 3,
    file: 'docs2/README.md', line: 4, blockLine: 3,
    spec: './x/inner.mjs', detail: '示例 import/require 了不存在的文件：./x/inner.mjs',
  }],
};
const amb = buildFixes(repo, ambPlan, { resolve: () => [path.join(TMP, 'docs2/inner.mjs'), path.join(TMP, 'docs2/in/inner.mjs')] })
  .find((x) => x.file === 'docs2/README.md');
ok('有歧义的条目被跳过（to 为空）', !!amb && !amb.to, JSON.stringify(amb));
ok('有歧义的跳过理由说明候选数', !!amb && /2 个候选/.test(String(amb.skipped)), amb && amb.skipped);

const gone = byFile('gone/README.md');
ok('目标不存在的条目被跳过', !!gone && !gone.to && /找不到目标文件/.test(String(gone.skipped)), gone && gone.skipped);

const hist = byFile('collab/mailbox/20260101-000000-from-x-旧信.md');
ok('历史记录被跳过', !!hist && !hist.to && /历史记录/.test(String(hist.skipped)), hist && hist.skipped);
ok('isHistoricalFile 认信箱', isHistoricalFile('collab/mailbox/x.md') === true);
ok('isHistoricalFile 不认普通文档', isHistoricalFile('pkg/README.md') === false);
ok('NO_FIX_PREFIX 含 memory 与 reports', NO_FIX_PREFIX.includes('memory/') && NO_FIX_PREFIX.includes('docs/reports/'));

console.log('[fix] resolveDangling 只回唯一解');
const abs = path.join(TMP, 'pkg/README.md');
ok('唯一解时返回一个候选', resolveDangling(abs, './pkg/index.mjs').length === 1);
ok('多解时返回两个候选', resolveDangling(path.join(TMP, 'docs2/README.md'), './in/inner.mjs').length === 2);
ok('无解时返回空', resolveDangling(abs, './nothing-here.mjs').length === 0);

console.log('[fix] apply 真改 + 复查 + 备份');
const before = fs.readFileSync(abs, 'utf8');
const r = applyFix(repo, okFix);
ok('apply 返回 ok', !!r && r.ok === true, JSON.stringify(r));
const after = fs.readFileSync(abs, 'utf8');
ok('文件里已换成正确路径', after.includes("'./index.mjs'") && !after.includes("'./pkg/index.mjs'"));
ok('只动了那一行（行数不变）', before.split('\n').length === after.split('\n').length);
// backup 是「相对 ROOT」的路径（caretaker 自己的根，不是这个夹具），所以只按文件名找。
const baks = fs.readdirSync(path.join(TMP, 'pkg')).filter((f) => f.includes('.bak-caretaker-'));
ok('生成了备份文件', baks.length === 1, baks.join(',') + ' / ' + String(r.backup));
ok('备份内容等于改动前的原文', baks.length === 1 && fs.readFileSync(path.join(TMP, 'pkg', baks[0]), 'utf8') === before);
const left = scanDocs(repo).filter((x) => x.file === 'pkg/README.md');
ok('复查：这个文件的悬空示例归零', left.length === 0, JSON.stringify(left));
ok('apply 报告 without 残留', r.stillThere === 0, String(r.stillThere));

console.log('[fix] apply 对不存在目标时不改文件');
const goneBefore = fs.readFileSync(path.join(TMP, 'gone/README.md'), 'utf8');
const r2 = applyFix(repo, gone);
ok('跳过条目不会被 apply 当成可改', r2.ok === false, JSON.stringify(r2));
ok('跳过条目的文件保持原样', fs.readFileSync(path.join(TMP, 'gone/README.md'), 'utf8') === goneBefore);

fs.rmSync(TMP, { recursive: true, force: true });
console.log('');
console.log(pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
