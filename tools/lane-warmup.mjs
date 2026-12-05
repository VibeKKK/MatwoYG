#!/usr/bin/env node
// tools/lane-warmup.mjs —— 让没进过池子的通道真跑一次，把结果记进评审台账（2026-12-05）
//
// 为什么需要它（鸡生蛋问题）：默认父审不是按 REVIEW_ORDER 挑，而是按「台账里最近真跑成功 + 中位最快」挑。
// 一条通道从来没被派过活 → 台账里没有成功记录 → 永远进不了池子 → 永远不被派活。
// qwen 就是这样：它在 REVIEW_ORDER 里排第 6，但池子一次都没轮到它。
//
// 这个工具只做一件事：对一个指定通道发一次最小的真审查（一段两行的样本 + 要求给行号），
// 把耗时/成败/理由记进 memory/reviewer-ledger.jsonl（source: 'warmup'）。
// 成功一条，它就具备进池的资格；失败一条，也照实记失败原因 —— 不许只记成功的。
//
// 用法：
//   node tools/lane-warmup.mjs                    # 给所有 review 通道里「近 24h 无成功记录」的发一次
//   node tools/lane-warmup.mjs qwen trae          # 只测这几条
//   node tools/lane-warmup.mjs --timeout 60000 --json
import path from 'node:path';
import { LANE_DEFS, REVIEW_ORDER, resolveAsk } from '../lib/lanes.mjs';
import { appendEntry, readLedger, summarizeLane } from '../lib/reviewer-ledger.mjs';

const HERE = path.resolve(import.meta.dirname, '..');
const FRESH_MS = () => Number(process.env.ATWO_LANE_FRESH_MS || 0) || 24 * 3600 * 1000;

/** 固定样本：两行代码 + 一处必被发现的错（第 2 行把 <= 写成 <）。改样本等于改尺子，不要顺手改。 */
export const SAMPLE = [
  'export function clamp(n, lo, hi) {',
  '  if (n < lo) return lo;',
  '  if (n < hi) return hi;',
  '  return n;',
  '}',
].join('\n');

export function buildPrompt() {
  return [
    '下面是一段代码样本（sample.mjs）：',
    '',
    '```js',
    SAMPLE,
    '```',
    '',
    '请只做一件事：找出其中的逻辑错误。',
    '回答格式必须严格是两行：',
    '第一行：故意写成「文件:行 一句话」，例如 sample.mjs:3 这里判错了。',
    '第二行：不超过 40 字的理由。',
    '如果你认为没有错，第一行写 sample.mjs:0 没有发现错误。',
  ].join('\n');
}

/** 判「这次算不算成功」：拿到非空回答且提到了行号或明确说没错。 */
export function judgeAnswer(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (t.length < 8) return { ok: false, why: '回答太短（' + t.length + ' 字符）' };
  const hit = /(([\w./-]+\.mjs|sample\.mjs)\s*:\s*(\d+))/.exec(t);
  if (!hit) return { ok: false, why: '没给「文件:行」，无法核对' };
  return { ok: true, cite: hit[1] };
}

async function warmOne(lane, timeoutMs) {
  const id = String(lane).split(':')[0];
  const def = LANE_DEFS[id];
  if (!def) return { lane: id, ok: false, why: '没有这个通道' };
  if (!(def.roles || []).includes('review')) return { lane: id, ok: false, why: 'roles 里没有 review，不能当父审' };
  let ask;
  try { ask = resolveAsk(id); } catch (e) { return { lane: id, ok: false, why: '起不来：' + String((e && e.message) || e).slice(0, 120) }; }
  const t0 = Date.now();
  let out;
  try { out = await ask(buildPrompt(), { timeoutMs }); }
  catch (e) { return { lane: id, ok: false, ms: Date.now() - t0, why: '调用失败：' + String((e && e.message) || e).slice(0, 140) }; }
  const ms = Date.now() - t0;
  // 取正文：各通道字段名不同（trae/deepseek 用 addedText、qwen/workbuddy 用 text、doubao 用 addedText/answer）。
  // 2026-12-05 踩过：只读 text 会把 trae 的真实回答当成 0 字符，把能用的通道判死。
  const text = out && typeof out === 'object'
    ? (out.addedText || out.text || out.content || out.answer || '')
    : out;
  const j = judgeAnswer(text);
  return { lane: id, ok: j.ok, ms, why: j.ok ? '' : j.why, cite: j.cite || null, chars: String(text || '').length };
}

async function main() {
  const argv = process.argv.slice(2);
  const json = argv.includes('--json');
  const ti = argv.indexOf('--timeout');
  const timeoutMs = ti >= 0 ? Number(argv[ti + 1]) || 90000 : 90000;
  const wanted = argv.filter((a, i) => !a.startsWith('--') && (ti < 0 || i !== ti + 1));

  const ledger = readLedger(HERE, { limit: 400 });
  const cutoff = Date.now() - FRESH_MS();
  const recentlyOk = new Set(
    ledger.filter((r) => r && r.ok && Date.parse(r.ts || '') >= cutoff).map((r) => r.lane),
  );
  const targets = (wanted.length ? wanted : REVIEW_ORDER)
    .map((l) => String(l).split(':')[0])
    .filter((l, i, a) => a.indexOf(l) === i)
    .filter((l) => LANE_DEFS[l] && (LANE_DEFS[l].roles || []).includes('review'))
    .filter((l) => wanted.length || !recentlyOk.has(l));

  const rows = [];
  for (const lane of targets) {
    const r = await warmOne(lane, timeoutMs);
    rows.push(r);
    appendEntry(HERE, {
      lane: r.lane, source: 'warmup', ok: !!r.ok, ms: r.ms || null,
      verdict: r.ok ? 'usable' : 'failed', reason: r.why || '',
    });
    if (!json) console.log((r.ok ? '  ✓ ' : '  ✗ ') + r.lane.padEnd(10) + String(r.ms || 0).padStart(7) + 'ms  ' + (r.ok ? ('给了引文 ' + r.cite) : r.why));
  }
  if (json) return { rows };
  console.log('');
  const okN = rows.filter((r) => r.ok).length;
  console.log('通道预热：' + okN + '/' + rows.length + ' 条能当父审（结果已记 memory/reviewer-ledger.jsonl）');
  const after = new Map();
  for (const l of Object.keys(LANE_DEFS)) after.set(l, summarizeLane(readLedger(HERE, { lane: l, limit: 20 })));
  return null;
}

if (process.argv[1] && process.argv[1].endsWith('lane-warmup.mjs')) {
  main().then((j) => { if (j) console.log(JSON.stringify(j, null, 1)); }).catch((e) => { console.error(e && e.message); process.exit(1); });
}
