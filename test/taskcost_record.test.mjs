import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as COST from '../lib/taskcost.mjs';

// 本文件要验证「真的写账」，所以在全量测试（test/all.mjs 统一设 ATWO_COST=0）下必须自己摘掉闸门；
// 闸门本身由下面 ATWO_COST=0 那条用例负责验。
delete process.env.ATWO_COST;

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-cost-'));
let pass = 0; const fails = [];
function t(name, fn) {
  try { fn(); pass += 1; console.log('  ok  ' + name); }
  catch (e) { fails.push(name + ' :: ' + (e && e.message || e)); console.log('  RED ' + name + ' :: ' + (e && e.message || e)); }
}

// ── 1. 三档来源严格分开 ──────────────────────────────
t('measured：通道给了 usage 就照抄', () => {
  const u = COST.usageOf({ ok: true, usage: { in: 23, out: 29 } }, { lane: 'ollama', promptChars: 100 });
  assert.equal(u.source, 'measured');
  assert.equal(u.tokensIn, 23);
  assert.equal(u.tokensOut, 29);
});

t('measured：双 0 不算实测（那是没采到，不是没花）', () => {
  const u = COST.usageOf({ ok: true, usage: { in: 0, out: 0 }, addedText: 'x'.repeat(26) }, { lane: 'codebuddy', promptChars: 320 });
  assert.equal(u.source, 'estimated');
});

t('estimated：固定开销按通道加，字符按 3.2/2.6 折算', () => {
  const u = COST.usageOf({ ok: true, addedText: 'x'.repeat(260) }, { lane: 'codebuddy', promptChars: 3200 });
  assert.equal(u.source, 'estimated');
  assert.equal(u.tokensIn, 7633 + 1000);
  assert.equal(u.tokensOut, 100);
});

t('estimated：ollama 没有系统提示，固定开销是 0', () => {
  const u = COST.usageOf({ ok: true, addedText: 'abc' }, { lane: 'ollama', promptChars: 32 });
  assert.equal(u.tokensIn, 10);
});

t('unknown：失败且连 prompt 长度都不知道', () => {
  const u = COST.usageOf({ ok: false, error: 'boom' }, { lane: 'codebuddy' });
  assert.equal(u.source, 'unknown');
  assert.equal(u.tokensIn, 0);
});

// ── 2. 记账落盘 ─────────────────────────────────────
t('recordAsk 落一行账，带 source 与按单价算的钱', () => {
  const dir = tmp();
  const r = COST.recordAsk(dir, {
    taskId: 'T1', kind: 'fanout-child', lane: 'codebuddy', model: 'default',
    promptChars: 3200, askResult: { ok: true, addedText: 'x'.repeat(260) },
  });
  assert.equal(r.ok, true);
  assert.equal(r.source, 'estimated');
  const back = COST.readCost(dir);
  assert.equal(back.records.length, 1);
  assert.equal(back.records[0].source, 'estimated');
  assert.equal(back.records[0].tokensIn, 8633);
  assert.match(back.records[0].note, /token 来源：estimated/);
  // 账上的钱是 round6 过的，容差按「六位小数的一半」给
  assert.ok(Math.abs(back.records[0].usd - (8633 * 0.5 + 100 * 1.5) / 1e6) < 1e-6, 'usd=' + back.records[0].usd);
});

t('recordAsk：measured 那条不写多余备注（没备注就不占字段）', () => {
  const dir = tmp();
  COST.recordAsk(dir, { taskId: 'T2', kind: 'fanout-review', lane: 'ollama', model: 'qwen3:8b', askResult: { ok: true, usage: { in: 500, out: 60 } } });
  const rec = COST.readCost(dir).records[0];
  assert.equal(rec.source, 'measured');
  assert.equal(rec.note, undefined);
});

t('ATWO_COST=0 时一个字都不写（测试不许污染真账本）', () => {
  const dir = tmp();
  const keep = process.env.ATWO_COST;
  process.env.ATWO_COST = '0';
  try {
    const r = COST.recordAsk(dir, { taskId: 'T0', kind: 'x', lane: 'codebuddy', promptChars: 100, askResult: { ok: true, addedText: 'x' } });
    assert.equal(r.source, 'off');
    assert.equal(COST.readCost(dir).records.length, 0);
  } finally {
    if (keep === undefined) delete process.env.ATWO_COST; else process.env.ATWO_COST = keep;
  }
});

t('model 兜底：调用方没给就采通道自己报的（否则账上全是 default）', () => {
  const dir = tmp();
  COST.recordAsk(dir, { taskId: 'T4', kind: 'x', lane: 'ollama', askResult: { ok: true, model: 'qwen3:8b', usage: { in: 5, out: 5 } } });
  assert.equal(COST.readCost(dir).records[0].model, 'qwen3:8b');
});

t('recordAsk：startedAt 缺省时按 elapsedMs 反推', () => {
  const dir = tmp();
  COST.recordAsk(dir, { taskId: 'T3', kind: 'x', lane: 'ollama', askResult: { ok: true, usage: { in: 1, out: 1 }, elapsedMs: 5000 } });
  const rec = COST.readCost(dir).records[0];
  const gap = Date.parse(rec.endedAt) - Date.parse(rec.startedAt);
  assert.ok(gap >= 4900 && gap <= 5200, 'gap=' + gap);
});

// ── 3. 汇总：真测占比按次数算 ────────────────────────
t('summarizeCost 分出 bySource 并按次数算真测占比', () => {
  const dir = tmp();
  COST.recordAsk(dir, { taskId: 'A', kind: 'x', lane: 'ollama', askResult: { ok: true, usage: { in: 10, out: 10 } } });
  COST.recordAsk(dir, { taskId: 'A', kind: 'x', lane: 'ollama', askResult: { ok: true, usage: { in: 10, out: 10 } } });
  COST.recordAsk(dir, { taskId: 'A', kind: 'x', lane: 'codebuddy', promptChars: 320, askResult: { ok: true, addedText: 'ok' } });
  const s = COST.summarizeCost(COST.readCost(dir).records);
  assert.equal(s.bySource.measured.calls, 2);
  assert.equal(s.bySource.estimated.calls, 1);
  assert.equal(s.measuredShare, 0.666667);
  assert.equal(s.total.calls, 3);
});

t('formatCost 把真测占比打在第二行', () => {
  const dir = tmp();
  COST.recordAsk(dir, { taskId: 'B', kind: 'x', lane: 'ollama', askResult: { ok: true, usage: { in: 10, out: 10 } } });
  const txt = COST.formatCost(COST.summarizeCost(COST.readCost(dir).records));
  assert.match(txt, /token 真测 100%/);
  assert.match(txt, /measured=1/);
  assert.ok(txt.split('\n').length <= 8);
});

// ── 4. 源码守卫：主路径真的接上了 ────────────────────
t('fanout-run 三个花钱口都接了 recordAsk', () => {
  const src = fs.readFileSync(new URL('../lib/fanout-run.mjs', import.meta.url), 'utf8');
  for (const kind of ['fanout-child', 'fanout-plan', 'fanout-review']) {
    assert.ok(src.includes("kind: '" + kind + "'"), '缺 ' + kind);
  }
  assert.ok(src.includes("import * as COST from './taskcost.mjs'"));
  // 批次号：普通 fanout 没有 ATWO_RUN_ID，必须自己补一个，否则按任务聚合全是 unknown
  assert.ok(src.includes('ATWO_COST_TASK'), '没补批次号');
});

t('ollama 通道真的取 prompt_eval_count（输入侧不再是空的）', () => {
  const src = fs.readFileSync(new URL('../agents/ollama.mjs', import.meta.url), 'utf8');
  assert.ok(src.includes('prompt_eval_count'), '没取输入 token');
  assert.ok(src.includes('prompt_eval_cached_count'), 'cached 没单独留字段');
});

console.log('');
if (fails.length) { console.log('FAIL ' + fails.length + ' / pass ' + pass); for (const f of fails) console.log(' - ' + f); process.exit(1); }
console.log('PASS ' + pass);
