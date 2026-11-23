import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractIssues, classify, record, recall, renderBlock } from '../lib/blindspots.mjs';

let pass = 0, fail = 0;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'blindspots-'));
const F = path.join(tmp, 'b.json');

async function it(name, fn) {
  try { await fn(); pass++; }
  catch (e) { fail++; console.log('  FAIL ' + name + ' :: ' + e.message); }
}

const REV = [
  '**1. 循环上界 <= 导致越界**',
  '- 在哪：第 5 行',
  '- 怎么改：改成 i < len',
  '**2. null < 60 恒为真，缺考被算不及格**',
  '**3. sum += s 遇字符串污染**',
  'VERDICT: REVISE',
].join('\n');

await it('空账本 recall 返回空数组', () => assert.deepStrictEqual(recall('trae', { file: F }), []));
await it('空账本 renderBlock 返回空串', () => assert.strictEqual(renderBlock('trae', { file: F }), ''));
await it('子项不算独立问题', () => {
  const r = extractIssues(REV);
  assert.strictEqual(r.length, 3, 'got ' + r.length);
  assert.ok(!r.some((x) => /在哪|怎么改/.test(x.text)));
});
await it('三类问题各归各位', () => {
  assert.deepStrictEqual(extractIssues(REV).map((x) => x.category), ['boundary', 'null', 'type']);
});
await it('classify 取第一个命中', () => {
  assert.strictEqual(classify('循环上界越界同时 null 空值').id, 'boundary');
});
await it('record 后 recall', () => {
  record({ agent: 'trae', reviewText: REV, file: F }, { file: F });
  record({ agent: 'trae', reviewText: '**1. 又一次越界**', file: F }, { file: F });
  const r = recall('trae', { file: F });
  assert.strictEqual(r[0].id, 'boundary');
  assert.strictEqual(r[0].count, 2);
});
await it('例子最多 3 条', () => {
  for (let i = 0; i < 6; i++) record({ agent: 'trae', reviewText: '**1. 越界 ' + i + '**', file: F }, { file: F });
  assert.ok(recall('trae', { file: F })[0].examples.length <= 3);
});
await it('不污染其他通道', () => assert.deepStrictEqual(recall('workbuddy', { file: F }), []));
await it('renderBlock 内容', () => {
  const b = renderBlock('trae', { file: F });
  for (const s of ['边界与越界', '被挑出', '自查', '不是任务要求']) assert.ok(b.includes(s), 'missing ' + s);
});
await it('limit 生效', () => {
  const b = renderBlock('trae', { file: F, limit: 1 });
  assert.strictEqual((b.match(/^- /gm) || []).length, 1);
});
await it('落盘可读回', () => {
  const d = JSON.parse(fs.readFileSync(F, 'utf8'));
  assert.ok(d.agents.trae.counts.boundary >= 2);
  assert.ok(d.updatedAt);
});
await it('其他类不记账', () => {
  const G = path.join(tmp, 'g.json');
  record({ agent: 'x', reviewText: '**1. 这件事我觉得可以再想想**', file: G }, { file: G });
  assert.deepStrictEqual(recall('x', { file: G }), []);
});
await it('无编号项不记', () => {
  const H = path.join(tmp, 'h.json');
  record({ agent: 'y', reviewText: '整体不错，通过。VERDICT: ACCEPT', file: H }, { file: H });
  assert.deepStrictEqual(recall('y', { file: H }), []);
});

console.log(pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
