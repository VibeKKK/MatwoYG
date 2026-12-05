// 两条判据：PRD 路径硬规则（#10）+ 通道失败分级（#9）。
// 只用纯函数，不起进程、不碰网络。
import path from 'node:path';
import { checkTaskPaths } from '../lib/fanout.mjs';
import { classifyChannelError, nextLaneAction } from '../lib/lanes.mjs';

let pass = 0;
let fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log('  ✓ ' + name); return; }
  fail += 1;
  console.log('  ✗ ' + name + (detail ? '　' + detail : ''));
};

const cwd = process.cwd();
const onlyRelative = (t) => checkTaskPaths(t, { cwd, exists: () => false });

console.log('[#10] 默认只提醒，不拦（2026-12-06 改语义）');
ok('盘符反斜杠 默认放过', onlyRelative('改 D:\\ai project\\ai team work\\lib\\x.mjs 里的函数').ok === true);
ok('盘符反斜杠 仍然认出命中了路径', onlyRelative('改 D:\\ai project\\ai team work\\lib\\x.mjs 里的函数').hits.length > 0);
ok('Git Bash 风格 默认放过', onlyRelative('读 /d/ai project/ai team work/lib/x.mjs').ok === true);
ok('提醒里给出占位符建议', (() => {
  const r = onlyRelative('改 D:\\work\\lib\\x.mjs');
  return r.hits.length > 0 && r.hits.every((h) => h.suggest);
})());
ok('hint 指向 --strict-paths', onlyRelative('改 D:\\work\\lib\\x.mjs').hint.includes('--strict-paths'));

console.log('[#10] strict 模式恢复硬拦');
const strictOnly = (t) => checkTaskPaths(t, { cwd, exists: () => false, strict: true });
ok('strict：盘符反斜杠被拦', strictOnly('改 D:\\work\\lib\\x.mjs').ok === false);
ok('strict：Git Bash 风格被拦', strictOnly('读 /d/ai project/lib/x.mjs').ok === false);
ok('strict：干净任务照过', strictOnly('给「lib 下那个模块」加参数').ok === true);

console.log('[#10] clean 字段独立于 strict');
const existsStub = (p) => p.endsWith('mine.mjs') || p.endsWith('fanout.mjs');
ok('默认模式：命中但 clean=false', (() => {
  const r = checkTaskPaths('给 owta/mine.mjs 加一个 --jobs', { cwd, exists: existsStub });
  return r.ok === true && r.clean === false;
})());
ok('strict 模式：同一任务被拦', checkTaskPaths('给 owta/mine.mjs 加一个 --jobs', { cwd, exists: existsStub, strict: true }).ok === false);
ok('不存在的相对路径：clean=true', checkTaskPaths('给 owta/nope.mjs 加一个 --jobs', { cwd, exists: existsStub }).clean === true);

console.log('[#10] 不误伤：命名约定、纯描述、代码词');
ok('「lib 下那个模块」放过', checkTaskPaths('给「lib 下负责派活的模块」加一个参数', { cwd, exists: existsStub }).ok === true);
ok('动词名放过', checkTaskPaths('pr 动词要能写成可贴出去的草稿', { cwd, exists: existsStub }).ok === true);
ok('URL 不算仓库路径', checkTaskPaths('参考 https://example.com/a/b 的写法', { cwd, exists: existsStub }).hits.length === 0);
ok('上限生效', checkTaskPaths('a/b.mjs c/d.mjs e/f.mjs g/h.mjs i/j.mjs k/l.mjs', { cwd, exists: () => true, limit: 3 }).hits.length === 3);

console.log('[#9] 失败分级：不同类型对应不同动作');
const cases = [
  ['403 鉴权', 'HTTP 403 Forbidden: your account has no access', 'auth403', false, 'switch'],
  ['配额', '429 Too Many Requests', 'quota', false, 'switch'],
  ['qoder 风控', 'RISK_DEPENDENCY_UNAVAILABLE', 'quota', false, 'switch'],
  ['超时', '通道 在 120000ms 内没有返回（硬超时）', 'timeout', true, 'retry'],
  ['连接失败', 'fetch failed', 'net', true, 'retry'],
  ['空内容', '', 'empty', true, 'retry'],
  ['套话', '抱歉，发生未知错误', 'empty', true, 'retry'],
  ['过程状态', '正在搜索代码\n已消耗 5.56', 'empty', true, 'retry'],
  ['正常回答', 'PASS：这里应该用 withHardTimeout 兜住', 'unknown', false, 'accept'],
];
for (const [name, text, kind, retryable, action] of cases) {
  const c = classifyChannelError(text);
  ok(name + ' → ' + kind, c.kind === kind, JSON.stringify(c));
  ok(name + ' 可重试=' + retryable, c.retryable === retryable);
  ok(name + ' 动作=' + action, nextLaneAction(c).action === action, JSON.stringify(nextLaneAction(c)));
}

console.log('[#9] 403 与配额不烧重试，超时只重试一次');
ok('403 的 maxRetries 是 0', classifyChannelError('403 forbidden').maxRetries === 0);
ok('超时重试上限 1', nextLaneAction(classifyChannelError('timeout')).retries === 1);
ok('未知输入传字符串也能分级', nextLaneAction('fetch failed').action === 'retry');
ok('每条都带中文理由', cases.every(([, text]) => String(classifyChannelError(text).why || '').length > 4));

console.log('');
console.log(pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail === 0 ? 0 : 1);
