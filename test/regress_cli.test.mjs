// test/regress_cli.test.mjs —— `atwo regress` 的三态：verified / no-gradient / cheat
//
// 为什么必须真起 git：judge 的全部价值在「两棵树 + 反变异」，这三件事都在 git 里，
// 用桩替掉就等于只测了 switch。所以这里造一个临时仓库：
//   初始提交把加法写错成减法，修复提交改回来，两边都没有测试文件（正是 scan 的候选形状）。
//
// 另一条同样重要：judgeCandidate 的三值逻辑单独测（runAt / mutate 用桩），
// 因为「变异回去还绿」这种作弊形状在真 git 里很难自然造出来，但它是这个模块的核心判据。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ATWO = path.join(HERE, '..', 'atwo.mjs');

let pass = 0;
let fail = 0;
const ok = (c, m) => { if (c) pass += 1; else { fail += 1; console.log('  ✗ ' + m); } };

// ── 1) 三值逻辑（桩）
const { judgeCandidate } = await import('../lib/regress.mjs');

{
  // 坏树红、好树绿、变异后还绿 → 这条测试没盯住那个 bug（作弊或太弱）
  let n = 0;
  const r = judgeCandidate({
    runAt: () => { n += 1; return { ok: n !== 1, out: '' }; },
    badDir: 'bad',
    goodDir: 'good',
    mutate: () => ({ ok: true }),
    restore: () => {},
  });
  ok(r.verdict === 'cheat', '变异后仍绿必须判 cheat，实得 ' + r.verdict);
  ok(r.ok === false, 'cheat 不算通过');
}

{
  // 坏树上也绿 → 没有梯度（这条题根本量不到那个 bug）
  const r = judgeCandidate({ runAt: () => ({ ok: true, out: '' }), badDir: 'bad', goodDir: 'good', mutate: () => ({ ok: true }) });
  ok(r.verdict === 'no-gradient', '坏树也绿必须判 no-gradient，实得 ' + r.verdict);
}

{
  // 变异没做成 → 不能当成验证过
  let n = 0;
  const r = judgeCandidate({ runAt: () => { n += 1; return { ok: n === 2, out: '' }; }, badDir: 'bad', goodDir: 'good', mutate: () => ({ ok: false, why: '冲突' }) });
  ok(r.verdict === 'mutate-failed', '变异失败必须单独成态，实得 ' + r.verdict);
  ok(/冲突/.test(r.why), '理由要带上失败原因，实得：' + r.why);
}

// ── 2) 真 git 端到端
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-regress-cli-'));
const git = (...a) => spawnSync('git', ['-C', tmp, ...a], { encoding: 'utf8' });
const w = (rel, text) => { const f = path.join(tmp, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text, 'utf8'); };
const atwo = (...a) => spawnSync(process.execPath, [ATWO, ...a], { cwd: tmp, encoding: 'utf8', windowsHide: true, timeout: 240000 });

git('init', '-q');
git('config', 'user.email', 't@t.t');
git('config', 'user.name', 't');
w('lib/calc.mjs', 'export const add = (a, b) => a - b;' + String.fromCharCode(10));
git('add', '.');
git('commit', '-q', '-m', 'init：加法写错成减法');
w('lib/calc.mjs', 'export const add = (a, b) => a + b;' + String.fromCharCode(10));
git('add', '.');
git('commit', '-q', '-m', 'fix(calc)：加法写错了');
const SHA = String(spawnSync('git', ['-C', tmp, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout).trim();

// 传感器：按 diff 手写的一条断言（这个仓库里本来没有测试 —— 正是真实现场）
// 传感器放在树外面：两棵 worktree 里只有被 git 跟踪的文件，放树里会「哪棵树都找不到它」。
// 它自己从 process.cwd() 开始 import，所以同一份文件能在两棵树上跑出不同的结果。
const box = fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-regress-sensor-'));
const sensor = path.join(box, 'sensor.mjs');
fs.writeFileSync(sensor, [
  "const m = await import(new URL('./lib/calc.mjs', 'file://' + process.cwd().replace(/\\\\/g, '/') + '/'));",
  "if (m.add(2, 3) !== 5) { console.log('✗ 2+3 不等于 5'); process.exit(1); }",
  "console.log('✓ 加法对');",
].join(String.fromCharCode(10)), 'utf8');

// 2.1 真判：坏红 → 好绿 → 反变异再红
{
  const r = atwo('regress', 'judge', SHA, '--cmd', 'node ' + sensor, '--timeout', '60000', '--json');
  ok(r.status === 0, 'verified 时进程应 exit 0，实得 ' + r.status + '；stderr=' + String(r.stderr || '').slice(0, 200));
  let j = null;
  try { j = JSON.parse(r.stdout); } catch { /* 下面会报 */ }
  ok(!!j, '--json 必须是可解析的 JSON，实得：' + String(r.stdout || '').slice(0, 200));
  const g = (j && j.data && j.data.regress) || {};
  ok(g.verdict === 'verified', '应判 verified，实得 ' + g.verdict + '（' + g.why + '）');
  ok((g.facts || []).length === 4, 'facts 要有四步（bad/good/mutate/mutant），实得 ' + (g.facts || []).length);
  ok(!fs.existsSync(path.join(tmp, '.atw', 'regress')) || fs.readdirSync(path.join(tmp, '.atw', 'regress')).filter((x) => fs.statSync(path.join(tmp, '.atw', 'regress', x)).isDirectory()).length === 0,
    '两棵临时树跑完必须拆掉（主工作树从头到尾不该留 worktree）');
}

// 2.2 同一条命令换成永远绿的传感器 → no-gradient，且退出码是 4 不是 1
{
  fs.writeFileSync(path.join(box, 'always.mjs'), 'process.exit(0);' + String.fromCharCode(10), 'utf8');
  const r = atwo('regress', 'judge', SHA, '--cmd', 'node ' + path.join(box, 'always.mjs'), '--timeout', '60000');
  ok(r.status === 4, 'no-gradient 必须 exit 4（跑成了但结论红），实得 ' + r.status);
  ok(/no-gradient/.test(r.stdout), '输出要点名 no-gradient，实得：' + String(r.stdout || '').slice(0, 160));
}

// 2.3 scan 要能从这个仓库里认出「改了源码没改测试」的那条
{
  const r = atwo('regress', 'scan', '--limit', '10', '--json');
  ok(r.status === 0, 'scan 应 exit 0，实得 ' + r.status);
  let j = null;
  try { j = JSON.parse(r.stdout); } catch { /* 下面会报 */ }
  const c = (j && j.data && j.data.regress && j.data.regress.candidates) || [];
  ok(c.some((x) => String(x.sha).startsWith(SHA.slice(0, 8))), 'scan 应该把修复提交列成候选（它没带测试），实得 ' + JSON.stringify(c.map((x) => String(x.sha).slice(0, 8))));
}

// 2.4 用错：缺 --cmd 时给用法，不许当成通过
{
  const r = atwo('regress', 'judge', SHA);
  ok(r.status === 2, '缺参数必须 exit 2（用法错），实得 ' + r.status);
}

// 2.5 两个不联网的解析器：--samples 的语义、判官上下文文件的筛选
{
  const { pickSampleFiles, pickContextFiles } = await import('../lib/regress-cli.mjs');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rg-samples-'));
  for (const n of ['filled-aaaa.mjs', 'filled-bbbb.mjs', 'filled-cccc.mjs']) fs.writeFileSync(path.join(d, n), 'x', 'utf8');
  ok(pickSampleFiles(d, '2', 6).length === 2, '--samples 2 要取两条样本（以前被当 sha 片段，一条都取不到）');
  ok(pickSampleFiles(d, '', 2).length === 2, '--limit 2 也要生效');
  ok(pickSampleFiles(d, 'bbbb', 6).length === 1, '--samples 给 sha 片段时仍然只挑那条');
  ok(pickSampleFiles(path.join(d, 'nope'), '1', 6).length === 0, '目录不存在时返回空而不是抛错');
  fs.rmSync(d, { recursive: true, force: true });
  const names = ['index.js', 'test.js', 'readme.md', 'docs/x.mjs', 'src/a.mjs', 'lib/b.test.mjs', 'lib/c.mjs'];
  const picked = pickContextFiles(names.join(String.fromCharCode(10)));
  ok(picked.includes('index.js'), '外部仓库的 index.js 必须被选中（原来写死 lib/ 前缀，一个都选不到）');
  ok(picked.includes('src/a.mjs'), 'src/ 下的源码也要选');
  ok(!picked.includes('test.js') && !picked.includes('lib/b.test.mjs'), '测试文件不许当判据来源');
  ok(!picked.includes('docs/x.mjs'), '文档目录下的文件不许当判据来源');
  ok(pickContextFiles('').length === 0, '空输入返回空数组');
}

fs.rmSync(tmp, { recursive: true, force: true });
fs.rmSync(box, { recursive: true, force: true });

console.log('regress_cli: ' + pass + ' passed / ' + fail + ' failed');
process.exit(fail ? 1 : 0);