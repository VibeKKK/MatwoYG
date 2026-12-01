// test/repomap.test.mjs —— 仓库地图：它必须真的从仓库里扫出结构，不是把提示词换个说法
//
// 判据只有一条：删掉源码里的 export，地图必须跟着变。做不到这一点，
// 这张「地图」就只是一张手写说明书 —— 手写的东西会漂，扫出来的不会。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildRepoMap, readSymbols } from '../lib/repomap.mjs';

let pass = 0;
let fail = 0;
const ok = (c, m) => { if (c) { pass += 1; } else { fail += 1; console.log('  ✗ ' + m); } };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-map-'));
const w = (rel, text) => { const p = path.join(tmp, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text, 'utf8'); };

w('lib/core.mjs', ['// 核心：所有东西都靠它', 'export function alpha(a) { return a; }', 'export const beta = 1;', 'export class Gamma {}'].join('\n'));
w('lib/user.mjs', ['// 用核心的模块', "import { alpha } from './core.mjs';", 'export function useIt() { return alpha(1); }'].join('\n'));
w('lib/other.mjs', ["import { beta } from './core.mjs';", 'export const other = 2;'].join('\n'));
w('lib/only-unused.mjs', ['// 没人引用我', 'export const lonely = 3;'].join('\n'));

// 1) 符号抓取：三种导出写法都要抓到，抓不到的不能瞎编
{
  const { symbols, summary } = readSymbols(fs.readFileSync(path.join(tmp, 'lib/core.mjs'), 'utf8'));
  ok(symbols.includes('alpha'), 'readSymbols 应抓到 export function alpha');
  ok(symbols.includes('beta'), 'readSymbols 应抓到 export const beta');
  ok(symbols.includes('Gamma'), 'readSymbols 应抓到 export class Gamma');
  ok(/核心/.test(summary), '第一句注释应当进 summary');
}

// 2) 中心度：被 2 个文件引用的 core 必须排在没人引用的 only-unused 前面
{
  const map = buildRepoMap(tmp, { budgetChars: 4000 });
  ok(map.ok !== false, '地图应生成成功');
  ok(map.files >= 4, '应扫到 4 个文件，实得 ' + map.files);
  const iCore = map.text.indexOf('lib/core.mjs');
  const iCold = map.text.indexOf('lib/only-unused.mjs');
  ok(iCore >= 0 && iCold >= 0, '两个文件都应出现在地图里');
  ok(iCore < iCold, '被依赖 2 次的 core 必须排在没人用的模块前面');
  ok(/←2/.test(map.text.split('\n').find((l) => l.startsWith('lib/core.mjs')) || ''), 'core 应标注 ←2（被引用两次）');
}

// 3) 任务相关度：任务里写了文件名，它必须往前排
{
  const plain = buildRepoMap(tmp, { budgetChars: 4000 });
  const focused = buildRepoMap(tmp, { task: '改 lib/only-unused.mjs 里的 lonely', budgetChars: 4000 });
  const rank = (m, f) => m.text.split('\n').findIndex((l) => l.startsWith(f));
  ok(rank(focused, 'lib/only-unused.mjs') < rank(plain, 'lib/only-unused.mjs'), '任务提到的文件应当在 focused 地图里更靠前');
}

// 4) 预算真的生效（否则 620 个文件一次塞进提示词，比不塞更糟）
{
  const tiny = buildRepoMap(tmp, { budgetChars: 200 });
  ok(tiny.chars <= 400, '预算 200 时总字数仍应受控，实得 ' + tiny.chars);
  ok(tiny.shown <= tiny.files, '截断后 shown 不能超过总数');
}

// 5) 源文件变化必须反映到地图里（防止「手写死表冒充扫描」）
{
  w('lib/core.mjs', ['// 核心：所有东西都靠它', 'export function delta(a) { return a; }'].join('\n'));
  const map2 = buildRepoMap(tmp, { budgetChars: 4000 });
  ok(map2.text.includes('delta'), '改掉导出后地图必须跟着变（delta 应出现）');
  ok(!map2.text.includes('Gamma'), '删掉的导出不能还留在地图上（Gamma 不该出现）');
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log('repomap: ' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
