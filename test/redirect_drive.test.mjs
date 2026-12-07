import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const MINE = path.join(ROOT, 'dispatch', 'mines', 'redirecthandler');
const OUR = path.join(ROOT, 'exp', 'redirect', 'redirect-handler.cjs');

const runJudge = (cand) => {
  const r = spawnSync(process.execPath, [path.join(MINE, 'judge.cjs'), cand], { encoding: 'utf8' });
  const line = String(r.stdout || '').split(/\r?\n/).filter((l) => l.trim().startsWith('{')).pop();
  return { code: r.status, j: JSON.parse(line) };
};

test('我们的 redirect-handler 拿满分（22/22）', () => {
  const { code, j } = runJudge(OUR);
  assert.equal(j.passed, j.tests, `实得 ${j.passed}/${j.tests}：${JSON.stringify(j.failNames)}`);
  assert.equal(code, 0);
});

test('空壳必须 0 分 —— 判官不许放水', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-stub-'));
  const stub = path.join(dir, 'stub.cjs');
  fs.writeFileSync(stub, 'module.exports = class RedirectHandler {};\n');
  const { j } = runJudge(stub);
  assert.equal(j.passed, 0, `空壳居然拿了 ${j.passed} 分`);
  assert.equal(j.tests, 22);
});

test('判官跑不起来按全红记，不按满分兜底', () => {
  const { j } = runJudge(path.join(os.tmpdir(), 'definitely-not-here.cjs'));
  assert.equal(j.passed, 0);
  assert.ok(j.failed > 0);
});

test('这座矿的真值来源必须是 self，不许混进外部占比', () => {
  const g = JSON.parse(fs.readFileSync(path.join(MINE, 'gradient.json'), 'utf8'));
  assert.equal(g.source, 'self');
  assert.equal(g.upstreamTest, null);
  assert.equal(g.drive, 22);
  // 空壳现在有盘上文件（dispatch/mines/redirecthandler/stub.cjs），实测 1/22，
  // 那 1 分来自「到上限抛 MaxRedirectsError」在空壳上恰好抛错 —— 判官按名字记过，
  // 不是放水；这里钉住「远低于满分」而不是钉 0。
  assert.ok(g.stub <= 2, `空壳拿了 ${g.stub} 分，离满分（22）太近`);
});
