// lib/cost.mjs — 每个任务的成本账：一次派活花了多少、摊到每路多少。
// 只记账、只聚合：不联网、不打印、不 import 别的 atwo 模块，测试和 CLI 都能单独用。
import fs from 'node:fs';
import path from 'node:path';

export const COST_CONTRACT = 'atwo-cost/1';

// 单价按「每百万 token」计；未知模型落到 default —— 宁可高估，也不假装免费。
export const PRICE_PER_MTOK = {
  'deepseek-v4.1-flash': { in: 0.14, out: 0.28 },
  'glm-5.3-flash': { in: 0.1, out: 0.1 },
  'kimi-k3.1-pro': { in: 1.2, out: 1.2 },
  default: { in: 0.5, out: 1.5 },
};

// 账本和 log.jsonl / score.jsonl 同住 memory/，收工时只看一个目录。
const COST_FILE = path.join('memory', 'cost.jsonl');

// 数字兜底：'12' 能救回来，救不回来的一律 0，免得一行脏账把求和变成 NaN。
const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

// 金额留 6 位：单次调用常常不足一厘钱，少留一位就把差异抹平了。
const round6 = (v) => Math.round(v * 1e6) / 1e6;

const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

function priceOf(model) {
  const table = PRICE_PER_MTOK;
  if (typeof model === 'string' && Object.prototype.hasOwnProperty.call(table, model)) {
    return table[model];
  }
  return table.default;
}

/**
 * 按每百万 token 单价算一条账的美元数。
 * @param {string} model 模型名
 * @param {number} tokensIn 输入 token
 * @param {number} tokensOut 输出 token
 * @returns {number} 美元，保留 6 位
 */
export function usdOf(model, tokensIn, tokensOut) {
  const p = priceOf(model);
  const usd = (num(tokensIn) / 1e6) * num(p.in) + (num(tokensOut) / 1e6) * num(p.out);
  return round6(usd);
}

// ── 采集：把「这次花了多少」变成一个能查的数 ──────────────────────
// 2026-11-21 实测（本机）：只有 ollama 稳定回 prompt_eval_count/eval_count；
// codebuddy 的 CLI json 给不给 usage 看版本（本机拿不到），其余通道基本没有。
// 所以账必须分三档来源，并把来源写进账里 —— 三档混着平均 = 自欺。
export const FIXED_IN_TOKENS = {
  // agents/codebuddy.mjs 注释里的 2026-11-13 实测：
  //   --tools "default" 23,130 / "Write,Edit,Read" 7,633（默认）/ "" 6,175
  codebuddy: 7633,
  qoder: 7633,      // 与 codebuddy 同形态同工具集，未单独实测，按同量级估（宁可高估）
  ollama: 0,        // HTTP 无系统提示：实测一次 23 tokens 全是 prompt
  deepseek: 0,
  default: 6000,
};
const CHARS_PER_TOKEN_IN = 3.2;   // 中英混排经验值
const CHARS_PER_TOKEN_OUT = 2.6;

function estTokens(promptChars, outputChars, lane) {
  const fixed = Object.prototype.hasOwnProperty.call(FIXED_IN_TOKENS, lane)
    ? FIXED_IN_TOKENS[lane] : FIXED_IN_TOKENS.default;
  return {
    inTok: fixed + Math.ceil(num(promptChars) / CHARS_PER_TOKEN_IN),
    outTok: Math.ceil(num(outputChars) / CHARS_PER_TOKEN_OUT),
  };
}

/**
 * 从一次 ask 的返回里判 token 与来源。measured > estimated > unknown，三档永不混淆。
 * @param {object} askResult 通道 ask() 的返回（可能没有 usage）
 * @param {{lane?:string,promptChars?:number}} [opts]
 * @returns {{tokensIn:number,tokensOut:number,source:string}}
 */
export const NO_USAGE_LANES = new Set(['trae', 'workbuddy', 'doubao']);

/** 账本里这一行能不能当计量证据用：真读数 + 产物过闸（不仅是「模型回了话」）。 */
export function isUsableMeasure(row) {
  if (!row || row.source !== 'measured') return false;
  if (row.produced === false) return false;
  return Number(row.tokensIn || 0) + Number(row.tokensOut || 0) > 0;
}

export function usageOf(askResult, opts = {}) {
  const r = isObj(askResult) ? askResult : {};
  const o = isObj(opts) ? opts : {};
  const lane = typeof o.lane === 'string' && o.lane ? o.lane : 'unknown';
  const u = isObj(r.usage) ? r.usage : null;
  const hasIn = u && Number.isFinite(Number(u.in));
  const hasOut = u && Number.isFinite(Number(u.out));
  if (hasIn && hasOut && (Number(u.in) > 0 || Number(u.out) > 0)) {
    return { tokensIn: num(u.in), tokensOut: num(u.out), source: 'measured' };
  }
  // 失败且连 prompt 长度都不知道：记 unknown，不进平均 —— 否则 $/任务 被 0 拉低。
  if (!r.ok && !r.addedText && !num(o.promptChars)) {
    return { tokensIn: 0, tokensOut: 0, source: 'unknown' };
  }
  // GUI 通道（trae / workbuddy / doubao）从不报 usage。以前按字符估一个数、
  // 却仍记成「真测」→ 配比里它们显得又便宜又勤快。没读数就记 unknown，不猜。
  if (NO_USAGE_LANES.has(lane)) {
    return { tokensIn: 0, tokensOut: 0, source: 'unknown' };
  }
  const outChars = r.outputChars != null ? r.outputChars : String(r.addedText || '').length;
  const e = estTokens(o.promptChars, outChars, lane);
  return { tokensIn: e.inTok, tokensOut: e.outTok, source: 'estimated' };
}

/**
 * 记一次真实调用的账（主路径唯一的记账入口）。
 * @param {string} cwd 仓库根
 * @param {object} opts {taskId,kind,lane,model,startedAt,promptChars,askResult,note?}
 * @returns {{ok:boolean,id:string,tokensIn:number,tokensOut:number,source:string,usd:number,reason:string}}
 */
export function recordAsk(cwd, opts = {}) {
  // 测试里注入的 ask 是假通道：跑一次全量测试就往真账本写两百条 0.1ms 的「调用」，
  // 那不是记账，是污染 —— 2026-11-21 实测 8 条真账被 204 条假账埋掉。
  // ATWO_COST=0 由 test/all.mjs 统一设；主路径不受影响。
  if (process.env.ATWO_COST === '0') {
    return { ok: true, id: '', tokensIn: 0, tokensOut: 0, source: 'off', usd: 0, reason: 'ATWO_COST=0' };
  }
  const o = isObj(opts) ? opts : {};
  const r = isObj(o.askResult) ? o.askResult : {};
  const lane = typeof o.lane === 'string' && o.lane ? o.lane : 'unknown';
  // 通道自己在返回里报了 model（ollama 会报 qwen3:8b）就采它 —— 否则账上全是 default，
  // 一份账看不出是谁花的，等于只记了总数。
  const model = typeof o.model === 'string' && o.model
    ? o.model
    : (typeof r.model === 'string' && r.model ? r.model : 'default');
  const u = usageOf(r, { lane, promptChars: o.promptChars });
  const endedAt = new Date().toISOString();
  const startedAt = typeof o.startedAt === 'string' && o.startedAt
    ? o.startedAt
    : new Date(Date.now() - num(r.elapsedMs)).toISOString();
  const res = appendCost(cwd, {
    taskId: o.taskId, kind: o.kind, lane, model, startedAt, endedAt,
    tokensIn: u.tokensIn, tokensOut: u.tokensOut, calls: 1,
    source: u.source,
    // produced：这次调用到底交付了没有（null = 没传这个信息，老账都是 null）。
    // 没有它，「真测」只等于「模型回了话」—— 一份 0 产出的调用也能进单位代价排序。
    produced: o.produced === true ? true : (o.produced === false ? false : null),
    note: typeof o.note === 'string' && o.note ? o.note : (u.source === 'measured' ? '' : 'token 来源：' + u.source),
  });
  return {
    ok: res.ok, id: res.id, reason: res.reason,
    tokensIn: u.tokensIn, tokensOut: u.tokensOut, source: u.source,
    usd: usdOf(model, u.tokensIn, u.tokensOut),
  };
}
// 本地时间 <yyyyMMddHHmmss>-<4位hex>：前缀可排序，hex 让同一秒的多条不撞号。
function newId(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const hex = Math.floor(Math.random() * 0x10000).toString(16).padStart(4, '0');
  return `${stamp}-${hex}`;
}

// 时间戳坏了就当 0：记账不能因为一个坏参数整条抛掉。
function msOf(rec) {
  const a = Date.parse(rec.startedAt);
  const b = Date.parse(rec.endedAt);
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return b > a ? b - a : 0;
}

// calls 缺省是 1：一条没写调用次数的账至少算一次，不能算成 0 次。
function callsOf(v) {
  if (v === undefined || v === null || v === '') return 1;
  const n = Number(v);
  return Number.isFinite(n) ? n : 1;
}

// 账本行只有一种形状：缺什么补什么，写进去的就一定是能算的账。
function normalize(record, id) {
  const r = isObj(record) ? record : {};
  const tokensIn = num(r.tokensIn);
  const tokensOut = num(r.tokensOut);
  const model = typeof r.model === 'string' && r.model ? r.model : 'default';
  const out = {
    id,
    taskId: typeof r.taskId === 'string' && r.taskId ? r.taskId : 'unknown',
    kind: typeof r.kind === 'string' && r.kind ? r.kind : 'run',
    lane: typeof r.lane === 'string' && r.lane ? r.lane : 'unknown',
    model,
    startedAt: typeof r.startedAt === 'string' ? r.startedAt : '',
    endedAt: typeof r.endedAt === 'string' ? r.endedAt : '',
    tokensIn,
    tokensOut,
    calls: callsOf(r.calls),
    usd: usdOf(model, tokensIn, tokensOut),
  };
  if (typeof r.note === 'string' && r.note) out.note = r.note;   // 没备注就不占字段
  // 2026-11-21：token 来源必须跟着账走。measured / estimated / unknown 混着算就是自欺 ——
  // 读到账的人有权知道这一行是量的还是猜的。
  if (typeof r.source === 'string' && r.source) out.source = r.source;
  // 2026-12-05：程序化/压测写出来的账必须自己说清楚。
  // 实测 11-30 一晚 355 个批次、3032 行账，全是同一秒内的等值行 —— 那种批次的「没留产物」
  // 不是流程漏了产物，而是根本没打算交付。混在交付批次里算孤儿率，等于用压测数据
  // 给真交付定罪。appendCost 读到 ATWO_SYNTHETIC=1 就盖这个章。
  if (r && r.synthetic) out.synthetic = true;
  return out;
}

/**
 * 追加一行账。写盘失败也把原因带出去，调用方只说话不阻断。
 * @param {string} cwd 仓库根
 * @param {object} record {taskId,kind,lane,model,startedAt,endedAt,tokensIn,tokensOut,calls,note?}
 * @returns {{ok:boolean,id:string,reason:string}}
 */
export function appendCost(cwd, record) {
  const id = newId();
  // 幽灵账（2026-12-05 抓到）：lane==='injected' 是「宿主模型就地代跑」，不是花钱的通道。
  // 实测 1656 行全是测试/实验跑出来的，涉及的 490 个批次一个产物目录都没有，
  // 却把「父审是谁」这条统计带偏到「57% 自己判自己」。默认不记；
  // 确实要把宿主 token 当成本时，设 ATWO_INJECTED_COST=1。
  if (record && record.lane === 'injected' && String(process.env.ATWO_INJECTED_COST || '') !== '1') {
    return { ok: true, id, reason: '', skipped: true, why: 'injected 不记真账（宿主代跑，无通道成本）' };
  }
  // 合成批次（压测 / 程序化循环）：按环境变量盖章，对账时单独归类，不与交付批次混算。
  const rec = (record && String(process.env.ATWO_SYNTHETIC || '') === '1')
    ? Object.assign({}, record, { synthetic: true })
    : record;
  try {
    const base = typeof cwd === 'string' && cwd ? cwd : process.cwd();
    const file = path.join(base, COST_FILE);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(normalize(rec, id)) + '\n', 'utf8');
    return { ok: true, id, reason: '' };
  } catch (e) {
    return { ok: false, id, reason: e && e.message ? e.message : String(e) };
  }
}

/**
 * 逐行读账；文件不存在算空账本，坏行只计数不中断。
 * @param {string} cwd 仓库根
 * @returns {{ok:boolean,records:object[],corrupt:number}}
 */
export function readCost(cwd) {
  const base = typeof cwd === 'string' && cwd ? cwd : process.cwd();
  const file = path.join(base, COST_FILE);
  const records = [];
  let corrupt = 0;
  let body;
  try {
    body = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e && e.code === 'ENOENT') return { ok: true, records, corrupt };   // 还没花过钱不是错
    return { ok: false, records, corrupt };
  }
  for (const raw of String(body).split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      corrupt += 1;   // 一行垃圾不能拖垮整本账
      continue;
    }
    if (isObj(obj)) records.push(obj);
    else corrupt += 1;   // 能解析但不是对象，同样算坏账
  }
  return { ok: true, records, corrupt };
}

// 三个维度共用一套累加器，小计才和总额用同一把尺子，不会对不上账。
function blank() {
  return { calls: 0, ms: 0, tokensIn: 0, tokensOut: 0, usd: 0 };
}

function bucketIn(map, key) {
  let b = map.get(key);
  if (!b) {
    b = blank();
    map.set(key, b);
  }
  return b;
}

function add(bucket, rec, ms, usd) {
  bucket.calls += rec.calls;
  bucket.ms += ms;
  bucket.tokensIn += rec.tokensIn;
  bucket.tokensOut += rec.tokensOut;
  bucket.usd += usd;
}

function finish(bucket) {
  return {
    calls: bucket.calls,
    ms: bucket.ms,
    tokensIn: bucket.tokensIn,
    tokensOut: bucket.tokensOut,
    usd: round6(bucket.usd),
  };
}

function shapeOf(map) {
  const out = {};
  for (const [k, b] of map) out[k] = finish(b);
  return out;
}

/**
 * 按 lane / model / taskId 聚合；opts.since 只统计之后开始的账。
 * @param {object[]} records readCost().records
 * @param {{since?:string}} [opts]
 * @returns {{contract:string,total:object,byLane:object,byModel:object,byTask:object}}
 */
export function summarizeCost(records, opts = {}) {
  const list = Array.isArray(records) ? records : [];
  const o = isObj(opts) ? opts : {};
  const since = typeof o.since === 'string' ? Date.parse(o.since) : NaN;
  const hasSince = !Number.isNaN(since);   // since 读不出来就当没设，别把账全筛掉
  const total = blank();
  const lanes = new Map();
  const models = new Map();
  const tasks = new Map();
  const sources = new Map();   // 按 token 来源分账：量的 / 猜的 / 不知道的
  for (const raw of list) {
    const rec = isObj(raw) ? raw : {};
    const model = typeof rec.model === 'string' && rec.model ? rec.model : 'default';
    const lane = typeof rec.lane === 'string' && rec.lane ? rec.lane : 'unknown';
    const taskId = typeof rec.taskId === 'string' && rec.taskId ? rec.taskId : 'unknown';
    if (hasSince) {
      // 归属时间看 startedAt：那是这次派活开始花钱的那一刻；
      // 读不出时间的账在带 since 时不算，宁可少算不误算。
      const t = Date.parse(rec.startedAt);
      if (Number.isNaN(t) || t < since) continue;
    }
    const norm = {
      calls: callsOf(rec.calls),
      tokensIn: num(rec.tokensIn),
      tokensOut: num(rec.tokensOut),
    };
    const ms = msOf(rec);
    const usd = usdOf(model, norm.tokensIn, norm.tokensOut);
    add(total, norm, ms, usd);
    add(bucketIn(lanes, lane), norm, ms, usd);
    add(bucketIn(models, model), norm, ms, usd);
    add(bucketIn(tasks, taskId), norm, ms, usd);
    const src = typeof rec.source === 'string' && rec.source ? rec.source : 'unknown';
    add(bucketIn(sources, src), norm, ms, usd);
  }
  return {
    contract: COST_CONTRACT,
    total: finish(total),
    byLane: shapeOf(lanes),
    byModel: shapeOf(models),
    byTask: shapeOf(tasks),
    bySource: shapeOf(sources),
    // 真测占比：按「次数」算不按钱算 —— 一条 measured 和一条 unknown 花的钱可能一样，
    // 但可信度差一个量级，用钱平均会把这件事抹平。
    measuredShare: total.calls > 0 ? round6((sources.get('measured') ? sources.get('measured').calls : 0) / total.calls) : 0,
  };
}

// 人读的一行账：金额 4 位、时长换秒，单路几厘钱也看得见。
const dollars = (usd) => `$${num(usd).toFixed(4)}`;
const seconds = (ms) => `${(num(ms) / 1000).toFixed(2)}s`;

function dimLine(label, dim) {
  const entries = isObj(dim) ? Object.entries(dim) : [];
  const top = entries
    .map(([k, v]) => [k, isObj(v) ? v : {}])
    .sort((a, b) => num(b[1].usd) - num(a[1].usd))
    .slice(0, 3)
    .map(([k, v]) => `${k}=${dollars(v.usd)}`);
  return top.length ? `${label} ${top.join(' ')}` : `${label} -`;
}

/**
 * 打成人读文本：total 一行 + 三个维度各一行（每维只列最贵的三项）。
 * @param {object} summary summarizeCost 的输出
 * @returns {string}
 */
export function formatCost(summary) {
  const s = isObj(summary) ? summary : {};
  const total = isObj(s.total) ? s.total : {};
  const head = `total calls=${num(total.calls)} ${seconds(total.ms)} in=${num(total.tokensIn)} out=${num(total.tokensOut)} ${dollars(total.usd)}`;
  const src = isObj(s.bySource) ? s.bySource : {};
  const cnt = (k) => num(isObj(src[k]) ? src[k].calls : 0);
  const share = Math.round(num(s.measuredShare) * 100);
  const srcLine = `token 真测 ${share}%  measured=${cnt('measured')} estimated=${cnt('estimated')} unknown=${cnt('unknown')}`;
  const lines = [head, srcLine, dimLine('lane', s.byLane), dimLine('model', s.byModel), dimLine('task', s.byTask)];
  return lines.slice(0, 8).join('\n');   // 上限 8 行，再多就不叫一眼看完
}

// ── OTel GenAI 语义约定（稳定子集）────────────────────────────
//
// 为什么加这一层：账本现在是自定义 jsonl，只有这个仓库的代码能读。
// 换成 OTel 的字段名之后，任何认这套语义的后端都能接 —— 这是「我自己的账」
// 和「别人能用的账」的分界线。改的不是数据，是「谁能读它」。
//
// 只映射稳定字段，不臆造：映射不出来的照原样留在 atwo.* 命名空间里。
export const OTEL_KEYS = {
  time: 'time',
  op: 'gen_ai.operation.name',
  system: 'gen_ai.system',
  model: 'gen_ai.request.model',
  inTok: 'gen_ai.usage.input_tokens',
  outTok: 'gen_ai.usage.output_tokens',
  usd: 'atwo.cost.usd',
};

export function toOtel(row) {
  const r = row && typeof row === 'object' ? row : {};
  const o = {};
  o['time'] = r.at || r.endedAt || '';
  o['gen_ai.operation.name'] = r.kind || 'chat';
  o['gen_ai.system'] = r.lane || 'unknown';
  o['gen_ai.request.model'] = r.model || 'default';
  o['gen_ai.usage.input_tokens'] = num(r.tokensIn);
  o['gen_ai.usage.output_tokens'] = num(r.tokensOut);
  o['atwo.cost.usd'] = Number(r.usd) || 0;
  o['atwo.cost.source'] = r.source || 'unknown';
  o['atwo.cost.task'] = r.taskId || '';
  return o;
}

export function formatOtel(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const cnt = (s) => list.filter((x) => x.source === s).length;
  const L = [];
  L.push('# OTel GenAI 语义（每行一条 span 属性，可直接喂给认这套约定的后端）');
  L.push('# 共 ' + list.length + ' 条 · 真测 ' + cnt('measured') + ' · 估算 ' + cnt('estimated') + ' · 未知 ' + cnt('unknown'));
  for (const r of list) L.push(JSON.stringify(toOtel(r)));
  return L.join(String.fromCharCode(10));
}
