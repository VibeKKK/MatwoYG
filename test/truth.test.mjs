import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import * as T from '../lib/truth.mjs';
import * as IO from '../lib/truth-cli.mjs';
import * as W from '../lib/witness.mjs';

// ── 立标：AI 不许立真值 ──
assert.match(T.validateTruth({ key: 'k1', claim: '一句像样的结论', check: 'true' }).reason, /只能由人立/);
assert.equal(T.validateTruth({ key: 'k1', claim: '一句像样的结论', check: 'true', by: 'human' }).ok, true);
assert.match(T.validateTruth({ key: 'k1', claim: '一句像样的结论', check: 'true', by: 'ai' }).reason, /只能由人立/);
assert.match(T.validateTruth({ key: 'a b', claim: '一句像样的结论', check: 'true', by: 'human' }).reason, /key/);
assert.match(T.validateTruth({ key: '在', claim: '一句像样的结论', check: 'true', by: 'human' }).reason, /key/);
assert.match(T.validateTruth({ key: 'k1', claim: '太短', check: 'true', by: 'human' }).reason, /claim|至少/);
assert.match(T.validateTruth({ key: 'k1', claim: '一句像样的结论', check: '', by: 'human' }).reason, /怎么验|check/);

// ── 判跑：命令说的算，不是立标人说的算 ──
assert.equal(T.judgeRun({ expect: '4950' }, { exitCode: 0, stdout: '4950' }).ok, true);
assert.match(T.judgeRun({ expect: '4950' }, { exitCode: 0, stdout: '4949' }).why, /4949/);
assert.match(T.judgeRun({ expect: '4950' }, { exitCode: 1, stdout: '4950' }).why, /exit 1/);
assert.match(T.judgeRun({ expect: '' }, { timedOut: true, exitCode: null, stdout: '' }).why, /超时/);
assert.equal(T.judgeRun({ expect: '' }, { exitCode: 0, stdout: '' }).ok, true, '没写 expect 就看命令自己成不成');

// ── 落盘：人立 + 外部跑，两种来源都进同一条链 ──
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'truth-'));
assert.equal(IO.add(dir, { key: 'math', claim: '1 到 99 求和等于 4950', check: 'node -e "console.log(4950)"', expect: '4950', by: 'human' }).ok, true);
assert.equal(IO.add(dir, { key: 'math', claim: '我要骗自己', check: 'true', by: 'ai' }).ok, false, 'AI 立不进');
const run = IO.runAll(dir);
assert.equal(run.results[0].ok, true, '命令确实跑通了');
assert.equal(IO.verifyChain(dir).ok, true, '链没断');
const who = IO.byWho(dir);
assert.equal(who.human, 1);
assert.equal(who.external, 1, '整条链第一次有不是自己说的证据');
const list = IO.truths(dir);
assert.equal(list.length, 1);
assert.equal(list[0].v.key, 'math');
assert.equal(list[0].last.ok, true, '最后一次跑通过了');

// 反向：立一条假标，跑出来必须不过
IO.add(dir, { key: 'lie', claim: '1 加 1 等于 3', check: 'node -e "console.log(2)"', expect: '3', by: 'human' });
const run2 = IO.runAll(dir, { only: 'lie' });
assert.equal(run2.results[0].ok, false);
assert.match(run2.results[0].why, /2/);
assert.equal(IO.truths(dir).find((x) => x.v.key === 'lie').last.ok, false);

// 链被改过 → runAll 拒写（先验链，断了就不写）
const cp = W.chainPath(dir);
const lines = fs.readFileSync(cp, 'utf8').trim().split(String.fromCharCode(10));
const obj = JSON.parse(lines[1]);
obj.v = { key: 'math', claim: '被改过的结论' };
lines[1] = JSON.stringify(obj);
fs.writeFileSync(cp, lines.join(String.fromCharCode(10)) + String.fromCharCode(10));
assert.equal(IO.verifyChain(dir).ok, false, '改过就验不过');
assert.equal(IO.runAll(dir).ok, false, '链断了就不许再写');
fs.rmSync(dir, { recursive: true, force: true });

// ── 源码守卫 ──
const src = fs.readFileSync(new URL('../lib/truth.mjs', import.meta.url), 'utf8');
const body = src.split(String.fromCharCode(10)).filter((l) => !l.trim().startsWith('//')).join(String.fromCharCode(10));
assert.equal(/from 'node:fs'|from 'node:child_process'/.test(body), false, 'truth.mjs 纯函数层不许碰盘/起进程');
assert.equal(/Math\.random/.test(body), false);

console.log('truth 全部通过');
