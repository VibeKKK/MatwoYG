// lib/lock.mjs 的契约测试：这把锁防的是「两路同时敲进 Trae 同一个输入框」。
//
// 为什么值得钉死（每条都是真实撞上的，不是风格意见）：
//   1. 0 字节锁被当坏锁抢走 → 两个进程同时持有同一把锁，锁等于没有。
//      来源有两处：openSync('wx') 建出空文件到 writeSync 之间有窗口；
//      心跳用 writeFileSync 全量重写又制造一次同样的窗口。实测 2ms 就被抢。
//   2. 但真坏锁不能永远卡住 —— mtime 很旧、pid 已死的锁必须能抢。
//   两条要同时成立：既不许抢新鲜的，也必须能抢陈旧的。
//
// 全部在 %TEMP% 下造假锁目录（opts.dir），不碰真仓库 .locks。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { acquire } from '../lib/lock.mjs';

const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail) });

const roots = [];
const mk = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mg-lock-')); roots.push(d); return d; };

// 1. 正常：拿到 → 文件在 → 释放 → 文件没了 → 能再拿到
{
  const dir = mk();
  const file = path.join(dir, 't1.lock');
  const rel = await acquire('t1', { dir, waitMs: 0 });
  check('拿到锁时文件在', fs.existsSync(file));
  check('锁文件里写了 pid', Number(JSON.parse(fs.readFileSync(file, 'utf8')).pid) === process.pid);
  rel();
  check('释放后文件没了', !fs.existsSync(file));
  const rel2 = await acquire('t1', { dir, waitMs: 0 });
  check('释放后能再拿到（不是一次性的）', true);
  rel2();
}

// 2. 0 字节锁（模拟别人刚建好还没写内容）不许被抢 —— 这是那条 2ms 抢锁的回归
{
  const dir = mk();
  const file = path.join(dir, 't2.lock');
  fs.writeFileSync(file, '');
  let threw = null;
  try { await acquire('t2', { dir, waitMs: 0 }); } catch (e) { threw = e; }
  check('0 字节锁不许被抢（fresh 窗口保护）', threw && threw.code === 'EBUSY', threw && threw.code);
  check('EBUSY 的消息里带持有者信息', threw && /pid/.test(threw.message), threw && threw.message);
}

// 3. 但 mtime 很旧的 0 字节锁可以被抢 —— 真坏锁不能永远卡住
{
  const dir = mk();
  const file = path.join(dir, 't3.lock');
  fs.writeFileSync(file, '');
  const old = new Date(Date.now() - 3000);
  fs.utimesSync(file, old, old);
  let rel = null; let threw = null;
  try { rel = await acquire('t3', { dir, waitMs: 0 }); } catch (e) { threw = e; }
  check('mtime 3 秒前的坏锁能被抢', !!rel, threw && threw.code);
  if (rel) rel();
}

// 4. 持有者 pid 已死的锁能被抢（mtime 也要老，否则会被 fresh 保护挡住 —— 那是对的）
{
  const dir = mk();
  const file = path.join(dir, 't4.lock');
  fs.writeFileSync(file, JSON.stringify({ pid: 999999, ts: Date.now() - 3000, name: 't4' }));
  const old = new Date(Date.now() - 3000);
  fs.utimesSync(file, old, old);
  let rel = null; let threw = null;
  try { rel = await acquire('t4', { dir, waitMs: 0 }); } catch (e) { threw = e; }
  check('pid 已死且 mtime 老的锁能被抢', !!rel, threw && threw.code);
  if (rel) rel();
}

// 5. 被占且 waitMs:0 → 立刻抛 EBUSY（锁池靠这个错误码去试下一路，不许干等）
{
  const dir = mk();
  const rel = await acquire('t5', { dir, waitMs: 0 });
  const t0 = Date.now();
  let threw = null;
  try { await acquire('t5', { dir, waitMs: 0 }); } catch (e) { threw = e; }
  const ms = Date.now() - t0;
  check('占着时立刻抛 EBUSY（不干等）', threw && threw.code === 'EBUSY', threw && threw.code);
  check('抛得快（<500ms）', ms < 500, ms + 'ms');
  rel();
}

for (const d of roots) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* 临时目录删不掉不算测试失败 */ } }

let pass = 0; let fail = 0;
for (const x of results) {
  if (x.ok) { pass++; console.log('  ✓ ' + x.name); }
  else { fail++; console.log('  ✗ ' + x.name + (x.detail ? '  → ' + x.detail : '')); }
}
console.log('\n通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail === 0 ? 0 : 1);
