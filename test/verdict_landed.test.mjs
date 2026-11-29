// 机读裁定必须落在磁盘上：没有它，适配层只能说 unknown，而 unknown 会变成遮羞布。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { atwoAdapter } from '../lib/adapter.mjs';

// 造一个 atwo 批次目录：child + MERGED，可选 VERDICT.json。
function batch(verdict) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verdict-'));
  fs.writeFileSync(path.join(dir, 'child-1.md'), 'ANSWER: x' + String.fromCharCode(10));
  fs.writeFileSync(path.join(dir, 'child-2.md'), 'ANSWER: y' + String.fromCharCode(10));
  fs.writeFileSync(path.join(dir, 'MERGED.md'), '# merged' + String.fromCharCode(10));
  if (verdict !== undefined) fs.writeFileSync(path.join(dir, 'VERDICT.json'), typeof verdict === 'string' ? verdict : JSON.stringify(verdict));
  return dir;
}
const V = { contract: 'atwo-verdict/1', state: 'REVISE', counts: { PASS: 1, REVISE: 1 }, units: [{ id: 'child-1', verdict: 'PASS', blockedBy: null, why: 'ok' }, { id: 'child-2', verdict: 'REVISE', blockedBy: 'pregate', why: '缺行号' }] };

test('有 VERDICT.json → judged=true，且每个单元的 outcome 是真票', () => {
  const r = atwoAdapter().ingest(batch(V));
  assert.equal(r.judged, true);
  assert.equal(r.verdictState, 'REVISE');
  assert.deepEqual(r.units.map((u) => u.outcome), ['PASS', 'REVISE']);
  assert.ok(!r.gaps.some((g) => /stdout/.test(g)), '有裁定之后不该再报「只在那次 json 的 stdout 里」');
});

test('没有 VERDICT.json → judged=false，outcome 只能是 unknown', () => {
  const r = atwoAdapter().ingest(batch());
  assert.equal(r.judged, false);
  assert.deepEqual(r.units.map((u) => u.outcome), ['unknown', 'unknown']);
  assert.ok(r.gaps.some((g) => /没落盘/.test(g)));
});

test('契约不对或 json 坏 → 不认，并且说清楚为什么', () => {
  const wrong = atwoAdapter().ingest(batch({ contract: 'something-else/1', units: [{ id: 'child-1', verdict: 'PASS' }] }));
  assert.equal(wrong.judged, false);
  assert.ok(wrong.gaps.some((g) => /契约不是 atwo-verdict\/1/.test(g)));
  const bad = atwoAdapter().ingest(batch('{ not json'));
  assert.equal(bad.judged, false);
  assert.ok(bad.gaps.some((g) => /解析失败/.test(g)));
});

test('REVISE 也算「有裁定」—— judged 回答的是「能不能被申诉」，不是「好不好」', () => {
  const r = atwoAdapter().ingest(batch(V));
  assert.equal(r.ok, true, '产物齐就算成形，与裁定好坏无关');
  assert.equal(r.judged, true, '结论是 REVISE 但它是可核的裁定');
  assert.equal(r.verdictCounts.REVISE, 1);
});

test('源码守卫：fanout 落盘 VERDICT.json，且 note 明说 unreviewed 不是通过', () => {
  const s = fs.readFileSync(new URL('../lib/fanout-run.mjs', import.meta.url), 'utf8');
  assert.ok(/atwo-verdict\/1/.test(s), '契约 id 要在 fanout 里');
  assert.ok(/VERDICT\.json/.test(s), '要真的写这个文件名');
  assert.ok(/unreviewed 表示没人给票，不是通过/.test(s), 'note 必须把这一步说死，否则读的人会当成绿灯');
});
