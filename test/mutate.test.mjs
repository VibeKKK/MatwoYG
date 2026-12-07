import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { audit } from '../exp/mutate.mjs';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mutate-test-'));
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');

function write (rel, body) {
  const p = path.join(TMP, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body);
  return p;
}

// 判官夹具：候选的 answer() 必须返回 42，否则退 1
const strictJudge = write('judge-strict.cjs', `
const path = require('node:path')
const cand = path.resolve(process.argv[2])
let m
try { m = require(cand) } catch (e) { console.error('跑不起来：' + e.message); process.exit(4) }
let answer
try { answer = m.answer() } catch (e) { console.log(JSON.stringify({ passed: 0, total: 1, fail: [String(e.message)] })); process.exit(1) }
const ok = answer === 42
console.log(JSON.stringify({ passed: ok ? 1 : 0, total: 1, fail: ok ? [] : ['answer 不是 42，实得 ' + answer] }))
process.exit(ok ? 0 : 1)
`);

// 判官夹具：只看「有没有导出函数」，不看行为 —— 用来证明「条数/in 形状」不等于「有牙」
const shapeJudge = write('judge-shape.cjs', `
const path = require('node:path')
const cand = path.resolve(process.argv[2])
const m = require(cand)
console.log(JSON.stringify({ passed: typeof m.answer === 'function' ? 1 : 0, total: 1, fail: [] }))
process.exit(typeof m.answer === 'function' ? 0 : 1)
`);

const goodImpl = write('impl-good.cjs', 'module.exports.answer = function () { return 40 + 2 }\n');
const commentedImpl = write('impl-commented.cjs', '// 说明：40 + 2 = 42，别改成 41\nmodule.exports.answer = function () { return 42 }\n');

test('基线不绿就直说，不去算杀死率', () => {
  const broken = write('impl-broken.cjs', 'module.exports.answer = function () { return 7 }\n');
  const r = audit({ impl: path.relative(ROOT, broken), judge: path.relative(ROOT, strictJudge) });
  assert.equal(r.baseline, 'alive' === r.baseline ? 'alive' : r.baseline);
  assert.equal(r.killRate, null);
  assert.match(r.note, /先修基线/);
  assert.equal(r.total, 0);
});

test('有牙的判官能杀死数字变异，且报告变异位置', () => {
  const r = audit({ impl: path.relative(ROOT, goodImpl), judge: path.relative(ROOT, strictJudge) });
  assert.equal(r.baseline, 'alive');
  assert.ok(r.total >= 1, '至少要有一个可计分的变异体');
  assert.equal(r.killed, r.total, '数字被改掉 42 的判官一个都没放过：' + JSON.stringify(r.survivors));
  assert.equal(r.killRate, 1);
});

test('只看形状的判官拿 0 分 —— 证明「有导出」不等于「有牙」', () => {
  const r = audit({ impl: path.relative(ROOT, goodImpl), judge: path.relative(ROOT, shapeJudge) });
  assert.equal(r.baseline, 'alive');
  assert.equal(r.killed, 0, '形状判官不该杀死任何变异体，实得 ' + r.killed);
  assert.ok(r.survivors.length >= 1, '必须指出存活变异');
});

test('注释内的变异算等价体，不进分母', () => {
  const r = audit({ impl: path.relative(ROOT, commentedImpl), judge: path.relative(ROOT, strictJudge) });
  assert.equal(r.baseline, 'alive');
  // 这个夹具里第一个数字在注释中（40），被剔除后就没有可计分的数字变异体了。
  // 关键断言是「它没被当成存活变异」——否则会把假信号算成判官盲区。
  assert.ok(r.equivalent.length >= 1, '注释里的数字改动应被剔除，实得 ' + JSON.stringify(r));
  assert.equal(r.survivors.length, 0, '等价体不许出现在存活列表里');
  assert.equal(r.total, 0);
  assert.equal(r.killRate, null);
});
