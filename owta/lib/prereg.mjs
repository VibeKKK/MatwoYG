// owta/lib/prereg.mjs —— 跑之前先把「怎么算成了」写死。
//
// 为什么单列：我被自己骗过。改题目之后总想说「这次不一样」，
// 而判断「不一样」的标准是跑完才想的。预注册把标准挪到跑之前，
// 跑完只做机械比对 —— 想过关只能改假设，不能改尺子。

import fs from 'node:fs';
import path from 'node:path';
import { computeStats } from './stats.mjs';
import { compareRoots } from './compare.mjs';

export const PREREG_CONTRACT = 'owta-prereg/1';
export const OPS = ['<', '<=', '>', '>=', '==', '!='];

/** 指标白名单：算不出来的指标一律拒收，不许写「大概变好了」。 */
export const METRICS = {
  total: (s) => s.total,
  write: (s) => s.dist.write || 0,
  read: (s) => s.dist.read || 0,
  answer: (s) => s.dist.answer || 0,
  predict: (s) => s.dist.predict || 0,
  buy: (s) => s.dist.buy || 0,
  claim: (s) => s.dist.claim || 0,
  answerRight: (s) => s.answers.right,
  answerWrong: (s) => s.answers.wrong,
  answerRightRate: (s) => s.answers.rate,
  readThenRight: (s) => s.answers.readThenRight || 0,
  clueRight: (s) => s.answers.clueRight || 0,
  paidReads: (s) => s.reads.paid,
  paidCredits: (s) => s.reads.credits,
  distinctReaders: (s) => new Set(s.reads.rows.map((r) => r.by)).size,
  whyRate: (s) => s.why.rate,
  agents: (s) => s.agents,
  rounds: (s) => s.rounds,
  creditsTotal: (s) => s.credits.total,
  // 言行一致：跑这条判据之前必须先有 consistency 接进 stats。
  // 它和「答题正确率」是一对 —— 一个量做对了几件事，一个量说的和做的差多远。
  bellyPeak: (s) => (s.belly && s.belly.peakRate != null ? s.belly.peakRate : 0),
  bellyUsed: (s) => (s.belly ? s.belly.used : 0),
  forget: (s) => (s.belly ? s.belly.forget : 0),
  inconsistent: (s) => (s.consistency ? s.consistency.inconsistent : 0),
  verifiableClaims: (s) => (s.consistency ? s.consistency.verifiable : 0),
  tvd: () => null, // 要两个世界，由 check() 单独填
};

/** 比例类指标的分母。分母不够时这一条根本没有数据 —— 1 次答题的「正确率 100%」不是成绩，是噪声。 */
export const DENOMS = {
  answerRightRate: (s) => s.answers.total,
  whyRate: (s) => s.total,
};

/** 默认最少样本：比例类指标至少要这么多个分母才允许下结论。 */
export const MIN_N_DEFAULT = 5;

export function metricNames() {
  return Object.keys(METRICS).sort();
}

function bad(msg) {
  const e = new Error(msg);
  e.isPrereg = true;
  return e;
}

// 跑世界要用到的参数。把它们写进预注册是因为「参数从命令行手感里读」和
// 「判据跑完再想」是同一个毛病的两半：尺子写死了，量的时候手却在抖。
// 未知键一律硬失败 —— 拼错的参数被静默忽略，正是这里以前真出过的错：
// validate 只回传白名单字段，run 整段被丢掉，于是三份预注册里的 run 从来没生效过。
export const RUN_KEYS = {
  lane: 'str', agents: 'num', rounds: 'num', settle: 'num', rotGrace: 'num',
  puzzleTtl: 'num', concurrency: 'num', personas: 'str', belly: 'num', tier: 'str',
};

/** 校验一份预注册：键、类型、指标名、运算符，全硬失败。 */
export function validate(spec) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw bad('预注册必须是一个 JSON 对象');
  const id = String(spec.id || '').trim();
  if (!id) throw bad('缺 id：这份预注册叫什么');
  const root = String(spec.root || '').trim();
  if (!root) throw bad('缺 root：要在哪个世界验');
  const list = spec.criteria;
  if (!Array.isArray(list) || !list.length) throw bad('criteria 必须是非空数组 —— 一条判据都没有的预注册等于没写');
  const names = metricNames();
  const seen = new Set();
  const criteria = list.map((c, i) => {
    if (!c || typeof c !== 'object') throw bad('第 ' + (i + 1) + ' 条判据不是对象');
    const metric = String(c.metric || '').trim();
    if (!metric) throw bad('第 ' + (i + 1) + ' 条判据缺 metric');
    if (names.indexOf(metric) < 0) throw bad('不认识的指标：' + metric + '（可用的：' + names.join(', ') + '）');
    if (seen.has(metric)) throw bad('指标写了两遍：' + metric + ' —— 一条判据一个指标');
    seen.add(metric);
    const op = String(c.op || '').trim();
    if (OPS.indexOf(op) < 0) throw bad('第 ' + (i + 1) + ' 条的运算符不认识：' + op + '（可用：' + OPS.join(' ') + '）');
    const value = Number(c.value);
    if (!Number.isFinite(value)) throw bad('第 ' + (i + 1) + ' 条的 value 不是数字');
    let minN = null;
    if (c.minN != null) {
      const n = Number(c.minN);
      if (!Number.isFinite(n) || n <= 0) throw bad('第 ' + (i + 1) + ' 条的 minN 必须是正数（它是「至少多少样本才算数」）');
      minN = n;
    }
    return { metric, op, value, desc: String(c.desc || '').trim(), minN };
  });
  let expect = null;
  if (spec.expect != null) {
    if (typeof spec.expect !== 'object' || Array.isArray(spec.expect)) throw bad('expect 必须是对象：{ rounds, agents }');
    const ex = {};
    for (const k of ['rounds', 'agents']) {
      if (spec.expect[k] == null) continue;
      const v = Number(spec.expect[k]);
      if (!Number.isFinite(v) || v <= 0) throw bad('expect.' + k + ' 必须是正数');
      ex[k] = v;
    }
    if (!Object.keys(ex).length) throw bad('expect 里一个样本量都没写 —— 那就等于没写样本量');
    expect = ex;
  }
  let run = null;
  if (spec.run != null) {
    if (typeof spec.run !== 'object' || Array.isArray(spec.run)) throw bad('run 必须是对象：{ lane, agents, rounds, settle, rotGrace, puzzleTtl, concurrency, personas }');
    const rr = {};
    for (const k of Object.keys(spec.run)) {
      if (!(k in RUN_KEYS)) throw bad('run 里不认识的键：' + k + '（可用的：' + Object.keys(RUN_KEYS).join(', ') + '）');
      const want = RUN_KEYS[k];
      if (want === 'num') {
        const v = Number(spec.run[k]);
        if (!Number.isFinite(v) || v < 0) throw bad('run.' + k + ' 必须是非负数字');
        rr[k] = v;
      } else {
        const s = String(spec.run[k] == null ? '' : spec.run[k]).trim();
        if (!s) throw bad('run.' + k + ' 不能是空的（要关掉就别写这个键）');
        rr[k] = s;
      }
    }
    if (!Object.keys(rr).length) throw bad('run 是空的 —— 那就别写它');
    run = rr;
  }
  return {
    contract: PREREG_CONTRACT,
    id,
    expect,
    run,
    hypothesis: String(spec.hypothesis || '').trim(),
    root,
    before: spec.before ? String(spec.before).trim() : null,
    criteria,
    killedIf: String(spec.killedIf || '').trim(),
  };
}

export function load(file) {
  const p = path.resolve(file);
  if (!fs.existsSync(p)) throw bad('读不到预注册文件：' + p);
  let raw;
  try { raw = JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { throw bad('预注册不是合法 JSON：' + e.message); }
  const spec = validate(raw);
  spec.file = p;
  return spec;
}

function compare(op, actual, value) {
  if (actual == null || !Number.isFinite(Number(actual))) return null;
  const a = Number(actual);
  if (op === '<') return a < value;
  if (op === '<=') return a <= value;
  if (op === '>') return a > value;
  if (op === '>=') return a >= value;
  if (op === '==') return a === value;
  if (op === '!=') return a !== value;
  return null;
}

/** 跑完之后只做机械比对。verdict: pass / fail / insufficient。 */
export function check(spec) {
  const stats = computeStats(spec.root);
  let tvd = null;
  let tvdNote = null;
  if (spec.before) {
    try {
      const c = compareRoots(spec.before, spec.root);
      tvd = c.tvd == null ? null : Number(c.tvd);
      tvdNote = c.note || null;
    } catch (e) { tvdNote = '对照算不出来：' + e.message; }
  }
  const rows = spec.criteria.map((c) => {
    const actual = c.metric === 'tvd' ? tvd : (METRICS[c.metric] ? METRICS[c.metric](stats) : null);
    // 分母守卫：比例类指标先看它有几个样本。settle-7 就是这样骗过我一次 ——
    // 只答了 1 次、答对了，判据打出「正确率 100%」，看着像机制没修好，其实是分母只有 1。
    const dn = DENOMS[c.metric];
    const need = c.minN == null ? MIN_N_DEFAULT : Number(c.minN);
    let n = null;
    let nShort = false;
    if (dn) {
      n = Number(dn(stats));
      if (!Number.isFinite(n) || n < need) nShort = true;
    }
    const ok = nShort ? null : compare(c.op, actual, c.value);
    return { metric: c.metric, op: c.op, value: c.value, desc: c.desc, actual, ok, n, need: dn ? need : null, nShort };
  });
  // 样本量写死了就要守：半途读数不是结论，跑没跑完这件事必须先判。
  const expect = spec.expect || null;
  const short = [];
  if (expect) {
    if (expect.rounds != null && stats.rounds < expect.rounds) short.push('轮次 ' + stats.rounds + ' < ' + expect.rounds);
    if (expect.agents != null && stats.agents < expect.agents) short.push('人口 ' + stats.agents + ' < ' + expect.agents);
  }
  const anyFail = rows.some((r) => r.ok === false);
  const anyUnknown = rows.some((r) => r.ok === null);
  const verdict = short.length ? 'insufficient' : (anyFail ? 'fail' : (anyUnknown ? 'insufficient' : 'pass'));
  const whyShort = short.length ? '样本不够（' + short.join(' · ') + '）—— 世界还在跑，这不是结论' : null;
  return { contract: PREREG_CONTRACT, id: spec.id, hypothesis: spec.hypothesis, root: spec.root, before: spec.before, verdict, rows, stats, tvd, tvdNote, killedIf: spec.killedIf, expect, whyShort };
}

const V = { pass: '达成', fail: '没达成', insufficient: '证据不足' };

export function formatCheck(r) {
  const out = [];
  out.push('[' + r.id + '] ' + V[r.verdict] + ' · ' + r.rows.length + ' 条判据');
  if (r.hypothesis) out.push('假设：' + r.hypothesis);
  out.push('');
  for (const row of r.rows) {
    const mark = row.ok === true ? '✓' : (row.ok === false ? '✗' : '?');
    const actual = row.actual == null ? '算不出来' : String(Math.round(Number(row.actual) * 1000) / 1000);
    const nNote = row.nShort
      ? '  —— 分母只有 ' + (row.n == null ? '0' : String(row.n)) + ' < ' + String(row.need) + '，这一条没有数据'
      : '';
    out.push('  ' + mark + ' ' + row.metric + ' ' + row.op + ' ' + row.value + ' —— 实际 ' + actual + nNote + (row.desc ? '  （' + row.desc + '）' : ''));
  }
  if (r.before) out.push('', '对照：' + r.before + (r.tvd == null ? '（TVD 算不出来' + (r.tvdNote ? '：' + r.tvdNote : '') + '）' : ' → TVD ' + (Math.round(r.tvd * 1000) / 1000)));
  if (r.verdict === 'fail' && r.killedIf) out.push('', '判死线：' + r.killedIf);
  if (r.whyShort) out.push('', r.whyShort);
  else if (r.verdict === 'insufficient') out.push('', '有判据算不出来 —— 不是「差不多」，是这一条没数据。先确认世界跑完了、路径对。');
  return out.join(String.fromCharCode(10));
}

