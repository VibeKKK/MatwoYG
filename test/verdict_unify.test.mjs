// 两套判定摊成同一个形状（2026-12-07，用户「可以全部实现」③）
// 盯死三件事：①「判不了」不许被算成「不过」 ②两边映射到同一 schema ③冲突时不许挑一边当结论
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { unify, reconcile, STATE, VERDICT_CONTRACT } from '../lib/verdict-unify.mjs';
import { VALUE, check } from '../lib/consistency.mjs';
import { checkText } from '../owta/lib/fold-check.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);
let pass = 0;
const t = (name, fn) => { try { fn(); pass += 1; console.log('  ok  ' + name); } catch (e) { console.log('  FAIL ' + name + ' :: ' + e.message); process.exitCode = 1; } };
const line8 = () => fs.readFileSync(path.join(root, 'lib/genes.mjs'), 'utf8').split('\n')[7];

t('fold → 统一 schema：全过 pass、有核不过 fail、没有折叠行 unknown', () => {
  const ok = unify({ contract: 'atwo-fold/1', total: 3, passed: 3, failed: 0, passRate: 1, verdict: 'PASS' });
  assert.strictEqual(ok.contract, VERDICT_CONTRACT);
  assert.strictEqual(ok.state, STATE.PASS);
  assert.strictEqual(ok.checks, 3);
  const bad = unify({ contract: 'atwo-fold/1', total: 3, passed: 2, failed: 1, passRate: 0.6667, verdict: 'REVISE' });
  assert.strictEqual(bad.state, STATE.FAIL);
  const none = unify({ contract: 'atwo-fold/1', total: 0, passed: 0, failed: 0, passRate: 0, verdict: 'NOFOLD' });
  assert.strictEqual(none.state, STATE.UNKNOWN, '没有可核引用被判成了过或不过');
  assert.strictEqual(none.rate, null, '判不了时不该给出比率');
  assert.strictEqual(none.decided, false);
});

t('consistency → 统一 schema：value 0 是判不了，不是不过', () => {
  const rows = (a, b) => [{ action: 'read', path: a }, { action: 'write', path: b }];
  const good = check({ claim: '我读了 lib/genes.mjs 并写了 lib/verdict-unify.mjs', ledger: rows('lib/genes.mjs', 'lib/verdict-unify.mjs') });
  const u1 = unify({ ...good, contract: 'atwo-consistency/1' });
  assert.strictEqual(u1.source, 'consistency');
  const vague = check({ claim: '今天天气不错，我心情很好。', ledger: rows('a.mjs', 'b.mjs') });
  const u2 = unify({ ...vague, contract: 'atwo-consistency/1' });
  assert.strictEqual(u2.state, STATE.UNKNOWN, '全是感想的自述被判成了过或不过');
  assert.strictEqual(VALUE.UNVERIFIABLE, 0);
});

t('不认识的判定不许冒充结论', () => {
  const u = unify({ contract: 'some-new-judge/9', ok: true });
  assert.strictEqual(u.state, STATE.UNKNOWN);
  assert.ok(u.why.includes('还没有统一映射'));
});

t('冲突不挑边：两边不一致 → 判不了，并说出分歧', () => {
  const a = unify({ contract: 'atwo-fold/1', total: 2, passed: 2, failed: 0, passRate: 1, verdict: 'PASS' });
  const b = unify({ contract: 'atwo-consistency/1', value: VALUE.INCONSISTENT, checked: 2, verdict: '不一致' });
  const r = reconcile(a, b);
  assert.strictEqual(r.state, STATE.UNKNOWN);
  assert.ok(r.why.includes('冲突'), '冲突没被说出来：' + r.why);
  assert.strictEqual(reconcile(a, null).state, STATE.UNKNOWN);
  assert.strictEqual(reconcile(a, a).state, STATE.PASS);
});

t('owta 借到 atwo 的核验：跨目录 import 真能跑，且三态分开', () => {
  const wrong = 'x lib/genes.mjs:8 —— `这一行原文根本不是这样`';
  assert.strictEqual(checkText(root, wrong).state, STATE.FAIL, '故意写错片段应当判不过（阳性对照）');
  const good = 'x lib/genes.mjs:8 —— `' + line8() + '`';
  const g = checkText(root, good);
  assert.strictEqual(g.state, STATE.PASS, '照抄原文应当判过：' + g.why);
  const none = checkText(root, '我今天感觉良好。');
  assert.strictEqual(none.state, STATE.UNKNOWN);
  assert.strictEqual(none.checks, 0);
});

console.log(pass + ' pass, ' + (process.exitCode ? 'some FAIL' : '0 fail'));