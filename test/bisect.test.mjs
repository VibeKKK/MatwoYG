// test/bisect.test.mjs —— tools/bisect.mjs 的参数解析与边界。
// 只钉「还没开始真二分就退出」的那几条路：真跑一次要检出几十个 worktree、逐个跑测试，
// 慢到不能进测试套件，所以这里只验参数与改代码前的那几道短路。
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BISECT = path.join(ROOT, 'tools', 'bisect.mjs');

function run(args) {
  const r = spawnSync(process.execPath, [BISECT, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30000,
  });
  return {
    code: r.status,
    out: String(r.stdout || ''),
    err: String(r.stderr || ''),
  };
}

test('缺测试文件 → 退出 2 并打用法', () => {
  const r = run([]);
  assert.equal(r.code, 2, '防「没给测试路径却误跑默认行为」：没有目标就不该开始任何 git 操作');
  assert.ok(r.err.includes('用法'), '防「报错却不说怎么用」：stderr 必须带用法行，让人照着改');
});

test('--help / -h → 退出 2 并打用法', () => {
  for (const flag of ['--help', '-h']) {
    const r = run([flag]);
    assert.equal(r.code, 2, '防「' + flag + ' 被当普通参数吞掉」：帮助要立刻打用法退出');
    assert.ok(r.err.includes('用法'), '防「帮助只说一半」：' + flag + ' 的输出必须含用法那一行');
  }
});

test('不认识的参数 → 退出 2 并点名', () => {
  const r = run(['--nope', 'test/x.test.mjs']);
  assert.equal(r.code, 2, '防「未知开关被忽略后继续跑」：认不出的参数必须当场拒绝');
  assert.ok(r.err.includes('不认识的参数'), '防「只说错不说错在哪」：报错要带出那个参数名');
});

test('--good 后面没跟提交 → 退出 2', () => {
  const r = run(['test/x.test.mjs', '--good']);
  assert.equal(r.code, 2, '防「--good 空值被当成默认 good 继续二分」：缺值不能猜');
  assert.ok(r.err.includes('后面要跟一个提交'), '防「缺值报错说不清缺什么」：要明确指出缺提交');
});

test('多给一个测试路径 → 退出 2', () => {
  const r = run(['a.test.mjs', 'b.test.mjs']);
  assert.equal(r.code, 2, '防「多余位置参数被悄悄丢掉」：只该接一个测试路径');
  assert.ok(r.err.includes('只接一个测试路径'), '防「多参数时报错不明」：要说明只接一个');
});

test('good 与 bad 是同一提交 → 退出 2，说明二分无意义', () => {
  const r = run(['test/bisect.test.mjs', '--good', 'HEAD', '--bad', 'HEAD']);
  assert.equal(r.code, 2, '防「两端点相同还去检出 worktree」：同一提交没有区间可二分，必须短路');
  assert.ok(r.err.includes('二分无意义'), '防「短路了却不解释」：文案要让调用方明白为什么没结果');
});

test('不存在的提交 → 退出 3（git 出错，不是用法错）', () => {
  const r = run(['test/bisect.test.mjs', '--good', 'no-such-rev-0000']);
  assert.equal(r.code, 3, '防「坏提交被当成用法错误」：git 解析失败要归 3，别和参数错混成一档');
  assert.ok(r.err.includes('出错'), '防「退出码对了却没有任何线索」：stderr 要说明是哪步 git 出错');
});
