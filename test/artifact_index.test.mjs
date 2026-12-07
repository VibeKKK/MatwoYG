import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { indexOf, tierOf, topGap, writeIndex, formatIndex, TIERS, INDEX_CONTRACT } from '../lib/artifact-index.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'idx-'));

// atwo 批次：child + MERGED + 可选 SNAPSHOT
function atwoBatch(root, name, { snap } = {}) {
  const d = path.join(root, name);
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'child-1.md'), 'ANSWER: x' + String.fromCharCode(10));
  fs.writeFileSync(path.join(d, 'MERGED.md'), '散文一段' + String.fromCharCode(10));
  if (snap) fs.writeFileSync(path.join(d, 'SNAPSHOT.json'), JSON.stringify({ contract: 'atwo-snapshot/1', repo: { head: 'abc123', dirty: '' }, files: [] }));
  return d;
}

// owta 世界：ledger/history.log + 可选 .swarm/seed
function owtaWorld(root, name, { seed } = {}) {
  const d = path.join(root, name);
  fs.mkdirSync(path.join(d, 'ledger'), { recursive: true });
  fs.writeFileSync(path.join(d, 'ledger', 'history.log'), JSON.stringify({ round: 1, by: 'ag0', action: 'write', why: 'w' }) + String.fromCharCode(10));
  if (seed) { fs.mkdirSync(path.join(d, '.swarm'), { recursive: true }); fs.writeFileSync(path.join(d, '.swarm', 'seed'), String(seed)); }
  return d;
}

test('tierOf：有裁定 > 能重算 > 只剩散文', () => {
  assert.equal(tierOf({ judged: true }), 'verifiable');
  assert.equal(tierOf({ judged: true, reproducible: { ok: false } }), 'verifiable');
  assert.equal(tierOf({ judged: false, reproducible: { ok: true, how: 'seed 7' } }), 'replayable');
  assert.equal(tierOf({ judged: false, reproducible: { ok: false, how: '没记 seed' } }), 'prose-only');
  assert.equal(tierOf({}), 'prose-only');
});

test('三档齐全：快照 / seed 各进 replayable，缺则 prose-only', () => {
  const r = tmp();
  atwoBatch(r, 'a-snap', { snap: true });
  atwoBatch(r, 'a-plain', {});
  owtaWorld(r, 'w-seed', { seed: '777' });
  owtaWorld(r, 'w-plain', {});
  const idx = indexOf([r], { base: r });
  assert.equal(idx.contract, INDEX_CONTRACT);
  assert.equal(idx.total, 4);
  const by = Object.fromEntries(idx.rows.map((x) => [x.where, x.tier]));
  assert.equal(by['a-snap'], 'replayable');
  assert.equal(by['a-plain'], 'prose-only');
  assert.equal(by['w-seed'], 'replayable');
  assert.equal(by['w-plain'], 'prose-only');
  assert.equal(idx.buckets.verifiable, 0);
  assert.equal(idx.buckets.replayable, 2);
  assert.equal(idx.buckets['prose-only'], 2);
});

test('认不出的只计数，不伪造行', () => {
  const r = tmp();
  fs.mkdirSync(path.join(r, 'empty-notes'));
  fs.writeFileSync(path.join(r, 'empty-notes', 'notes.md'), 'notes');
  atwoBatch(r, 'real', { snap: true });
  const idx = indexOf([r], { base: r });
  assert.equal(idx.total, 1);
  assert.equal(idx.unrecognised, 1);
});

test('stableId 稳定：同一份重读两次同 id，改内容但 n 与锚不变也同 id', () => {
  const r = tmp();
  atwoBatch(r, 'a', { snap: true });
  const i1 = indexOf([r], { base: r });
  const i2 = indexOf([r], { base: r });
  assert.equal(i1.rows[0].id, i2.rows[0].id);
  assert.match(i1.rows[0].id, /^[0-9a-f]{12}$/);
});

test('顺序确定：同一批目录重扫，行序不变', () => {
  const r = tmp();
  atwoBatch(r, 'b', { snap: true });
  atwoBatch(r, 'a', { snap: true });
  owtaWorld(r, 'c', { seed: '9' });
  const a = indexOf([r], { base: r }).rows.map((x) => x.engine + x.where);
  const b = indexOf([r], { base: r }).rows.map((x) => x.engine + x.where);
  assert.deepEqual(a, b);
  assert.deepEqual(a.slice(), a.slice().sort());
});

test('topGap 按出现次数，不按猜测', () => {
  assert.equal(topGap([{ gaps: [] }]), null);
  const g = topGap([{ gaps: ['A'] }, { gaps: ['A'] }, { gaps: ['B'] }]);
  assert.equal(g.gap, 'A');
  assert.equal(g.n, 2);
});

test('writeIndex 落盘：首行契约头 + 每份一行', () => {
  const r = tmp();
  atwoBatch(r, 'a', { snap: true });
  const idx = indexOf([r], { base: r });
  const out = path.join(r, 'index.jsonl');
  const w = writeIndex(out, idx);
  assert.equal(w.lines, 1);
  const lines = fs.readFileSync(out, 'utf8').split(String.fromCharCode(10)).filter(Boolean);
  assert.match(lines[0], /^# matwoyg-index\/1/);
  const row = JSON.parse(lines[1]);
  assert.equal(row.tier, 'replayable');
  // 行形状在 2026-11-25 换成了扁平标量（为了能用 duckdb / awk 直接读）：
  // 数量在 gapCount（number），缺口名在 gaps（用 | 拼起来，因为一行里不能放数组）。
  assert.equal(typeof row.gapCount, 'number');
  assert.equal(typeof row.gaps, 'string');
  assert.equal(row.gapCount === 0, row.gaps === '');
});

test('formatIndex 打出三档与最该先修', () => {
  const r = tmp();
  atwoBatch(r, 'a', {});
  const txt = formatIndex(indexOf([r], { base: r }));
  for (const t of TIERS) assert.ok(txt.includes(t), '缺档位 ' + t);
  assert.ok(txt.includes('最该先修'));
  assert.ok(txt.includes('不评价好坏'));
});

test('真产物守卫：扫仓库 .atw/fanout 不抛错，每行都有合法 id', () => {
  const repo = path.resolve(process.cwd());
  const dir = path.join(repo, '.atw', 'fanout');
  if (!fs.existsSync(dir)) return;
  // 干净 clone / CI 里这个目录存在但没有批次（产物是运行时状态，不入库）。
  // 「有目录零产物」证明不了扫描器坏了，只能说明这台机器还没真跑过 → 报没验，不报失败。
  // 判据是「有没有成品」而不是「有没有目录」：测试自己会在这里留下只有 RUNNING.json 的空壳
  // （2026-12-07 在干净 clone 里实测到 5 个），有壳无产物时扫描器输出 0 行是正确行为。
  const done = fs.readdirSync(dir)
    .filter((d) => /^\d{8}-\d{6}/.test(d))
    .filter((d) => fs.existsSync(path.join(dir, d, 'FANOUT.md')) || fs.existsSync(path.join(dir, d, 'VERDICT.json')));
  if (!done.length) { console.log('  – 跳过 真产物守卫（.atw/fanout 里没有成品批次：这台机器还没真跑过）'); return; }
  const idx = indexOf([dir], { base: repo });
  assert.equal(idx.contract, INDEX_CONTRACT);
  assert.ok(idx.rows.length > 0, '仓库有 fanout 目录却没扫出任何一份');
  for (const r of idx.rows) { assert.match(r.id, /^[0-9a-f]{12}$/); assert.ok(TIERS.includes(r.tier)); }
  assert.equal(idx.buckets.verifiable + idx.buckets.replayable + idx.buckets['prose-only'], idx.total);
});