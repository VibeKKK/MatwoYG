// test/regress_mine.test.mjs —— 批量判（mine）+ 草稿（draft/fill）这条链的机械部分。
//
// 为什么这些必须真跑：这里每一个函数的价值都在「真 git 两棵树 + 真 node 子进程」里，
// 用桩替掉就只剩 switch 测试。所以合成一个临时仓库：
//   c1: lib/calc.mjs 的 add 写成减法（错的实现）+ test 断言 add(2,3)===5（此时红）
//   c2: 只改 lib/calc.mjs 改回加法（不动测试）→ 正是 scan 的候选形状
// 于是 mine 应该正好一条 verified，draft 的护栏应该一定把空壳判红。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const { symbolsFromDiff, draftFor, fillPrompt, extractCode, judgeDraft, textOnlySensor, DRAFT_GUARD } = await import('../lib/sensor-draft.mjs');
const { mineCandidates, writeBoard, formatBoard, pickSensors } = await import('../lib/regress-mine.mjs');

let pass = 0;
let fail = 0;
const ok = (c, m) => { if (c) pass += 1; else { fail += 1; console.log('  ✗ ' + m); } };

// ── 1) diff 里认导出符号
{
  const diff = [
    '+++ b/lib/calc.mjs',
    '+export function add(a, b) {',
    '+export async function later(x) {',
    "+export const TAB = { a: 1 };",
    '+export function add(a, b) {',
  ].join(String.fromCharCode(10));
  const s = symbolsFromDiff(diff, 5);
  ok(s.length === 3, '同名导出只算一次、三种写法都要认，实得 ' + JSON.stringify(s.map((x) => x.name)));
  ok(s[0].name === 'add' && s[0].arity === 2, 'add 应该有 2 个参数');
  ok(s[1].kind === 'function' && s[1].name === 'later', 'async function 也要认');
  ok(s[2].kind === 'const' && s[2].name === 'TAB', 'export const 也要认');
  ok(symbolsFromDiff(diff, 1).length === 1, 'maxSymbols 要生效');
}

// ── 2) 草稿：空壳必红护栏
{
  const d = draftFor(process.cwd(), 'a175f5b', { maxSymbols: 2 });
  ok(d.ok === true, 'draftFor 要能在真仓库跑通：' + (d.why || ''));
  ok(d.draft.includes('相对路径') === false, '草稿本身不用写规则说明');
  ok(d.draft.includes('草稿未填写'), '草稿必须带「未填写就红」这句护栏');
  ok(/import \* as mod_/.test(d.draft), '草稿要按文件给命名空间 import');
  ok(draftFor(process.cwd(), 'zzzz-not-a-sha').ok === false, '坏 sha 要明确失败，不能编一份草稿');
}

// ── 3) fillPrompt 的硬约束与代码提取
{
  const p = fillPrompt('// draft', 'diff 内容', 'abcdef123456');
  ok(p.includes('相对路径'), '提示词必须禁止绝对路径（踩过 ERR_UNSUPPORTED_ESM_URL_SCHEME）');
  ok(p.includes('UNJUDGEABLE'), '必须给出「判不出来」的出口，否则通道会硬编');
  ok(p.includes('diff 内容'), '提示词里要带 diff');
  const fenced = extractCode('废话\n```js\nimport assert from "node:assert";\nassert.equal(1,1);\n```\n更多废话');
  ok(fenced.ok === true && fenced.code.includes('assert'), '围栏代码块要能抠出来');
  ok(extractCode('我写不出来').ok === false, '没有 assert 的回话不算断言');
  const un = extractCode('```js\n// UNJUDGEABLE: 只是改了日志措辞\n```');
  ok(un.ok === false && /UNJUDGEABLE/.test(un.why || ''), 'UNJUDGEABLE 要被当成明确结论而不是失败原因');
}

// ── 4) 合成仓库：mine 全链路 + judgeDraft 三态
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'regress-mine-'));
const repo = path.join(tmp, 'repo');
const g = (args, cwd = repo) => spawnSync('git', args, { cwd, encoding: 'utf8' });
fs.mkdirSync(path.join(repo, 'lib'), { recursive: true });
fs.mkdirSync(path.join(repo, 'test'), { recursive: true });
g(['init', '-q']);
g(['config', 'user.email', 't@t']);
g(['config', 'user.name', 't']);
g(['config', 'commit.gpgsign', 'false']);

fs.writeFileSync(path.join(repo, 'lib', 'calc.mjs'), 'export function add(a, b) { return a - b; }\n' + 'export function mul(a, b) { return a * b; }\n', 'utf8');
fs.writeFileSync(path.join(repo, 'test', 'calc.test.mjs'), 'import assert from "node:assert";\nimport { add } from "../lib/calc.mjs";\nassert.equal(add(2, 3), 5);\nconsole.log("ok");\n', 'utf8');
g(['add', '-A']);
g(['commit', '-qm', 'c1: add 写成减法']);
const c1 = String(g(['rev-parse', 'HEAD']).stdout).trim();

fs.writeFileSync(path.join(repo, 'lib', 'calc.mjs'), 'export function add(a, b) { return a + b; }\n' + 'export function mul(a, b) { return a * b; }\n', 'utf8');
g(['add', '-A']);
g(['commit', '-qm', 'c2: 把加法改回来（没动测试）']);
const c2 = String(g(['rev-parse', 'HEAD']).stdout).trim();

{
  const sensors = pickSensors(repo, c2, ['lib/calc.mjs'], { max: 2 });
  ok(sensors.includes('test/calc.test.mjs'), '名字撞上的测试要被选成传感器，实得 ' + JSON.stringify(sensors));
  const none = pickSensors(repo, c2, ['lib/nosuch.mjs'], { max: 2 });
  ok(none.length === 0, '没碰过的文件不许乱配传感器');
}

{
  // 只靠 import 认亲（文件名不撞）：git grep 带版本号会输出 `sha:path`，
  // 不剥掉前缀就永远对不上测试路径，会假装「没人碰过这个模块」。
  fs.writeFileSync(path.join(repo, 'lib', 'util-x.mjs'), 'export function deepFreeze(o) { return o; }\n', 'utf8');
  fs.writeFileSync(path.join(repo, 'test', 'uses_util.test.mjs'), "import { deepFreeze } from '../lib/util-x.mjs';\nconsole.log(typeof deepFreeze);\n", 'utf8');
  g(['add', '-A']);
  g(['commit', '-qm', 'c3: 加一个名字撞不上、只靠 import 认亲的模块']);
  const c3 = String(g(['rev-parse', 'HEAD']).stdout).trim();
  const sensors = pickSensors(repo, c3, ['lib/util-x.mjs'], { max: 2 });
  ok(sensors.includes('test/uses_util.test.mjs'), '只靠 import 也要认得出传感器（git grep 的 sha: 前缀必须剥掉），实得 ' + JSON.stringify(sensors));
}

{
  const board = mineCandidates(repo, [{ sha: c2, date: '2026-01-01', subject: 'c2', files: ['lib/calc.mjs'] }], { timeoutMs: 60000, maxSensors: 2 });
  ok(board.summary.candidates === 1, '应该判一条');
  ok(board.summary.verified === 1, '这条必须立起来，实得 ' + JSON.stringify(board.summary));
  ok(board.rows[0].sensor === 'test/calc.test.mjs', '要记下用的是哪把尺子');
  const file = writeBoard(repo, board);
  ok(fs.existsSync(file), '看板必须落盘');
  const back = JSON.parse(fs.readFileSync(file, 'utf8'));
  ok(back.contract === 'atwo-regress-board/1' && back.rows.length === 1, '看板要能被读回来');
  ok(formatBoard(board).includes('立起判官 1 条'), '人话摘要要报出立了几条');
  ok(!fs.existsSync(path.join(repo, '.atw', 'regress', 'board.json')) === false, '看板路径在 .atw/regress 下');
}

{
  // 好断言 → verified；恒真断言 → no-gradient；报错断言 → good-also-red
  const good = 'import assert from "node:assert";\nimport { add } from "./lib/calc.mjs";\nassert.equal(add(2, 3), 5);\n';
  const r1 = judgeDraft(repo, c2, good, { timeoutMs: 60000 });
  ok(r1.verdict === 'verified', 'dot-slash 相对路径的好断言要 verified，实得 ' + r1.verdict + ' · ' + r1.why);
  const weak = 'import assert from "node:assert";\nassert.equal(typeof 1, "number");\n';
  const r2 = judgeDraft(repo, c2, weak, { timeoutMs: 60000 });
  ok(r2.verdict === 'no-gradient', '恒真断言要判 no-gradient，实得 ' + r2.verdict);
  const broken = 'import assert from "node:assert";\nimport { add } from "./lib/calc.mjs";\nassert.equal(add(1, 1), 99);\n';
  const r3 = judgeDraft(repo, c2, broken, { timeoutMs: 60000 });
  ok(r3.verdict === 'good-also-red', '好版本上也红的断言要判 good-also-red，实得 ' + r3.verdict);
}

{
  // 草稿护栏真跑：未填写的草稿放进断言链里必须红，不能被当成「通过」
  const d = draftFor(repo, c2, { maxSymbols: 2 });
  ok(d.draft.includes(DRAFT_GUARD), '合成仓库的草稿也要带护栏');
  const r = judgeDraft(repo, c2, d.draft, { timeoutMs: 60000 });
  ok(r.verdict !== 'verified', '空壳草稿绝不许被判成 verified，实得 ' + r.verdict);
  ok(r.verdict === 'no-gradient' || r.verdict === 'good-also-red', '空壳草稿的结论要落在「太钝」或「也说不过」，实得 ' + r.verdict);
}

{
  // 弱信号：只经 CLI 动词碰过、没人 import 的命令层模块，也要能被选中（否则 patch-cli 这类永远 no-sensor）
  fs.writeFileSync(path.join(repo, 'lib', 'calc-cli.mjs'), 'export function run() { return 1; }\n', 'utf8');
  fs.writeFileSync(path.join(repo, 'test', 'calc_cli.test.mjs'), 'import assert from "node:assert";\n// 这条测试只 spawn 命令行，不 import 模块\nassert.ok("atwo calc-stem".includes("atwo"));\nconsole.log("ok");\n', 'utf8');
  g(['add', '-A']);
  g(['commit', '-qm', 'c3: 加一个命令层文件 + 只经 CLI 碰它的测试']);
  const sensors = pickSensors(repo, 'HEAD', ['lib/calc-cli.mjs'], { max: 3 });
  ok(sensors.includes('test/calc_cli.test.mjs'), '命令层文件要能靠动词名被找到，实得 ' + JSON.stringify(sensors));
}

{
  // 假梯度防线：如果传感器文件在坏树里根本不存在（这次 commit 才加的测试），
  // 坏树上跑出来的是 ENOENT —— 那不是「抓到 bug」，绝不能算 verified。
  const c3 = String(g(['rev-parse', 'HEAD']).stdout).trim();
  const board = mineCandidates(repo, [{ sha: c3, date: '2026-01-01', subject: 'c3', files: ['lib/calc-cli.mjs'] }], { timeoutMs: 60000, maxSensors: 3 });
  ok(board.summary.verified === 0, '新加的测试在坏树里不存在，不许判 verified，实得 ' + board.rows[0].verdict);
  const tried = board.rows[0].tried || [];
  ok(tried.every((t) => t.verdict !== 'verified'), 'tried 里不许出现 verified');
}
// 收工：把临时仓库和它挂的 worktree 记录都清掉
try { spawnSync('git', ['-C', repo, 'worktree', 'prune'], { encoding: 'utf8' }); } catch {}
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
ok(!fs.existsSync(tmp), '临时仓库要删干净');

{
  // 读源码文本再匹配字符串的断言：机器三判据看不出来（坏树上字符串消失也红），
  // 必须在进树之前静态拦下。实测来源 8f9afc49。
  const textOnly = "import assert from 'node:assert';\nimport { readFileSync } from 'node:fs';\nimport { join } from 'node:path';\nconst src = readFileSync(join('.', 'lib', 'x.mjs'), 'utf8');\nassert.match(src, /gate/);\n";
  ok(textOnlySensor(textOnly) === true, '读源码文本 + assert.match 必须被认成 text-only');
  const behavioural = "import assert from 'node:assert';\nimport { add } from './lib/calc.mjs';\nassert.equal(add(1, 2), 3);\nassert.match(String(add(2, 2)), /4/);\n";
  ok(textOnlySensor(behavioural) === false, 'import 了模块跑行为的不许误判');
  const guarded = judgeDraft(repo, c2, textOnly, { timeoutMs: 60000 });
  ok(guarded.verdict === 'text-only-sensor', 'judgeDraft 必须在建树之前就拒掉，实得 ' + guarded.verdict);
  ok(/换注释也红/.test(guarded.why), '理由要说清为什么机器看不出来');
}

console.log('regress_mine: ' + pass + ' 通过 / ' + fail + ' 失败');
if (fail) process.exit(1);
