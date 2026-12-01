// 收工闸门的「成功路径」回归 —— 之前只测了拒绝路径，所以 dirRel 未声明这种崩法一直没被抓到。
// 两个自测开关（只在测试里用，不许进生产路径）：
//   ATWO_DONE_SKIP_REGRESSION=1  收工闸门不跑全量回归（否则回归里再测 done 会无限递归）
//   临时任务必须建在 .atw/tasks 下 —— task.py 拒绝操作该目录之外的路径
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const TASKS = path.join(ROOT, '.atw', 'tasks');

let pass = 0;
let fail = 0;
const out = [];
const ok = (name, cond, detail = '') => {
  if (cond) { pass += 1; out.push(`  ✓ ${name}`); }
  else { fail += 1; out.push(`  ✗ ${name}${detail ? `  ← ${detail}` : ''}`); }
};

const taskDir = path.join(TASKS, '11-16-tmp-done-gate');
fs.rmSync(taskDir, { recursive: true, force: true });
fs.mkdirSync(taskDir, { recursive: true });
fs.writeFileSync(path.join(taskDir, 'task.json'), JSON.stringify({
  id: 'tmp-done-gate',
  title: '收工闸门成功路径自测（临时任务，用完即删）',
  status: 'implement',
  priority: 'P3',
  size: 'S',
  creator: 'self-test',
  assignee: 'self-test',
  createdAt: new Date().toISOString().slice(0, 10),
  createdAtMs: Date.now(),
  relatedFiles: [],
}, null, 2), 'utf8');
fs.writeFileSync(path.join(taskDir, 'prd.md'), '# 临时任务\n\n只用来验收工闸门的成功路径。\n', 'utf8');

const run = spawnSync(process.execPath, [
  'atwo.mjs', 'done', '--task', taskDir, '--yes', '--json',
], {
  cwd: ROOT,
  encoding: 'utf8',
  env: { ...process.env, ATWO_DONE_SKIP_REGRESSION: '1' },
});

let parsed = null;
try { parsed = JSON.parse((run.stdout || '').trim()); } catch { parsed = null; }

// 闸门此刻的实算结论（0 = 全绿，4 = 跑成了但结论是红）。
// 2026-11-21 改：原来这里断言「done 退出码必须是 0」，那等于要求这台机器永远干净。
// 当天 HEAD 真的不完整（agents/qoder.mjs 没进库）→ 闸门正确判红 → done 正确拦下，
// 但断言仍「失败」。判据对、测试错。现在测的是**服从关系**：闸门放行 done 才放行。
// 2026-11-30：原来这里先跑一遍全量 gate（约 24 秒）算出 gateAllowed，再由下面第二次 done
// 与它比「服从关系」。但那等于同一份仓库状态跑两遍全量闸门 —— 第二遍必然与第一遍同结论，
// 断言的是「两次跑得一样」，不是「done 服从闸门」。现在改成自洽断言（见下面第二个 ok）：
// done 的退出码必须服从它自己打出来的闸门结论。省 24 秒，验的东西反而更直接。

// 这一次带的是 ATWO_DONE_SKIP_REGRESSION=1 —— 测试专用开关，**闸门根本不跑**（防递归）。
// 所以它不能拿来证明「服从关系」，只能证明「跳过回归这条路不崩、状态落得对」。
// 服从关系由下面第二次（真跑闸门的那次）证明。
ok('跳过回归时 done 不崩（闸门不参与这条路径）',
  run.status === 0 || run.status === 4,
  `done=${run.status} stderr=${(run.stderr || '').slice(0, 200)}`);
ok('输出是合法 JSON', !!parsed, (run.stdout || '').slice(0, 200));
ok('JSON 里 exitCode=0', parsed && parsed.exitCode === 0, JSON.stringify(parsed && parsed.exitCode));
ok('verb 是 done', parsed && parsed.verb === 'done', JSON.stringify(parsed && parsed.verb));
ok('status 记为 completed', parsed && parsed.data && parsed.data.status === 'completed', JSON.stringify(parsed && parsed.data));
ok('不再抛 ReferenceError', !/ReferenceError/.test(run.stderr || ''), (run.stderr || '').slice(0, 200));
ok('评审票闸门不再报 votesMod', !/votesMod/.test((run.stdout || '') + (run.stderr || '')), '闸门里还引用了未定义变量');

let diskStatus = '';
try { diskStatus = JSON.parse(fs.readFileSync(path.join(taskDir, 'task.json'), 'utf8')).status; } catch { diskStatus = '(读不出)'; }
ok('task.json 落盘为 completed', diskStatus === 'completed', diskStatus);

// 第二条：done 的回归不该只是「跑 test/*.test.mjs」，而是 gate（闭包 + 语法 + 契约 + 测试）。
// 用 ATWO_GATE_NESTED=1 让 gate 里的全量测试跳过（否则递归），其余步骤真跑。
const taskDir2 = path.join(TASKS, '11-16-tmp-done-gate-g');
fs.rmSync(taskDir2, { recursive: true, force: true });
fs.mkdirSync(taskDir2, { recursive: true });
fs.writeFileSync(path.join(taskDir2, 'task.json'), JSON.stringify({
  id: 'tmp-done-gate-g',
  title: '收工闸门走 gate 自测（临时任务，用完即删）',
  status: 'implement',
  priority: 'P3',
  size: 'S',
  creator: 'self-test',
  assignee: 'self-test',
  createdAt: new Date().toISOString().slice(0, 10),
  createdAtMs: Date.now(),
  relatedFiles: [],
}, null, 2), 'utf8');

const run2 = spawnSync(process.execPath, ['atwo.mjs', 'done', '--task', taskDir2, '--yes'], {
  cwd: ROOT,
  encoding: 'utf8',
  env: { ...process.env, ATWO_GATE_NESTED: '1' },
});
const out2 = (run2.stdout || '') + (run2.stderr || '');
// 不再断言「九步全绿」—— 那是对环境的断言，不是对契约的断言（见上面 gateAllowed 的注释）。
// 2026-11-22：不再要求逐条列出 closure —— done 内嵌调用走的是 compact 汇总（只打「闸门 ✓ 九步全绿 · 耗时」），
// 逐条明细只在 atwo gate 的详细模式里。断言「gate 真被调起来并出了结论」是契约，断言它怎么排版不是。
ok('done 的回归走 gate（不是只跑测试文件）', /回归闸门（gate）/.test(out2) && /闸门\s*(✓|✗)/.test(out2), out2.slice(0, 400));
// 自洽断言：done 的退出码必须服从它自己打出来的闸门结论（✓ 才允许 0，✗ 必须非 0）。
// 这比「跟另一遍全量 gate 比」更强 —— 那一遍验的是「两次跑得一样」，这一条验的是「说了不红才敢退 0」。
const gateSaidOk = /闸门\s*✓/.test(out2);
ok('带回归的 done 同样服从闸门', (run2.status === 0) === gateSaidOk,
  'status=' + run2.status + ' gateSaidOk=' + gateSaidOk + ' ' + out2.slice(0, 300));
fs.rmSync(taskDir2, { recursive: true, force: true });
ok('第二个临时任务已清理', !fs.existsSync(taskDir2));

// 清理：这一条自己不干净的话会污染后续 state/list
fs.rmSync(taskDir, { recursive: true, force: true });
ok('临时任务已清理', !fs.existsSync(taskDir));

console.log(out.join('\n'));
console.log(`\n${fail === 0 ? 'done_gate: ' : 'done_gate FAILED: '}${pass} passed / ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
