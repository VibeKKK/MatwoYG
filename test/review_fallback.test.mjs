// atwo review 的换人链 / 漏票补问 —— 全部离线，不花额度。
// 背景：review 专门排给 GUI 慢通道（默认 --timeout 300000），原先只有一个 ask + 一个 catch，
// 一条挂掉就整份没结论。fanout 侧 2026-11-28 已修，这两块逻辑在 review 这条路上一直是缺的。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readChildren, reviewDir, reviewTimeoutForLane, buildReviewCandidates } from '../lib/review-cli.mjs';
import { reviewTimeoutFor } from '../lib/fanout-run.mjs';

function mkDir(n) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-revfb-'));
  for (let i = 1; i <= n; i++) {
    fs.writeFileSync(path.join(d, 'child-' + i + '.md'), 'ANSWER: 第 ' + i + ' 份的答案\nEVIDENCE: lib/sandbox.mjs:12 —— 原文\n', 'utf8');
  }
  return d;
}
const votesJSON = (arr) => ({ text: JSON.stringify({ votes: arr }) });
const pass = (id) => ({ id, verdict: 'PASS' });

test('第一条通道抛错时换到下一条，票照样出，换人留痕', async () => {
  const d = mkDir(2);
  const calls = [];
  const ask = async () => { calls.push('codebuddy'); throw new Error('app-server 初始化被拒（os error 5）'); };
  const askFor = { trae: async () => { calls.push('trae'); return votesJSON([pass('child-1'), pass('child-2')]); } };
  const r = await reviewDir(d, { ask, lane: 'codebuddy', askFor, candidates: ['codebuddy', 'trae'], cwd: process.cwd(), task: '换人测试' });
  assert.equal(r.ok, true);
  assert.deepEqual(calls, ['codebuddy', 'trae']);
  assert.equal(r.lane, 'trae');
  assert.equal(r.llmCount, 2);
  assert.equal(r.reviewFallbacks.length, 1);
  assert.equal(r.reviewFallbacks[0].from, 'codebuddy');
  assert.equal(r.reviewFallbacks[0].to, 'trae');
  assert.match(r.reviewFallbacks[0].tried[0].why, /os error 5/);
  fs.rmSync(d, { recursive: true, force: true });
});

test('通道回 ok:false 带 err 也算失败（不许当成「父审没给票」）', async () => {
  const d = mkDir(1);
  const ask = async () => ({ ok: false, err: '端口没通', addedText: '' });
  const askFor = { workbuddy: async () => votesJSON([{ id: 'child-1', verdict: 'REVISE', reason: 'lib/sandbox.mjs:12 与原文不符' }]) };
  const r = await reviewDir(d, { ask, lane: 'trae', askFor, candidates: ['trae', 'workbuddy'], cwd: process.cwd(), task: 'x' });
  assert.equal(r.lane, 'workbuddy');
  assert.equal(r.llmCount, 1);
  assert.match(r.reviewFallbacks[0].tried[0].why, /端口没通/);
  fs.rmSync(d, { recursive: true, force: true });
});

test('换人链全失败：理由里必须列清试过谁、为什么', async () => {
  const d = mkDir(2);
  const ask = async () => { throw new Error('第一条超时'); };
  const askFor = { codebuddy: async () => ({ ok: false, err: '第二条回空' }) };
  const r = await reviewDir(d, { ask, lane: 'trae', askFor, candidates: ['trae', 'codebuddy'], cwd: process.cwd(), task: 'x' });
  assert.equal(r.llmCount, 0);
  assert.match(r.rawText, /换人链全部失败/);
  assert.match(r.rawText, /trae/);
  assert.match(r.rawText, /codebuddy/);
  assert.match(r.rawText, /第二条回空/);
  fs.rmSync(d, { recursive: true, force: true });
});

test('漏票补问一次：只补漏掉的那几份，补到的票替换占位票', async () => {
  const d = mkDir(2);
  const asked = [];
  let round = 0;
  const ask = async (prompt) => {
    round += 1;
    asked.push(round);
    if (round === 1) return votesJSON([pass('child-1')]);
    return votesJSON([{ id: 'child-2', verdict: 'REVISE', reason: 'lib/sandbox.mjs:12 编的行' }]);
  };
  const r = await reviewDir(d, { ask, lane: 'codebuddy', candidates: ['codebuddy'], cwd: process.cwd(), task: 'x' });
  assert.equal(round, 2, '应当只补问一次');
  assert.deepEqual(r.voteRetry, { asked: ['child-2'], got: 1, lane: 'codebuddy', err: null });
  assert.equal(r.llmCount, 2);
  const ids = r.votes.map((v) => v.id).sort();
  assert.deepEqual(ids, ['child-1', 'child-2']);
  assert.equal(r.votes.find((v) => v.id === 'child-2').verdict, 'REVISE');
  fs.rmSync(d, { recursive: true, force: true });
});

test('一份票都没给时不补问（那不是漏，是通道不按契约答）', async () => {
  const d = mkDir(2);
  let calls = 0;
  const ask = async () => { calls += 1; return { text: '好的，我看完了，都还行。' }; };
  const r = await reviewDir(d, { ask, lane: 'codebuddy', candidates: ['codebuddy'], cwd: process.cwd(), task: 'x' });
  assert.equal(calls, 1);
  assert.equal(r.voteRetry, null);
  assert.equal(r.llmCount, 0);
  fs.rmSync(d, { recursive: true, force: true });
});

test('voteRetry:false 时不补问', async () => {
  const d = mkDir(2);
  let calls = 0;
  const ask = async () => { calls += 1; return votesJSON([pass('child-1')]); };
  const r = await reviewDir(d, { ask, lane: 'codebuddy', candidates: ['codebuddy'], cwd: process.cwd(), task: 'x', voteRetry: false });
  assert.equal(calls, 1);
  assert.equal(r.voteRetry, null);
  fs.rmSync(d, { recursive: true, force: true });
});

test('只收原文真点了名的票：把 child-1 复读两遍不会顶成 child-2 的结论', async () => {
  const d = mkDir(2);
  const ask = async () => votesJSON([pass('child-1'), pass('child-1')]);
  const r = await reviewDir(d, { ask, lane: 'codebuddy', candidates: ['codebuddy'], cwd: process.cwd(), task: 'x', voteRetry: false });
  assert.equal(r.llmCount, 1);
  assert.deepEqual(r.votes.filter((v) => v.verdict === 'PASS').map((v) => v.id), ['child-1']);
  fs.rmSync(d, { recursive: true, force: true });
});

test('源码守卫：想要的通道起不来不再直接 die，而是交给链', () => {
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'lib', 'review-cli.mjs'), 'utf8');
  assert.equal(src.includes("die('这个通道用不了"), false, '又变回「一条起不来就整份没结论」了');
  assert.match(src, /laneWantedErr/);
  assert.match(src, /reviewFallbacks/);
});

test('默认不许偷偷换到真通道（假 ask 抛错就只抛错，不去花钱问下一家）', async () => {
  const d = mkDir(1);
  let calls = 0;
  const ask = async () => { calls += 1; throw new Error('假通道抛错'); };
  const r = await reviewDir(d, { ask, lane: 'codebuddy', cwd: process.cwd(), task: 'x' });
  assert.equal(calls, 1);
  assert.match(r.rawText, /调用失败/);
  assert.equal(r.reviewFallbacks.length, 0);
  fs.rmSync(d, { recursive: true, force: true });
});

test('候选链：不给显式列表时把想要的通道排第一，且不重复', () => {
  const lanes = { REVIEW_ORDER: ['codebuddy', 'trae', 'workbuddy'], laneDef: () => ({ roles: ['review'] }), laneReady: () => true };
  const chain = buildReviewCandidates({ lane: 'trae', lanes });
  assert.equal(chain[0], 'trae');
  assert.equal(new Set(chain).size, chain.length);
  assert.equal(chain.length <= 4, true);
  assert.deepEqual(buildReviewCandidates({ lane: 'injected', lanes }), ['injected']);
  assert.deepEqual(buildReviewCandidates({ lane: 'trae', lanes: null }), ['trae']);
});

test('超时守卫：review 侧那份实现必须与 fanout 的 reviewTimeoutFor 给出同一个数', () => {
  for (const lane of ['codebuddy', 'trae', 'workbuddy', 'doubao', 'ollama']) {
    for (const source of ['static', 'ledger']) {
      for (const timeoutMs of [30000, 180000, 300000]) {
        assert.equal(
          reviewTimeoutForLane({ lane, source, timeoutMs }),
          reviewTimeoutFor({ lane, source, timeoutMs }),
          lane + '/' + source + '/' + timeoutMs + ' 两边算出来不一样了',
        );
      }
    }
  }
});
