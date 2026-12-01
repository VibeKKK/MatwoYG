// mg status 是产品的第一屏 —— 它错了，用户看到的「现在什么状态」就是错的。
// 所以这里不测真仓库（那会随仓库状态变红，正是 accept_targets 断言「九步全绿」踩过的坑），
// 而是每次造一个假仓库，把四种账本各放一份最小样本，断言解析结果。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOL = path.join(HERE, '..', 'tools', 'mg-status.mjs');

const results = [];
function test(name, fn) {
  try { fn(); results.push({ name, ok: true }); }
  catch (e) { results.push({ name, ok: false, err: String((e && e.message) || e) }); }
}

function makeRepo() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mg-status-'));
  const put = (rel, text) => {
    const p = path.join(d, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text, 'utf8');
    return p;
  };
  put('.atw/gate.log', [
    '闸门 ✓ 9 绿 / 2 跳过（没验） · 12345ms',
    '  ✓ closure       9000ms  120 个文件全部在',
    '  – tests            0ms  --no-tests',
    '  – accept           0ms  没指定文件',
    '可以提交了（但有 2 步没验：tests、accept）',
    '',
  ].join('\n'));
  put('rebellion/.rebel/attacks.jsonl', [
    JSON.stringify({ at: '2026-11-29T10:00:00.000Z', id: 'a-1', target: 'owta', verdict: 'hole', evidence: '洞一', ms: 10 }),
    JSON.stringify({ at: '2026-11-29T10:00:01.000Z', id: 'a-2', target: 'owta', verdict: 'held', evidence: '顶住', ms: 20 }),
    // 同一 id 的旧记录：账本是追加式的，现状只能看最后一次
    JSON.stringify({ at: '2026-11-29T10:00:02.000Z', id: 'a-1', target: 'owta', verdict: 'held', evidence: '后来修好了', ms: 30 }),
    '',
  ].join('\n'));
  put('owta/CHRONICLE.md', [
    '# 世界编年史 · 总索引',
    '',
    '| 时间 | 题目 | 起点 → 终点 | 达到需求 | 代/份 | 档案 |',
    '|---|---|---|---|---|---|',
    '| 2026-11-19T16-14-22 | 写一个 ES module | 75.0% → 75.0% | 否 | 1/2 | `a.md` |',
    '| 2026-11-28T04-53-47 | 实现 lib/alert.mjs | 0.0% → 100.0% | 是 | 2/4 | `b.md` |',
    '',
  ].join('\n'));
  fs.mkdirSync(path.join(d, '.atw', 'fanout'), { recursive: true });
  fs.mkdirSync(path.join(d, '.atw', 'inbox'), { recursive: true });
  fs.mkdirSync(path.join(d, 'collab', 'mailbox'), { recursive: true });
  return d;
}

const runJson = (root) => JSON.parse(execFileSync(process.execPath, [TOOL, '--json', '--root', root], { encoding: 'utf8' }));
const runText = (root) => execFileSync(process.execPath, [TOOL, '--root', root], { encoding: 'utf8' });

test('--json 字段齐，且全是造出来的数据（不读真仓库）', () => {
  const r = runJson(makeRepo());
  for (const k of ['at', 'gate', 'rebel', 'owta', 'pile', 'todo']) assert.ok(k in r, '缺字段 ' + k);
  assert.equal(r.gate.state, 'green');
  assert.equal(r.gate.green, 9);
  assert.equal(r.gate.skip, 2);
  assert.equal(r.owta.runs, 2);
  assert.equal(r.owta.reached, '是');
});

test('现状只认每条弹药的最后一次判定（历史累计不算）', () => {
  const r = runJson(makeRepo());
  assert.equal(r.rebel.ammo, 2);
  assert.equal(r.rebel.open, 0, 'a-1 最后一次是 held，不该还算开着');
  assert.equal(r.rebel.heldNow, 2);
});

test('闸门红时 todo 指向那一步', () => {
  const d = makeRepo();
  fs.writeFileSync(path.join(d, '.atw', 'gate.log'), [
    '闸门 ✗ 8 绿 / 1 红 · 20000ms',
    '  ✗ tests        15000ms  fanout_follow.test.mjs 退出码 1',
    '',
  ].join('\n'), 'utf8');
  const r = runJson(d);
  assert.equal(r.gate.state, 'red');
  assert.equal(r.gate.reds.length, 1);
  assert.ok(r.todo.some((t) => t.includes('tests')), 'todo 应该提 tests');
});

test('账本全缺时不抛错，四行都写「没有」', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mg-status-empty-'));
  const r = runJson(d);
  assert.equal(r.gate.state, 'none');
  assert.equal(r.rebel.state, 'none');
  assert.equal(r.owta.state, 'none');
  assert.ok(Array.isArray(r.todo));
});

test('人看的输出包含三家 + 堆积，且退出码 0', () => {
  const text = runText(makeRepo());
  for (const k of ['atwo', 'owta', 'rebellion', '堆积']) assert.ok(text.includes(k), '缺 ' + k);
  assert.ok(text.startsWith('MG 状态 · '), '第一行应是标题');
});

test('--help 不读账本、直接返回', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mg-status-help-'));
  const out = execFileSync(process.execPath, [TOOL, '--help', '--root', d], { encoding: 'utf8' });
  assert.ok(out.includes('mg status'));
});

const bad = results.filter((r) => !r.ok);
for (const r of results) console.log((r.ok ? '  ✓ ' : '  ✗ ') + r.name + (r.ok ? '' : '\n      ' + r.err));
console.log('');
console.log(bad.length ? `  ✗ ${bad.length} 条没过（共 ${results.length}）` : `  ✓ 全部通过（${results.length} 条）`);
process.exit(bad.length ? 1 : 0);
