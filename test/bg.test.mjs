// lib/bg.mjs 的契约测试：后台任务的命名、命名规则、只读性、失败也要有 meta。
//
// 为什么值得钉死（each one is a real failure mode, not a style opinion）：
//   1. 倒序错了 → 你会看着三天前的任务处理今天的失败；
//   2. readJob 对不存在的 id 抛异常 → 一句「查一下」就能把 agent 的整轮流程打断；
//   3. 日志文件没出现 → 后台任务等于黑盒，"起没起来"只能靠猜；
//   4. spawn 失败静默 → 插件层历史上真丢过任务，所以失败也必须落 meta。
//
// 全部在 %TEMP% 里造假仓库（.atw/jobs + 一个假 atwo.mjs），不碰真仓库、不派真 AI、不花配额。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startBg, listJobs, readJob, jobsDir, JOB_ID_RE } from '../lib/bg.mjs';

const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail) });

const roots = [];
function fakeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-bg-'));
  roots.push(dir);
  fs.mkdirSync(path.join(dir, '.atw', 'jobs'), { recursive: true });
  return dir;
}
function writeMeta(dir, jobId, meta) {
  fs.writeFileSync(path.join(jobsDir(dir), jobId + '.json'), JSON.stringify(meta, null, 2));
}
async function waitFor(fn, ms = 20000, step = 50) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    let v = null;
    try { v = fn(); } catch { v = null; }
    if (v) return v;
    await new Promise((r) => setTimeout(r, step));
  }
  return null;
}

// ─────────── ① listJobs：倒序 + 只读 meta ───────────
{
  const dir = fakeRepo();
  // 明确给三条不同 startedAt 的真实形状 meta（.atw/jobs 里就是这几个字段）
  writeMeta(dir, '20260101-010101-aaaa', { id: '20260101-010101-aaaa', verb: 'army', args: ['army', 'x'], startedAt: '2026-01-01T01:01:01.000Z', endedAt: '2026-01-01T01:01:03.000Z', code: 0, ok: true });
  writeMeta(dir, '20260103-030303-cccc', { id: '20260103-030303-cccc', verb: 'patch', args: ['patch', 'y'], startedAt: '2026-01-03T03:03:03.000Z', endedAt: '2026-01-03T03:09:03.000Z', code: 5, ok: false });
  // 这一条**故意不建 .log**：listJobs 只要碰了日志就会漏掉它 —— 这就是「只读元数据」的判据
  writeMeta(dir, '20260102-020202-bbbb', { id: '20260102-020202-bbbb', verb: 'fanout', args: ['fanout', 'z'], startedAt: '2026-01-02T02:02:02.000Z', endedAt: null, code: null, ok: null });
  // 干扰项：不符合命名约定的文件、以及不以 .json 结尾的
  fs.writeFileSync(path.join(jobsDir(dir), 'keepme.json'), '{"note":"别人的文件"}');
  fs.writeFileSync(path.join(jobsDir(dir), '20260104-040404-dddd.log'), 'orphan log');
  fs.writeFileSync(path.join(jobsDir(dir), 'notes.txt'), 'hi');

  const jobs = listJobs(dir, 10);
  const ids = jobs.map((j) => j.jobId);
  check('listJobs 按 startedAt 倒序', ids.join(',') === '20260103-030303-cccc,20260102-020202-bbbb,20260101-010101-aaaa', ids.join(','));
  check('listJobs 不认命名不符的 .json（不把别人的文件当任务）', !ids.includes('keepme'), ids.join(','));
  check('listJobs 只依赖 meta：没有 .log 的任务也在列表里', ids.includes('20260102-020202-bbbb'), ids.join(','));
  check('listJobs 每条只有元数据字段（没把日志内容塞进来）',
    jobs.every((j) => Object.keys(j).sort().join(',') === 'code,endedAt,jobId,ok,running,startedAt,verb'),
    jobs.length ? Object.keys(jobs[0]).sort().join(',') : '空');
  check('listJobs 认得出「还在跑」（endedAt 为 null）', jobs.find((j) => j.jobId === '20260102-020202-bbbb').running === true);
  check('listJobs --limit 真的截断', listJobs(dir, 1).length === 1);
  check('listJobs 对不存在的目录给空数组而不是抛', Array.isArray(listJobs(path.join(dir, 'nope'), 5)));
}

// ─────────── ② readJob：不存在就给 found:false，不抛 ───────────
{
  const dir = fakeRepo();
  writeMeta(dir, '20260101-010101-aaaa', { id: '20260101-010101-aaaa', verb: 'army', args: ['army', 'x'], startedAt: '2026-01-01T01:01:01.000Z', endedAt: '2026-01-01T01:01:03.000Z', code: 0, ok: true });
  fs.writeFileSync(path.join(jobsDir(dir), '20260101-010101-aaaa.log'), 'line1\nline2\n');

  let threw = null;
  let miss = null;
  try { miss = readJob(dir, '20260109-090909-zzzz'); } catch (e) { threw = e; }
  check('readJob 对不存在的 id 不抛', !threw, threw && threw.message);
  check('readJob 对不存在的 id 给 found:false', miss && miss.found === false, JSON.stringify(miss));
  check('readJob 对不存在的 id 给 reason', miss && typeof miss.reason === 'string', miss && miss.reason);

  const bad = readJob(dir, '../../../etc/passwd');
  check('readJob 挡路径穿越（格式不对直接 found:false）', bad && bad.found === false && bad.reason === 'bad-id', JSON.stringify(bad));

  const hit = readJob(dir, '20260101-010101-aaaa');
  check('readJob 读到已完成的 meta', hit.found === true && hit.state === 'done' && hit.code === 0 && hit.ok === true, JSON.stringify({ state: hit.state, code: hit.code }));
  check('readJob 算出用时', hit.durationMs === 2000, hit.durationMs);
  check('readJob 给日志尾', hit.tail.join('|') === 'line1|line2', hit.tail.join('|'));
}

// ─────────── ③ startBg：日志真出现、running 状态可见、meta 跑完可读 ───────────
{
  const dir = fakeRepo();
  // 假 atwo：睡 500ms（好让「running」状态能被观测到），然后打一行人话 + 一份 --json 契约
  fs.writeFileSync(path.join(dir, 'atwo.mjs'), [
    '#!/usr/bin/env node',
    "await new Promise((r) => setTimeout(r, 500));",
    "console.log('fake atwo 起来了');",
    "console.log(JSON.stringify({ ok: true, verb: 'fake', exitCode: 0, data: { ran: true } }));",
    '',
  ].join('\n'));

  const r = await startBg({ mgDir: dir, verb: 'fake', args: ['hello'] });
  check('startBg 返回合法 jobId（YYYYMMDD-HHMMSS-xxxx）', JOB_ID_RE.test(r.jobId), r.jobId);
  check('startBg 说它起来了', r.ok === true, r.error);
  check('startBg 立刻就有日志文件（起完即 tail 不该 ENOENT）', fs.existsSync(r.logPath), r.logPath);

  const sawRunning = await waitFor(() => { const m = readJob(dir, r.jobId); return m.found && m.state === 'running' ? m : null; }, 5000, 20);
  check('跑的过程中 readJob 认得出 running（不是「不存在」）', !!sawRunning, sawRunning ? 'running' : '没抓到 running 窗口');

  const logText = await waitFor(() => { const t = fs.readFileSync(r.logPath, 'utf8'); return t.includes('fake atwo 起来了') ? t : null; });
  check('startBg 起的任务日志真的出现了子进程输出', !!logText, '日志未出现');

  const done = await waitFor(() => { const m = readJob(dir, r.jobId); return m.found && m.endedAt ? m : null; });
  check('任务结束后 meta 可读（endedAt 落盘）', !!done, 'meta 一直没有 endedAt');
  check('meta 记下退出码与成败', done && done.code === 0 && done.ok === true, done && ('code=' + done.code + ' ok=' + done.ok));
  check('meta 从 --json 里取到 verb 与 data', done && done.verb === 'fake' && fs.readFileSync(r.metaPath, 'utf8').includes('"ran": true'), done && done.verb);
  check('跑完的任务排到 listJobs 第一位', listJobs(dir, 5)[0].jobId === r.jobId, listJobs(dir, 5)[0] && listJobs(dir, 5)[0].jobId);
}

// ─────────── ④ 失败路径也必须有 meta（插件层历史上就是这里丢任务） ───────────
{
  const dir = fakeRepo(); // 故意不放 atwo.mjs：runner 起来后子进程会失败
  const r = await startBg({ mgDir: dir, verb: 'fake', args: [] });
  const bad = await waitFor(() => { const m = readJob(dir, r.jobId); return m.found && m.endedAt ? m : null; });
  check('子进程失败时 meta 仍然落盘', !!bad, '失败任务的 meta 没出现');
  check('失败 meta 明确标 ok:false', bad && bad.ok === false, bad && ('ok=' + bad.ok + ' state=' + bad.state));
  check('失败 meta 带着真实退出码（不是永远 null）', bad && bad.code !== undefined && bad.code !== 0, bad && ('code=' + bad.code));
  check('失败任务的日志不是空的（失败原因看得见）', bad && bad.logBytes > 0, bad && bad.logBytes);
}

for (const d of roots) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* 临时目录删不掉不算测试失败 */ } }

let pass = 0; let fail = 0;
for (const x of results) {
  if (x.ok) { pass++; console.log('  ✓ ' + x.name); }
  else { fail++; console.log('  ✗ ' + x.name + (x.detail ? '  → ' + x.detail : '')); }
}
console.log('\n通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail === 0 ? 0 : 1);
