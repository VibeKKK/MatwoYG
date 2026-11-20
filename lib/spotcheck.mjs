// 通道抽查：随机挑一条通道，真发一句话，看它到底有没有回。
//
// 为什么要有这个：2026-11-20 一天里同一类事故犯了四次 ——
//   `--agent deepseek` 被静默改派给 workbuddy、`--agent qoder` 被改派给 workbuddy、
//   `--lanes` 写错直接报未知参数、`AUTO_LANES` 一改就把三条通道挤出白名单。
// 这些故障的共同点是「日志里看着像跑过了，实际根本没派给它」，
// 只靠人盯日志永远抓不全，所以让机器按概率自己抽查。
//
// 两条检查，成本完全不同，别混着理解：
//   1) 路由检查（零成本、每次都做）：routeTask(name) 必须等于 name，否则就是被改派了；
//   2) 真话检查（花一次额度、按概率做）：真发一句「只回两个字：收到」，
//      拿回来的东西必须真的含「收到」，且不是占位文案。
import fs from 'node:fs';
import path from 'node:path';

/** 抽查用的固定问句。短、有唯一正确答案、不需要上下文。 */
export const SPOT_PROMPT = '只回两个字：收到';

/** 判「这句话是通道真的答了」而不是「界面上的占位文案」。 */
const PLACEHOLDER_RE = /等待模型|正在思考|思考中|加载中|请稍候|Loading|排队中|已处理\s*\d+\s*s|思路在堵车/i;

/**
 * 抽不抽：rate<=0 不抽，rate>=1 必抽，其余按 rand() 比例。
 * rand 注入是为了测试可复现 —— 随机机制最怕「测不出、也复现不了」。
 */
export function shouldSpot(rate, rand = Math.random) {
  const r = Number(rate);
  if (!Number.isFinite(r) || r <= 0) return false;
  if (r >= 1) return true;
  return rand() < r;
}

/**
 * 从名单里挑一条要抽查的通道。
 * exclude 用来避免连着抽同一条（刚抽过的先放一放，否则等于只监控一条）。
 */
export function pickSpot(pool, opts = {}) {
  const list = Array.isArray(pool) ? pool.filter(Boolean) : [];
  if (list.length === 0) return null;
  const exclude = new Set(Array.isArray(opts.exclude) ? opts.exclude : []);
  const rest = list.filter((x) => !exclude.has(x));
  const cands = rest.length > 0 ? rest : list;
  const rand = typeof opts.rand === 'function' ? opts.rand : Math.random;
  const i = Math.min(cands.length - 1, Math.max(0, Math.floor(rand() * cands.length)));
  return cands[i];
}

/**
 * 判一次真话检查的结果。
 * 不判「答得好不好」—— 只判「这条通道是不是活的、是不是它自己答的」。
 * 所以只要文本里出现「收到」就算过，答得热情或冷淡都不影响。
 */
export function judgeSpot(res, ms, opts = {}) {
  const maxMs = Number(opts.maxMs) > 0 ? Number(opts.maxMs) : 180000;
  if (!res) return { ok: false, reason: '通道没返回任何东西' };
  if (res.ok === false) return { ok: false, reason: '通道报错：' + String(res.err || res.error || '没给原因').slice(0, 120) };
  const text = String(res.addedText || res.text || res.answer || '').trim();
  if (!text) return { ok: false, reason: '通道返回空文本' };
  if (PLACEHOLDER_RE.test(text)) return { ok: false, reason: '只拿到占位文案：' + text.slice(0, 60) };
  if (!text.includes('收到')) return { ok: false, reason: '答非所问：' + text.slice(0, 80) };
  if (Number(ms) > maxMs) return { ok: false, reason: '超时（' + Math.round(Number(ms) / 1000) + 's > ' + Math.round(maxMs / 1000) + 's）' };
  return { ok: true, reason: '' };
}

/**
 * 路由检查：点名的通道必须原样返回。
 * 这条不花钱，所以每次派活都该跑；它就是 2026-11-20 四次事故的直接判据。
 */
export function checkRoute(requested, routed) {
  if (!requested) return { ok: true, reason: '' };
  if (requested === routed) return { ok: true, reason: '' };
  return { ok: false, reason: '点名 ' + requested + ' 却被改派给 ' + routed };
}

function spotPath(cwd) {
  return path.join(cwd, 'memory', 'spotcheck.jsonl');
}

/** 追加一条抽查记录（坏行不该影响下一次，读的时候各自 try/catch）。 */
export function recordSpot(cwd, rec) {
  const file = spotPath(cwd);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(rec) + '\n', 'utf8');
  return rec;
}

export function readSpots(cwd) {
  const file = spotPath(cwd);
  if (!fs.existsSync(file)) return [];
  const out = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t) continue;
    try { out.push(JSON.parse(t)); } catch { /* 跳过坏行 */ }
  }
  return out;
}

/** 按通道汇总：抽了几次、活了几次、中位耗时。只数事实，不算分。 */
export function summarizeSpots(records) {
  const byLane = {};
  for (const r of records) {
    const lane = r && r.lane ? String(r.lane) : 'unknown';
    const slot = byLane[lane] || (byLane[lane] = { lane, checks: 0, ok: 0, fail: 0, ms: [], lastAt: null, lastReason: null });
    slot.checks += 1;
    if (r.ok) slot.ok += 1; else { slot.fail += 1; slot.lastReason = r.reason || null; }
    if (typeof r.ms === 'number') slot.ms.push(r.ms);
    if (r.at && (!slot.lastAt || r.at > slot.lastAt)) slot.lastAt = r.at;
  }
  for (const k of Object.keys(byLane)) {
    const s = byLane[k];
    const sorted = s.ms.slice().sort((a, b) => a - b);
    s.p50 = sorted.length ? sorted[Math.floor(sorted.length / 2)] : null;
    s.okRate = s.checks ? s.ok / s.checks : null;
    delete s.ms;
  }
  return byLane;
}

export function formatSpots(byLane) {
  const lanes = Object.keys(byLane);
  if (lanes.length === 0) return ['=== 通道抽查 ===', '（还没有记录：跑一次 `atwo spot` 或让 `atwo go` 自然抽到）'];
  const lines = ['=== 通道抽查 ===', '通道        抽  活  活率   中位耗时   最近'];
  for (const k of lanes.sort()) {
    const s = byLane[k];
    const rate = s.okRate === null ? '—' : Math.round(s.okRate * 100) + '%';
    const p50 = s.p50 === null ? '—' : (s.p50 >= 1000 ? (s.p50 / 1000).toFixed(1) + 's' : s.p50 + 'ms');
    const at = s.lastAt ? String(s.lastAt).slice(5, 16).replace('T', ' ') : '—';
    lines.push([k.padEnd(11), String(s.checks).padStart(3), String(s.ok).padStart(3), rate.padStart(5), p50.padStart(9), at].join(' ').replace(/\s+$/, ''));
    if (s.lastReason) lines.push('            最近一次失败：' + s.lastReason);
  }
  return lines;
}

/**
 * 跑一次抽查：调方注入 ask（(prompt, opts) => {ok, addedText}），本函数只管计时与判据。
 * 任何异常都收成 {ok:false}，绝不把异常抛给派活主流程 —— 抽查坏了不该拦住干活。
 */
export async function runSpot(lane, ask, opts = {}) {
  const t0 = Date.now();
  let res = null;
  try {
    res = await ask(SPOT_PROMPT, { maxTurns: 1, timeoutMs: opts.timeoutMs || 180000 });
  } catch (e) {
    return { lane, ok: false, ms: Date.now() - t0, reason: '异常：' + String((e && e.message) || e).slice(0, 120), at: new Date().toISOString() };
  }
  const ms = Date.now() - t0;
  const v = judgeSpot(res, ms, opts);
  return { lane, ok: v.ok, ms, reason: v.reason, at: new Date().toISOString() };
}
