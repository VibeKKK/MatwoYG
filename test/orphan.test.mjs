import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

let n = 0; let bad = 0;
const t = async (name, fn) => { n += 1; try { await fn(); console.log('  ok ' + name); } catch (e) { bad += 1; console.log('  ✗ ' + name + ' —— ' + (e && e.message)); } };

const mkRepo = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-orphan-'));
  fs.mkdirSync(path.join(dir, 'memory'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.atw', 'fanout'), { recursive: true });
  return dir;
};
const row = (taskId, extra = {}) => Object.assign({
  id: 'x' + Math.random().toString(36).slice(2, 6), taskId, kind: 'fanout-child', lane: 'deepseek',
  startedAt: '2026-12-01T00:00:00.000Z', endedAt: '2026-12-01T00:00:04.000Z', usd: 0.01,
}, extra);
const writeLedger = (repo, rows) => {
  fs.writeFileSync(path.join(repo, 'memory', 'cost.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
};

await t('对上 / 孤儿 / 零时长 / 有目录没裁定 四类分开算', async () => {
  const O = await import('../lib/orphan.mjs');
  const repo = mkRepo();
  // 对上：目录 + FANOUT.md + VERDICT
  const mk = (name, files) => {
    const d = path.join(repo, '.atw', 'fanout', name);
    fs.mkdirSync(d, { recursive: true });
    for (const f of files) fs.writeFileSync(path.join(d, f), '{}', 'utf8');
  };
  mk('20261201-000000', ['FANOUT.md', 'VERDICT.json']);
  mk('20261201-000100', ['FANOUT.md']);                 // 有产物没裁定
  mk('20261201-000400', ['RUNNING.json']);              // 跑到一半被打断
  writeLedger(repo, [
    row('20261201-000000'),
    row('20261201-000100'),
    row('20261201-000400'),
    row('fanout-20261201000200'),                                          // 孤儿（真跑过时间）
    row('fanout-20261201000300', { endedAt: '2026-12-01T00:00:00.000Z' }),  // 孤儿（零时长）
  ]);
  const r = O.classifyOrphans(repo, { sinceDays: 30, now: Date.parse('2026-12-02T00:00:00Z') });
  assert.equal(r.ok, 1);
  assert.equal(r.noVerdict, 1);
  assert.equal(r.interrupted, 1, '目录在但没 FANOUT.md = 跑一半断掉，必须单列');
  assert.equal(r.orphan, 2);
  assert.equal(r.orphanReal, 1, '只有 endedAt>startedAt 的那条算真跑过');
  assert.equal(r.orphanZero, 1);
  assert.equal(r.judged, 5);
  assert.equal(r.missing, 3);
  assert.equal(r.rate, 0.6);
});

await t('合成批次不进分母（压测数据不能给真交付定罪）', async () => {
  const O = await import('../lib/orphan.mjs');
  const repo = mkRepo();
  const d0 = path.join(repo, '.atw', 'fanout', '20261201-000000');
  fs.mkdirSync(d0, { recursive: true });
  for (const f of ['FANOUT.md', 'VERDICT.json']) fs.writeFileSync(path.join(d0, f), '{}', 'utf8');
  writeLedger(repo, [
    row('20261201-000000'),
    row('fanout-20261201000500', { synthetic: true }),
    row('fanout-20261201000600', { synthetic: true }),
  ]);
  const r = O.classifyOrphans(repo, { sinceDays: 30, now: Date.parse('2026-12-02T00:00:00Z') });
  assert.equal(r.batches, 3);
  assert.equal(r.synthetic, 2);
  assert.equal(r.judged, 1, '分母只留该交付的批次');
  assert.equal(r.orphan, 0);
  assert.equal(r.rate, 0);
  const txt = O.formatOrphans(r);
  assert.ok(/合成批次 2/.test(txt), '文字版要说清有多少行没算进分母');
});

await t('taskId 不是批次号形态的不判孤儿，只能判「无法归因」', async () => {
  const O = await import('../lib/orphan.mjs');
  const repo = mkRepo();
  writeLedger(repo, [row('unknown'), row('my-adhoc-experiment')]);
  const r = O.classifyOrphans(repo, { sinceDays: 30, now: Date.parse('2026-12-02T00:00:00Z') });
  assert.equal(r.orphan, 0, '形态上映射不到目录的，不能算成「花了钱没交东西」');
  assert.equal(r.unattributed, 2);
  assert.equal(r.judged, 0);
  assert.ok(O.looksLikeBatchId('fanout-20261201010101'));
  assert.ok(O.looksLikeBatchId('20261201-010101'));
  assert.ok(!O.looksLikeBatchId('unknown'));
});

await t('非 fanout 动词本来就不写产物，不该算孤儿', async () => {
  const O = await import('../lib/orphan.mjs');
  const repo = mkRepo();
  writeLedger(repo, [
    row('20261201-000000', { kind: 'state' }),
    row('20261201-000001', { kind: 'review' }),
    row('20261201-000002', { kind: 'patch-child' }),
  ]);
  const r = O.classifyOrphans(repo, {});
  assert.equal(r.batches, 0);
  assert.equal(r.orphan, 0);
});

await t('ATWO_SYNTHETIC=1 时 appendCost 自动盖章，关掉就不盖', async () => {
  const C = await import('../lib/taskcost.mjs');
  const repo = mkRepo();
  process.env.ATWO_SYNTHETIC = '1';
  C.appendCost(repo, { lane: 'deepseek', kind: 'fanout-child', taskId: 'fanout-20261201000900', tokensIn: 10, tokensOut: 2, source: 'measured' });
  delete process.env.ATWO_SYNTHETIC;
  C.appendCost(repo, { lane: 'deepseek', kind: 'fanout-child', taskId: 'fanout-20261201000901', tokensIn: 10, tokensOut: 2, source: 'measured' });
  const rows = fs.readFileSync(path.join(repo, 'memory', 'cost.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(rows.length, 2);
  assert.equal(rows[0].synthetic, true, '开开关那行必须带 synthetic 章');
  assert.ok(!rows[1].synthetic, '没开开关不许乱盖章');
});

await t('fanout-cli 写完产物要就地验，缺文件退通道码（源码守卫）', async () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'lib', 'fanout-cli.mjs'), 'utf8');
  assert.ok(/const file = finishFanout\(res, dir\);/.test(src));
  const at = src.indexOf('const file = finishFanout(res, dir);');
  const after = src.slice(at, at + 2000);
  assert.ok(/artifactMissing/.test(after), '必须在 finishFanout 之后立刻验 FANOUT.md');
  assert.ok(/EXIT\.channel/.test(after), '缺产物必须以非 0 退出，不许静默成功');
});

console.log('\n' + (n - bad) + ' 通过 / ' + bad + ' 失败');
process.exit(bad ? 1 : 0);
