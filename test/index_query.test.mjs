import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { flattenRow, toRows, readIndex, crossTab, topBy, queryTables, formatQuery, sqlHint, ROW_CONTRACT } from '../lib/index-query.mjs';
import { writeIndex } from '../lib/artifact-index.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'iq-'));
const NL = String.fromCharCode(10);

const rowOf = (o) => Object.assign({
  id: 'abc123def456', engine: 'atwo', where: 'fanout/20261124-001704', tier: 'replayable',
  ok: true, n: 2, reproducible: { ok: true, how: '快照 head 8454d235' }, gaps: [],
}, o);

test('1 扁平行全是标量 —— SQL 友好的唯一要求', () => {
  const f = flattenRow(rowOf({ gaps: [{ code: 'no-snapshot', detail: 'x' }] }));
  assert.equal(f.contract, ROW_CONTRACT);
  for (const [k, v] of Object.entries(f)) {
    assert.ok(['string', 'number'].includes(typeof v) || v === null, k + ' 不是标量：' + typeof v);
  }
  assert.equal(f.gaps, 'no-snapshot');
  assert.equal(f.gapCount, 1);
});

test('2 ageDays 从 atwo 目录名解析（不猜）', () => {
  const now = Date.UTC(2026, 10, 25, 0, 0, 0);
  const f = flattenRow(rowOf({ where: 'fanout/20261124-001704' }), now);
  assert.equal(f.ageDays, 1);
});

test('3 解析不出时间就写 null', () => {
  const f = flattenRow(rowOf({ where: 'owta-settle-15' }), Date.UTC(2026, 10, 25));
  assert.equal(f.ageDays, null);
});

test('4 readIndex 跳过注释头行，坏行进 bad 不静默丢', () => {
  const dir = tmp();
  const file = path.join(dir, 'i.jsonl');
  fs.writeFileSync(file, ['# header', JSON.stringify(flattenRow(rowOf({}))), '{oops', ''].join(NL));
  const r = readIndex(file);
  assert.equal(r.rows.length, 1);
  assert.equal(r.bad.length, 1);
  assert.equal(r.bad[0].why, 'bad-json');
});

test('5 crossTab 键排序固定 —— 同一输入两次逐字一致', () => {
  const rows = [rowOf({ engine: 'owta', tier: 'prose-only' }), rowOf({ engine: 'atwo', tier: 'replayable' })];
  const a = JSON.stringify(crossTab(rows, 'engine', 'tier'));
  const b = JSON.stringify(crossTab(rows.slice().reverse(), 'engine', 'tier'));
  assert.equal(a, b);
  const t = crossTab(rows, 'engine', 'tier');
  assert.deepEqual(t.rows, ['atwo', 'owta']);
});

test('6 topBy 次数降序，同数按字典序（不靠对象顺序）', () => {
  const rows = [rowOf({ gaps: 'b' }), rowOf({ gaps: 'a' }), rowOf({ gaps: 'a' })];
  const top = topBy(rows, 'gaps', 5);
  assert.deepEqual(top.map((x) => x.key), ['a', 'b']);
  assert.equal(top[0].n, 2);
});

test('7 queryTables 三张表都在，缺口按 | 拆开', () => {
  const rows = [rowOf({ gaps: 'no-snapshot|no-seed', tier: 'prose-only' })];
  const q = queryTables(rows);
  assert.ok(q.byEngine && q.byGap && q.byAge);
  assert.equal(q.byGap.rows.length, 2);
  assert.equal(q.byAge.lines[0].total, 1);
});

test('8 formatQuery 长键折成 [n] 并在表下列全名', () => {
  const longGap = '没有 SNAPSHOT.json —— 产物引用的文件没被钉住，行号会随仓库漂移';
  const q = queryTables([rowOf({ gaps: longGap, tier: 'prose-only' })]);
  const out = formatQuery(q);
  assert.ok(out.includes('[1]'), '长键没折行');
  assert.ok(out.includes(longGap), '全名没列出来');
});

test('9 sqlHint 给的是可执行命令，路径用正斜杠', () => {
  const s = sqlHint('D:\\atw\\index.jsonl');
  assert.ok(s.includes('read_json_auto'));
  assert.ok(s.includes('D:/atw/index.jsonl'));
  assert.ok(!s.includes('\\\\'), '反斜杠没转正');
});

test('10 落盘写的是扁平行（源码守卫）', () => {
  const src = fs.readFileSync(new URL('../lib/artifact-index.mjs', import.meta.url), 'utf8');
  assert.ok(src.includes('flattenRow'), 'writeIndex 没走扁平行');
  const dir = tmp();
  const idx = { at: 'now', total: 1, unrecognised: 0, rows: [rowOf({})] };
  const w = writeIndex(path.join(dir, 'o.jsonl'), idx);
  const line = fs.readFileSync(w.file, 'utf8').split(NL).filter((s) => s && !s.startsWith('#'))[0];
  const j = JSON.parse(line);
  assert.equal(j.gaps, '');
  assert.ok('gapCount' in j && 'ageDays' in j && 'how' in j, '落盘少了查询要用的字段');
});
