#!/usr/bin/env node
// bisect.mjs —— 二分找「哪个提交把某个测试改红的」。
//
// 为什么用 worktree 不用 git bisect：git bisect 会切主工作区。跑到一半 Ctrl-C 或者
// 机器一崩，工作区就留在某个历史提交上；而这个主工作区里常有别人没提交的改动，
// 一 checkout 就全没了。这里每个候选提交用 git worktree add --detach 检出到
// os.tmpdir() 下的独立目录，跑完 remove，主工作区的文件和 HEAD 一个字节都不动。
//
// 为什么判据是测试退出码：MG 里测试本身就是判据 —— 不听人说「应该没问题」，
// 只看 node <测试> 的退出码，0 是绿，非 0 / 超时是红。
//
// 用法：node tools/bisect.mjs <测试文件相对路径> [--good <commit>] [--bad <commit>]
// 默认 bad=HEAD，good=git 里最早的提交。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TIMEOUT_MS = 300000;

function usage(why) {
  if (why) console.error(why);
  console.error('用法：node tools/bisect.mjs <测试文件相对路径> [--good <commit>] [--bad <commit>]');
  process.exit(2);
}

function dieGit(args, r, label) {
  console.error('git ' + args.join(' ') + ' 出错' + (label ? '（' + label + '）' : '') + '：');
  if (r.error) console.error(String(r.error.message || r.error));
  const out = [r.stdout, r.stderr].filter(Boolean).join('\n').trim();
  if (out) console.error(out);
  process.exit(3);
}

function gitLine(args, label) {
  const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
  if (r.error || r.status !== 0) dieGit(args, r, label);
  return r.stdout.trim();
}

function meta(sha) {
  const line = gitLine(['log', '-1', '--format=%cs%x09%s', sha], '读提交信息');
  const cut = line.indexOf('\t');
  return cut < 0
    ? { date: line, title: '' }
    : { date: line.slice(0, cut), title: line.slice(cut + 1) };
}

// 在独立 worktree 里跑一次测试。退出码 0 = good，非 0 或超时 = bad。
function runTest(sha) {
  const short = sha.slice(0, 8);
  const dir = path.join(os.tmpdir(), 'bisect-' + short + '-' + process.pid);
  fs.rmSync(dir, { recursive: true, force: true }); // 上次崩掉留下的同名目录
  const addArgs = ['worktree', 'add', '--detach', dir, sha];
  const add = spawnSync('git', addArgs, { cwd: ROOT, encoding: 'utf8' });
  if (add.error || add.status !== 0) dieGit(addArgs, add, '检出 ' + short);
  try {
    const r = spawnSync(process.execPath, [testArg], {
      cwd: dir,
      timeout: TIMEOUT_MS,
      stdio: 'pipe',
      encoding: 'utf8',
    });
    const timedOut = !!(r.error && r.error.code === 'ETIMEDOUT');
    return { ok: !timedOut && r.status === 0, timedOut, status: r.status, signal: r.signal };
  } finally {
    const rmArgs = ['worktree', 'remove', '--force', dir];
    const rm = spawnSync('git', rmArgs, { cwd: ROOT, encoding: 'utf8' });
    if (rm.error || rm.status !== 0) dieGit(rmArgs, rm, '清掉 ' + dir);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const argv = process.argv.slice(2);
let testArg = null;
let goodArg = null;
let badArg = null;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--good' || a === '--bad') {
    const v = argv[++i];
    if (!v) usage(a + ' 后面要跟一个提交');
    if (a === '--good') goodArg = v;
    else badArg = v;
  } else if (a === '-h' || a === '--help') {
    usage(null);
  } else if (a.startsWith('-')) {
    usage('不认识的参数 ' + a);
  } else if (testArg === null) {
    testArg = a;
  } else {
    usage('只接一个测试路径，多出来的是 ' + a);
  }
}
if (!testArg) usage(null);

const goodRev = goodArg || gitLine(['rev-list', '--reverse', 'HEAD'], '找最早的提交').split('\n')[0];
const goodSha = gitLine(['rev-parse', '--verify', goodRev + '^{commit}'], '解析 good');
const badSha = gitLine(['rev-parse', '--verify', (badArg || 'HEAD') + '^{commit}'], '解析 bad');

if (goodSha === badSha) {
  console.error('good 和 bad 是同一个提交，二分无意义');
  process.exit(2);
}
const ancArgs = ['merge-base', '--is-ancestor', goodSha, badSha];
const anc = spawnSync('git', ancArgs, { cwd: ROOT, encoding: 'utf8' });
if (anc.error) dieGit(ancArgs, anc, '查祖先关系');
if (anc.status === 1) {
  console.error('good 不是 bad 的祖先，二分不成立');
  process.exit(2);
}
if (anc.status !== 0) dieGit(ancArgs, anc, '查祖先关系');

const candidates = gitLine(['rev-list', badSha, '--not', goodSha], '拿候选列表').split('\n').filter(Boolean);
if (!candidates.length) {
  console.error('good 和 bad 之间没有提交可探，二分无意义');
  process.exit(2);
}

// 两个端点先各跑一次：good 上就红、bad 上就绿，都说明没有可二分的东西。
if (!runTest(goodSha).ok) {
  console.error('这条测试在你给的 good 上就是红的，二分无意义');
  process.exit(2);
}
if (runTest(badSha).ok) {
  console.error('在 HEAD 上是绿的，没有可查的');
  process.exit(2);
}

// candidates 是 rev-list 的顺序：新→旧。下标越大越老；坏是一段前缀，第一个坏的是最老的那个坏。
let list = candidates;
const total = list.length;
let round = 0;
while (list.length > 1) {
  const mid = Math.floor(list.length / 2);
  const sha = list[mid];
  const { ok } = runTest(sha);
  list = ok ? list.slice(0, mid) : list.slice(mid);
  round++;
  const m = meta(sha);
  const verdict = ok ? 'good' : 'bad';
  console.log('[' + round + '/' + total + '] ' + sha.slice(0, 8) + ' ' + m.date + ' 判定 ' + verdict + '  剩余 ' + list.length + ' 个候选');
}

const first = list[0];
const fm = meta(first);
console.log('第一个坏的提交：' + first + ' ' + fm.date + ' ' + fm.title);
const parent = gitLine(['rev-parse', '--verify', first + '^'], '找前一个提交');
const pm = meta(parent);
console.log('它前一个（好的）：' + parent.slice(0, 8) + ' ' + pm.title);
console.log('可以这样看差异：git show ' + first);
