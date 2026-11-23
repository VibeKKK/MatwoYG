import { readFileSync, existsSync, mkdirSync, appendFileSync } from 'node:fs';
import { join, dirname } from 'node:path';

const COST_DIR = '.arena';
const COST_FILE = 'cost.jsonl';

function costPath(root) {
  return join(root, COST_DIR, COST_FILE);
}

function readAll(root) {
  const file = costPath(root);
  if (!existsSync(file)) return [];
  const out = [];
  const text = readFileSync(file, 'utf8');
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    try {
      out.push(JSON.parse(t));
    } catch {
      /* skip bad line */
    }
  }
  return out;
}

function accumulate(records) {
  const result = {
    calls: 0,
    ms: 0,
    tokens: 0,
    byLane: {},
    byGen: {},
  };
  for (const r of records) {
    result.calls += 1;
    if (typeof r.ms === 'number') result.ms += r.ms;
    if (typeof r.tokens === 'number') result.tokens += r.tokens;
    const lane = r.lane === undefined || r.lane === null ? 'unknown' : String(r.lane);
    if (!result.byLane[lane]) result.byLane[lane] = { calls: 0, ms: 0, tokens: 0 };
    result.byLane[lane].calls += 1;
    if (typeof r.ms === 'number') result.byLane[lane].ms += r.ms;
    if (typeof r.tokens === 'number') result.byLane[lane].tokens += r.tokens;
    const gen = r.gen === undefined || r.gen === null ? 'unknown' : String(r.gen);
    if (!result.byGen[gen]) result.byGen[gen] = { calls: 0, ms: 0, tokens: 0 };
    result.byGen[gen].calls += 1;
    if (typeof r.ms === 'number') result.byGen[gen].ms += r.ms;
    if (typeof r.tokens === 'number') result.byGen[gen].tokens += r.tokens;
  }
  return result;
}

export function recordCost(root, opts = {}) {
  const { gen, agent, lane, ms, tokens } = opts;
  const rec = {
    at: new Date().toISOString(),
    gen,
    agent,
    lane,
    ms,
    tokens,
  };
  const file = costPath(root);
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, JSON.stringify(rec) + '\n', 'utf8');
  return accumulate(readAll(root));
}

export function costSummary(root) {
  return accumulate(readAll(root));
}

export function formatCost(r) {
  const lines = [];
  lines.push('=== 成本汇总 ===');
  lines.push(`调用: ${r.calls} 次`);
  lines.push(`耗时: ${r.ms} ms`);
  if (typeof r.tokens === 'number') lines.push(`tokens: ${r.tokens}`);
  lines.push('--- 按赛道 ---');
  const lanes = Object.keys(r.byLane || {});
  if (lanes.length === 0) lines.push('(无)');
  for (const k of lanes) {
    const v = r.byLane[k];
    lines.push(`${k}: ${v.calls} 次 / ${v.ms} ms / ${v.tokens} tokens`);
  }
  lines.push('--- 按世代 ---');
  const gens = Object.keys(r.byGen || {});
  if (gens.length === 0) lines.push('(无)');
  for (const k of gens) {
    const v = r.byGen[k];
    lines.push(`${k}: ${v.calls} 次 / ${v.ms} ms / ${v.tokens} tokens`);
  }
  return lines.join('\n');
}
