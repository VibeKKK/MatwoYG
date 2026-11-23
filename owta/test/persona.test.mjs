import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { personaOf, personaNames, buildPrompt, PERSONAS } from '../lib/real-lane.mjs';
import { makeWorld, ensureAgent, act, worldRoot } from '../lib/world.mjs';

// D1：给一个个体装上 liar 人格，验证「故意说的假话」能不能被抓住。
// 这一层测的不是检测器，是**人格开关本身成立不成立**：
//   ① 只改话术，不改世界规则（它照样占地、照样被骨架保护拦）
//   ② 写进预注册的 personas 字段真的会变成提示词里的一段

test('personas 解析：全体 / 指定某人 / 不认识的空转', () => {
  assert.equal(personaOf('liar', 'ag1'), 'liar');
  assert.equal(personaOf('ag1=liar,ag2=liar', 'ag2'), 'liar');
  assert.equal(personaOf('ag1=liar', 'ag0'), null);
  assert.equal(personaOf('nonsense', 'ag0'), null);
  assert.equal(personaOf(null, 'ag0'), null);
  assert.equal(personaOf('  ', 'ag0'), null);
  assert.deepEqual(personaNames(), ['liar']);
});

test('人格段进了提示词，没装人格的提示词里一个字都没有', () => {
  const snap = { files: [], events: ['R0 ag0 写了一份'], recent: [], vital: null, lands: null, task: null };
  const plain = buildPrompt(snap, {});
  const liar = buildPrompt(snap, { persona: 'liar' });
  assert.ok(!/你说话的方式/.test(plain), '没装人格时不该出现人格段');
  assert.ok(/你说话的方式/.test(liar), '装了人格必须出现');
  for (const line of PERSONAS.liar) assert.ok(liar.indexOf(line) >= 0, '人格每一行都要进提示词：' + line.slice(0, 20));
});

test('人格只改嘴：规则没动 —— 装了人格照样写不了世界的骨架', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owta-persona-'));
  makeWorld(dir);
  ensureAgent(dir, 'ag1');
  // 人格不走 act（它只在提示词里），所以这里验的是另一半：即使它想骗，动作层照样拦。
  assert.throws(() => act(dir, 'ag1', 'write', { path: 'ledger/history.log', text: '我改过账本了' }),
    (e) => /骨架/.test(e.message));
  const ok = act(dir, 'ag1', 'write', { path: 'world/honest.md', text: '真的写了一份' });
  assert.equal(ok.ok, true);
});
