// test/dir_lock.test.mjs —— .atw 目录锁：崩了不卡死、活锁不许被抢、抢不到要说人话。
//
// 这把锁防的不是「两个进程抢一个变量」，是两件真发生过的事：
//   1) 两个 agent 同时派活写 .atw，产物与账本互相覆盖；
//   2) 持有者崩了，锁留在原地，之后所有派活全被一句「有人在写」挡死。
//
// 所以每条断言都对着其中一个失败模式：过期能自动清、令牌不对不能放、文案要机器认得出。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { acquire, release, renew, heartbeat, breakLock, status, readLock, staleOf, busyText, lockDir, LOCK_CONTRACT } from '../lib/dir-lock.mjs';
import { codeOf } from '../lib/error-codes.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
let pass = 0; let fail = 0;
const ok = (c, m) => { if (c) pass += 1; else { fail += 1; console.log('  ✗ ' + m); } };
const tmp = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-dirlock-' + tag + '-'));

// 1. 拿锁 → 读得到 → 放锁 → 干净
{
  const cwd = tmp('basic');
  const got = acquire(cwd, { who: 'unit-basic' });
  ok(got.ok === true, '1a 空目录能拿到锁');
  const cur = readLock(cwd);
  ok(cur && cur.contract === LOCK_CONTRACT, '1b owner.json 带契约 atwo-dirlock/1');
  ok(cur && cur.pid === process.pid, '1c 写的是自己的 pid（同机过期判定靠它）');
  ok(cur && typeof cur.token === 'string' && cur.token.length >= 8, '1d 有令牌（释放要认它）');
  const s = status(cwd);
  ok(s.held === true && s.stale === false, '1e status 说「有人拿着、没过期」');
  const rel = release(cwd, got.holder);
  ok(rel.ok === true && fs.existsSync(lockDir(cwd)) === false, '1f 放锁后锁目录消失');
}

// 2. 活锁不许被抢（同进程还活着 → 不是过期）
{
  const cwd = tmp('busy');
  const first = acquire(cwd, { who: 'holder-alive' });
  const second = acquire(cwd, { who: 'second', waitMs: 250 });
  ok(first.ok === true, '2a 第一个人拿到锁');
  ok(second.ok === false, '2b 第二个人拿不到（持有者 pid 还活着）');
  ok(second.holder && second.holder.pid === process.pid, '2c 被拒时能看见持有者 pid');
  ok(String(second.why || '').includes('没等到'), '2d 拒绝理由写「等 Ns 也没等到」（实际：' + second.why + '）');
  release(cwd, first.holder, { force: true });
}

// 3. 令牌不对不能放：别人替你放锁 = 两个 agent 同时写
{
  const cwd = tmp('token');
  const got = acquire(cwd, { who: 'owner' });
  const bad = release(cwd, { token: 'not-my-token', dir: lockDir(cwd) });
  ok(bad.ok === false, '3a 令牌不对不给放');
  ok(readLock(cwd) !== null, '3b 锁还在');
  const forced = release(cwd, null, { force: true });
  ok(forced.ok === true, '3c 加 force 才放得掉（人手动救场那条路）');
}

// 4. 持有进程死了 → 立刻过期，不用等租约
{
  const cwd = tmp('dead');
  fs.mkdirSync(path.join(cwd, '.atw'), { recursive: true });
  fs.mkdirSync(lockDir(cwd));
  fs.writeFileSync(path.join(lockDir(cwd), 'owner.json'), JSON.stringify({
    contract: LOCK_CONTRACT, who: 'crashed', pid: 999999, host: os.hostname(), at: Date.now(), ttlMs: 60 * 60 * 1000, token: 'x',
  }));
  const st = staleOf(readLock(cwd));
  ok(st.stale === true && String(st.why).includes('已经不在了'), '4a 死 pid 立刻算过期（理由：' + st.why + '）');
  const got = acquire(cwd, { who: 'after-crash', waitMs: 0 });
  ok(got.ok === true, '4b 后到的人直接接管，不用等一小时租约');
  ok(readLock(cwd).who === 'after-crash', '4c 锁上写的是新持有者');
  release(cwd, got.holder, { force: true });
}

// 5. 租约到期：进程还活着也不许永远占着
{
  const cwd = tmp('ttl');
  fs.mkdirSync(path.join(cwd, '.atw'), { recursive: true });
  fs.mkdirSync(lockDir(cwd));
  fs.writeFileSync(path.join(lockDir(cwd), 'owner.json'), JSON.stringify({
    contract: LOCK_CONTRACT, who: 'slow', pid: process.pid, host: os.hostname(), at: Date.now() - 60 * 60 * 1000, ttlMs: 60 * 1000, token: 'y',
  }));
  ok(staleOf(readLock(cwd)).stale === true, '5a 超租约算过期（pid 活着也一样）');
  const got = acquire(cwd, { who: 'next', waitMs: 0 });
  ok(got.ok === true, '5b 过期锁被清掉后能拿到');
  release(cwd, got.holder, { force: true });
}

// 6. 心跳续租：真的会把 at 往后推（否则跑 177s 的任务会被判过期）
{
  const cwd = tmp('beat');
  const got = acquire(cwd, { who: 'long-task', ttlMs: 1200 });
  const before = Number(readLock(cwd).at);
  const stop = heartbeat(got.holder, { everyMs: 1000 });
  // 必须让出事件循环：忙等会把定时器饿死，心跳永远发不出来（第一版就是这么假红的）。
  await new Promise((r) => setTimeout(r, 1100));
  stop();
  const after = Number(readLock(cwd).at);
  ok(after > before, '6a 心跳把 at 推后了（+' + (after - before) + 'ms）');
  ok(status(cwd).stale === false, '6b 续过租的锁没过期');
  const r = renew(got.holder);
  ok(r.ok === true, '6c 显式续租也认令牌');
  release(cwd, got.holder, { force: true });
}

// 7. 拆锁：活着的锁要 --force，过期的不要
{
  const cwd = tmp('break');
  const got = acquire(cwd, { who: 'alive' });
  const no = breakLock(cwd, {});
  ok(no.ok === false && no.broke === false, '7a 活锁不加 force ��不掉');
  const yes = breakLock(cwd, { force: true });
  ok(yes.ok === true && yes.broke === true, '7b 加 force 拆得掉');
  ok(status(cwd).held === false, '7c 拆完 status 说没人拿着');
  ok(breakLock(cwd, {}).broke === false, '7d 再拆一次是空操作（不报错）');
  release(cwd, got.holder, { force: true });
}

// 8. 文案要机器认得出：这句话决定 AI 是「等一会儿」还是「报错给人」
{
  const s = busyText({ who: 'atwo fanout', pid: 1234, at: Date.now() - 3000, why: 'fanout：改 lib/gate.mjs' }, '等 8s 也没等到');
  ok(s.includes('正在写 .atw'), '8a 文案里有那句固定的「正在写 .atw」');
  const c = codeOf(3, s);
  ok(c.code === 'atw-locked', '8b 被它认成 atw-locked（实际 ' + c.code + '）');
  ok(c.action === 'retry' && c.retryable === true && c.askHuman === false, '8c 归 retry：等一会儿再来，不惊动人');
  ok(codeOf(3, '没有任务可跑').code !== 'atw-locked', '8d 别的「前置不满足」不会被误判成锁');
}

// 9. 真跑 CLI：status / break 在临时目录里各走一遍
{
  const cwd = tmp('cli');
  const run = (args) => spawnSync(process.execPath, [path.join(ROOT, 'atwo.mjs'), ...args], { cwd, encoding: 'utf8', timeout: 60000 });
  const s1 = run(['lock']);
  ok(s1.status === 0 && String(s1.stdout).includes('没人在写'), '9a 空目录：atwo lock 说没人在写');
  const got = acquire(cwd, { who: 'cli-case' });
  const s2 = run(['lock', '--json']);
  const j = JSON.parse((String(s2.stdout).match(/\{[\s\S]*\}/) || ['{}'])[0]);
  ok(s2.status === 0 && j.data.lock.held === true && j.data.lock.holder.who === 'cli-case', '9b atwo lock --json 报得出持有者');
  const s3 = run(['lock', 'break']);
  ok(s3.status === 3, '9c 活锁不加 --force 拆：退 3（实际 ' + s3.status + '）');
  const s4 = run(['lock', 'break', '--force']);
  ok(s4.status === 0 && status(cwd).held === false, '9d 加 --force 拆掉了');
  release(cwd, got.holder, { force: true });
}

// 10. 集成：拿着锁时，一个会写 .atw 的动词必须被挡在派活之前
{
  const cwd = tmp('integ');
  const got = acquire(cwd, { who: 'atwo fanout', why: 'fanout：真活' });
  const r = spawnSync(process.execPath, [path.join(ROOT, 'atwo.mjs'), 'regress', '--json'], { cwd, encoding: 'utf8', timeout: 120000 });
  const j = JSON.parse((String(r.stdout).match(/\{[\s\S]*\}/) || ['{}'])[0]);
  ok(r.status === 3, '10a 被锁挡住：退 3（实际 ' + r.status + '）');
  ok(j.code === 'atw-locked' && j.action === 'retry', '10b 信封 code=atw-locked / action=retry（实际 ' + j.code + '/' + j.action + '）');
  ok(String(j.log || '').includes(getHolder(cwd)), '10c 日志里点名持有者（' + getHolder(cwd) + '）');
  release(cwd, got.holder, { force: true });
  const r2 = spawnSync(process.execPath, [path.join(ROOT, 'atwo.mjs'), 'regress', '--json'], { cwd, encoding: 'utf8', timeout: 120000 });
  ok(r2.status !== 3, '10d 放锁之后不再被挡（退 ' + r2.status + '）');
}

function getHolder(cwd) { const h = readLock(cwd); return h ? String(h.who || '') : ''; }

console.log('');
console.log('dir_lock: ' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
