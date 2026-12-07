import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { scanJudgeSources } from '../lib/oracle-density.mjs';

const tmpRepo = ({ mines }) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jssrc-'));
  for (const [id, files] of Object.entries(mines)) {
    const dir = path.join(root, 'dispatch', 'mines', id);
    fs.mkdirSync(dir, { recursive: true });
    for (const [rel, body] of Object.entries(files)) {
      const p = path.join(dir, rel);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, body);
    }
  }
  return root;
};

// 2026-12-05：外部占比这个数只有在自造判官被机器排除时才有意义。
// 以前靠我写字记得标 source:'self'，忘标就等于自己给自己发证书。
test('只有 upstream 的矿算外部证据，例数来自上游测试断言', () => {
  const root = tmpRepo({
    mines: {
      pure: { 'upstream/test.js': 'assert.equal(1,1)\nassert.equal(2,2)\nassert.ok(3)\n' },
    },
  });
  const s = scanJudgeSources(root);
  assert.equal(s.external.mines.length, 1);
  assert.equal(s.external.cases, 3);
  assert.equal(s.self.cases, 0);
});

test('只有 drive 的矿算自造，例数来自 check( 与 ok( 两种写法', () => {
  const root = tmpRepo({
    mines: {
      selfMade: { 'drive.cjs': 'check("a", () => true)\n  ok("b", true)\ncheck("c", () => true)\n' },
    },
  });
  const s = scanJudgeSources(root);
  assert.equal(s.self.mines.length, 1);
  assert.equal(s.self.cases, 3);
  assert.equal(s.external.cases, 0);
});

test('两者都有的矿是混合：两条轴各自计数，自造部分不许被洗成外部', () => {
  const root = tmpRepo({
    mines: {
      mixed: {
        'upstream/test.js': 'assert.equal(1,1)\n',
        'drive.cjs': 'check("x", () => true)\ncheck("y", () => true)\n',
      },
    },
  });
  const s = scanJudgeSources(root);
  assert.equal(s.mixed.length, 1);
  assert.equal(s.external.cases, 1);
  assert.equal(s.self.cases, 2);
});

test('既无 upstream 也无 drive 的矿进 none，不猜它的来源', () => {
  const root = tmpRepo({ mines: { empty: { 'README.md': '# 什么都没\n' } } });
  const s = scanJudgeSources(root);
  assert.deepEqual(s.none, ['empty']);
  assert.equal(s.external.cases + s.self.cases, 0);
});

test('真实仓库：redirecthandler 必须是自造（无 upstream）', () => {
  const real = path.resolve(import.meta.dirname, '..');
  const s = scanJudgeSources(real);
  const ids = s.self.mines.map((m) => m.id);
  assert.ok(ids.includes('redirecthandler'), `自造矿里应有 redirecthandler，实得 ${JSON.stringify(ids)}`);
  assert.ok(!s.external.mines.some((m) => m.id === 'redirecthandler'));
  assert.ok(!s.mixed.some((m) => m.id === 'redirecthandler' && m.upstream > 0));
});


// 2026-12-07：条数多不等于有牙。变异审计的读数必须进报表，
// 而且「没测过」要和「测过但 0 分」分开 —— 前者是未知，后者是已知的弱。
test('mutation 汇总只数测过的矿：没 killRate 的不进分母', () => {
  const root = tmpRepo({
    mines: {
      good: { 'drive.cjs': 'ok("a", true)\n', 'gradient.json': '{"mutation":{"killRate":1,"killed":3,"counted":3}}' },
      weak: { 'drive.cjs': 'ok("a", true)\n', 'gradient.json': '{"mutation":{"killRate":0,"killed":0,"counted":2,"survivors":["bool-flip@L28"]}}' },
      unmeasured: { 'drive.cjs': 'ok("a", true)\n', 'gradient.json': '{}' },
    },
  });
  const s = scanJudgeSources(root);
  assert.equal(s.mutation.measured, 2);
  assert.equal(s.mutation.cases, 5);
  assert.equal(s.mutation.killed, 3);
  assert.equal(s.mutation.withSurvivors, 1);
  assert.equal(s.mutation.worst.id, 'weak');
});
