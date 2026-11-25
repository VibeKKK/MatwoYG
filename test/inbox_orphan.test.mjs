// 孤儿认领回收（2026-11-25）
//
// 真抓到的事故：18:26:42 用 `atwo offer` 投了一条 gate，同一分钟被计划任务认领，
// 然后把 .task.json 改名成 .claimed.json —— 之后没有结果、没进 done/ 也没进 failed/。
// 下一轮 drain 照着 listInbox（只认 *.task.json）宣布「收件箱是空的」。
// 任务凭空消失，而账上写着一切正常 —— 这是编制里最恶的一类 bug：不报错地丢活。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sweepOrphans, formatDrain, inboxDir, claimTask, listInbox, SUFFIX, CLAIM_STALE_MS } from '../lib/inbox.mjs';

let pass = 0, fail = 0;
const it = async (n, f) => { try { await f(); pass++; console.log('  ok  ' + n); } catch (e) { fail++; console.log('  FAIL ' + n + String.fromCharCode(10) + '       ' + (e && e.message)); } };

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-orphan-')); }
function seed(cwd, id, spec) {
  const dir = inboxDir(cwd);
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, id + SUFFIX);
  fs.writeFileSync(f, JSON.stringify(spec), 'utf8');
  return f;
}
function ageIt(file, ms) {
  const t = new Date(Date.now() - ms);
  fs.utimesSync(file, t, t);
}

await it('老的认领文件被拣回队列', () => {
  const cwd = tmp();
  const f = seed(cwd, 'a', { kind: 'gate' });
  const got = claimTask({ id: 'a', file: f, ok: true, spec: { kind: 'gate' } });
  assert.equal(got.ok, true);
  ageIt(got.file, CLAIM_STALE_MS + 60000);
  const out = sweepOrphans(cwd);
  assert.equal(out.length, 1);
  assert.equal(out[0].action, 'requeued');
  assert.ok(fs.existsSync(path.join(inboxDir(cwd), 'a' + SUFFIX)), '应该回到 *.task.json');
  assert.ok(!fs.existsSync(got.file));
});

await it('刚认领的（还在门槛内）不动 —— 它可能真在跑', () => {
  const cwd = tmp();
  const f = seed(cwd, 'b', { kind: 'gate' });
  const got = claimTask({ id: 'b', file: f, ok: true, spec: { kind: 'gate' } });
  const out = sweepOrphans(cwd);
  assert.equal(out.length, 1);
  assert.equal(out[0].action, 'in-flight');
  assert.ok(fs.existsSync(got.file), '不能被抢走');
});

await it('两手都有（原文件又出现）时不敢动，报 stuck', () => {
  const cwd = tmp();
  const f = seed(cwd, 'c', { kind: 'gate' });
  const got = claimTask({ id: 'c', file: f, ok: true, spec: { kind: 'gate' } });
  ageIt(got.file, CLAIM_STALE_MS + 60000);
  fs.writeFileSync(path.join(inboxDir(cwd), 'c' + SUFFIX), '{"kind":"gate"}', 'utf8');
  const out = sweepOrphans(cwd);
  assert.equal(out[0].action, 'stuck');
  assert.ok(fs.existsSync(got.file));
});

await it('没有收件箱目录时不崩、返回空', () => {
  const cwd = tmp();
  assert.deepEqual(sweepOrphans(cwd), []);
});

await it('formatDrain 把孤儿排在「收件箱是空的」之前', () => {
  const txt = formatDrain({ processed: [], skipped: [], orphans: [{ id: 'x', action: 'requeued', ageMs: 20 * 60000 }] });
  assert.ok(/x/.test(txt) && /放回队列/.test(txt), '应报出拣回的那一刻');
  assert.ok(!/^收件箱是空的/.test(txt), '有孤儿时不许只报空');
});

await it('formatDrain 只看见在飞任务时也不说「空」', () => {
  const txt = formatDrain({ processed: [], skipped: [], orphans: [{ id: 'y', action: 'in-flight', ageMs: 5000 }] });
  assert.ok(!/^收件箱是空的/.test(txt), 'in-flight 不该被静默');
});

await it('drainOnce 会先拣孤儿再列队（顺序是判据的一部分）', async () => {
  const src = fs.readFileSync(new URL('../lib/inbox.mjs', import.meta.url), 'utf8').replace(/\r\n/g, String.fromCharCode(10));
  const iSweep = src.indexOf('sweepOrphans(cwd');
  const iList = src.indexOf('const listed = listInbox(cwd);', src.indexOf('export async function drainOnce'));
  assert.ok(iSweep > 0 && iList > 0);
  assert.ok(iSweep < iList, '先拣后列 —— 反了就会出现「这轮空、下轮又冒出幽灵」');
});

await it('源码守卫：listInbox 只认 *.task.json，所以孤儿必须由 sweepOrphans 负责', () => {
  const src = fs.readFileSync(new URL('../lib/inbox.mjs', import.meta.url), 'utf8');
  assert.ok(/if \(!name\.endsWith\(SUFFIX\)\) continue;/.test(src));
  assert.ok(/CLAIMED_SUFFIX = '\.claimed\.json'/.test(src));
});

console.log('');
console.log(pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
