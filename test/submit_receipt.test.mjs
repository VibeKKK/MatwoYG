// submit 回执：交付并验收。测的不是「收没收下」，是「为什么不收」有没有说清楚。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { submit, formatReceipt, SUBMIT_CONTRACT } from '../lib/adapter.mjs';

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

// 造一个最小的 owta 世界：账本 + 出货口清单。entries 决定回执的档位。
function world(entries) {
  const root = tmp('submit-owta-');
  fs.mkdirSync(path.join(root, 'o', 'ledger'), { recursive: true });
  fs.writeFileSync(path.join(root, 'o', 'ledger', 'history.log'), JSON.stringify({ round: 1, by: 'a1', action: 'write', path: 'land/l1/a.md' }) + String.fromCharCode(10));
  fs.mkdirSync(path.join(root, 'out'), { recursive: true });
  fs.writeFileSync(path.join(root, 'out', 'MANIFEST.json'), JSON.stringify({ v: 'owta-harvest/1', round: 1, entries }));
  return root;
}

test('一份产物都没有 → 退回，理由点名「没有产物」', () => {
  const root = world([]);
  const rc = submit(root);
  assert.equal(rc.verdict, 'rejected');
  assert.equal(rc.contract, SUBMIT_CONTRACT);
  assert.ok(rc.reasons.some((x) => x.code === 'no-products'));
  assert.equal(rc.counted.products, 0);
});

test('有产物但没人用过 → 收下有保留（不是「差不多可以了」）', () => {
  const root = world([{ path: 'land/l1/a.md', by: 'a1', bytes: 30, refs: 0, refsOk: 0, refsBad: [], reusedBy: [], useful: false }]);
  const rc = submit(root);
  assert.equal(rc.verdict, 'partial');
  assert.equal(rc.counted.products, 1);
  assert.equal(rc.counted.useful, 0);
  assert.ok(rc.reasons.some((x) => x.code === 'nobody-used-it'));
  assert.ok(/有货但没人用/.test(rc.note));
});

test('有用 >= 1 → 收下，不再列「没人用」', () => {
  const root = world([{ path: 'land/l1/a.md', by: 'a1', bytes: 30, refs: 2, refsOk: 2, refsBad: [], reusedBy: ['a2'], useful: true }]);
  const rc = submit(root);
  assert.equal(rc.verdict, 'accepted');
  assert.equal(rc.counted.useful, 1);
  assert.ok(!rc.reasons.some((x) => x.code === 'nobody-used-it'));
});

test('每条不收都必须带 code 与 ask —— 只回一个 false 等于把问题推回去', () => {
  const root = world([{ path: 'land/l1/a.md', by: 'a1', bytes: 30, refs: 0, refsOk: 0, refsBad: [], reusedBy: [], useful: false }]);
  const rc = submit(root);
  assert.ok(rc.reasons.length >= 1);
  for (const x of rc.reasons) {
    assert.equal(typeof x.code, 'string');
    assert.ok(x.code.length > 0);
    assert.equal(typeof x.ask, 'string');
    assert.ok(x.ask.length > 6, 'ask 不能是一句空话：' + x.ask);
  }
});

test('回执照落盘（out/receipt.json）且是原子替换后留下的完整 json', () => {
  const root = world([{ path: 'land/l1/a.md', by: 'a1', bytes: 30, refs: 0, refsOk: 0, refsBad: [], reusedBy: [], useful: false }]);
  submit(root);
  const file = path.join(root, 'out', 'receipt.json');
  assert.ok(fs.existsSync(file));
  const back = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(back.contract, SUBMIT_CONTRACT);
  assert.equal(back.verdict, 'partial');
  assert.ok(!fs.existsSync(file + '.tmp'), '临时文件必须被 rename 掉，不能留在盘上');
});

test('认不出的目录：说认不出，不假装收下', () => {
  const d = tmp('submit-nothing-');
  const rc = submit(d);
  assert.equal(rc.verdict, 'rejected');
  assert.ok(rc.reasons.some((x) => x.code === 'unreadable'));
});

test('formatReceipt 三档各说自己的话，且带下一条', () => {
  const rejected = formatReceipt({ verdict: 'rejected', engine: 'owta', id: 'x1', counted: { products: 0, useful: 0, actions: 3 }, reasons: [{ code: 'no-products', ask: '给一条 path' }], next: '下一条：写一份产物', written: 'D:/x/receipt.json' });
  assert.ok(/退回/.test(rejected));
  assert.ok(/no-products/.test(rejected));
  assert.ok(/下一条/.test(rejected));
  const accepted = formatReceipt({ verdict: 'accepted', engine: 'owta', id: 'x2', counted: { products: 1, useful: 1, actions: 9 }, reasons: [], next: '下一条：写进凭证', written: null, writeError: 'EACCES' });
  assert.ok(/收下/.test(accepted));
  assert.ok(/写盘失败/.test(accepted));
});

test('源码守卫：submit 不改世界、不派活、不重跑', () => {
  const s = fs.readFileSync(new URL('../lib/adapter.mjs', import.meta.url), 'utf8');
  const i = s.indexOf('export function submit(');
  assert.ok(i > 0, 'submit 必须在本文件里');
  const body = s.slice(i, s.indexOf('export function formatReceipt('));
  assert.ok(!/spawn|execSync|child_process/.test(body), '提交不该派活');
  assert.ok(!/writeFileSync/.test(body.replace(/writeFileSync\(tmp/, '')), '除了写回执本身，不该往世界写任何东西');
  assert.ok(/renameSync/.test(body), '回执要原子替换');
});