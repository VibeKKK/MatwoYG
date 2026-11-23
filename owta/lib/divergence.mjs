// owta/lib/divergence.mjs —— 把「同一个用例上的字面分歧」变成「人只需回答一次的决策点」。
//
// 一条边界对应一件真事：
//   1) 字面不同 ≠ 行为不同：'-1 KB' 与 '-00:01:30' 都是「保留负号」。按字面分组，一个问题
//      会炸成九个选项，人反而答不了。
//   2) 单行为不算决策点：两个 agent 只是写法不同（'1h 1m 1s' vs '01:01:01'）时进 formatOnly，
//      既不提问，也不静默丢 —— 静默丢掉的东西，下次会以同样的样子回来。
//   3) 多选项也要给推荐：只认「恰好两种」的写法会在三种行為时哑火。
//   4) 同议题 + 同推荐才合并：bytes 的负数是「保留负号」、percent 的负数是「报错」，
//      合成一个答案就把两边都教错了；反过来 formatBytes / formatDuration 的负数只该问一次。

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

// 只有整串都是这些符号才算占位符（'—' 是破折号，不是负号）。
const PLACEHOLDER_RE = /^(?:[—–\-_=*·.\s]+|[?？]+|n\/a|na|null|undefined|nil|none|nan)$/i;

const DUR_PART_RE = /(\d+(?:\.\d+)?)\s*(毫秒|milliseconds?|ms|小时|hours?|hrs?|hr|h|分钟|minutes?|mins?|min|秒|seconds?|secs?|sec|m|s)(?![a-z])/gi;
const BYTE_RE = /^(\d+(?:\.\d+)?)\s*(bytes?|[kmgt]i?b|b)$/i;
const CLOCK_RE = /^(\d{1,4}):(\d{2})(?::(\d{2}(?:\.\d+)?))?$/;
const PERCENT_RE = /^([-+]?\d+(?:\.\d+)?)\s*%$/;
const NUMBER_RE = /^[-+]?\d+(?:\.\d+)?$/;

const BYTE_SCALE = {
  b: 1, byte: 1, bytes: 1,
  kb: 1024, kib: 1024,
  mb: 1048576, mib: 1048576,
  gb: 1073741824, gib: 1073741824,
  tb: 1099511627776, tib: 1099511627776,
};

const TOPIC_RULES = [
  [/负数|负值|负号|negative|minus/i, '负数'],
  [/非数字|非数|nan|not\s*a\s*number/i, '非数字'],
  [/无穷|infinity|\binf\b/i, '无穷'],
  [/空|null|undefined|缺省|缺失|empty/i, '空值'],
  [/零|zero|\b0\b/, '零值'],
  [/小数|精度|舍入|round|precision|fraction/i, '精度'],
  [/溢出|超大|大数|overflow|too\s*big/i, '溢出'],
  [/正数|positive/i, '正数'],
  [/单位|unit/i, '单位'],
];

// 行为的好坏次序：报错最诚实，保留负号保住了信息，占位符不伪装成数据，静默夹成 0 最糟。
// 数字越小越优先。
function rankOf(behavior) {
  const b = String(behavior == null ? '' : behavior);
  if (/报错|抛|throw|error/i.test(b)) return 0;
  if (/保留负号/.test(b)) return 1;
  if (/占位符|^nan$|空值|undefined|null/i.test(b)) return 3;
  if (/夹成|归零|clamp|归零/.test(b)) return 4;
  return 2;
}

function whyOf(behavior) {
  const b = String(behavior == null ? '' : behavior);
  if (/报错/.test(b)) return '出错比编一个数更诚实，调用方还能自己兜底';
  if (/保留负号/.test(b)) return '负数是真信息，夹成 0 就把信息丢了';
  if (/占位符|^nan$|空值|undefined|null/i.test(b)) return '占位符不伪装成数据，但调用方要多一步判断';
  if (/夹成|归零|clamp/.test(b)) return '静默夹成 0 最省事，但会掩盖输入错误';
  return '它和其它选项差得最远，选它最容易被解释清楚';
}

function letterOf(i) {
  return i < LETTERS.length ? LETTERS[i] : 'Z' + (i + 1);
}

function trimNum(n) {
  if (!Number.isFinite(n)) return String(n);
  return String(Math.round(n * 1e6) / 1e6);
}

function literalOf(v) {
  if (typeof v === 'string') return v.trim();
  if (v === null) return 'null';
  if (v === undefined) return 'undefined';
  if (typeof v === 'number') return Number.isNaN(v) ? 'NaN' : String(v);
  if (typeof v === 'bigint') return String(v) + 'n';
  if (typeof v === 'symbol') return v.toString();
  if (typeof v === 'function') return '[function]';
  if (typeof v === 'boolean') return String(v);
  try {
    const s = JSON.stringify(v);
    return s === undefined ? String(v) : s;
  } catch {
    return String(v);
  }
}

function errText(e) {
  if (!e) return '抛出错误';
  if (typeof e !== 'object') return String(e);
  const name = e.name ? String(e.name) : 'Error';
  const msg = e.message == null ? '' : String(e.message);
  return msg ? name + ': ' + msg : name;
}

function isNegative(s) {
  // 负号只认 ASCII '-' 与数学减号 '−'；破折号 '—'、'–' 是占位符，不是负号。
  return /[-−]\s*\d/.test(s) || /^[-−]\s*[A-Za-z¥$€￥]/.test(s);
}

function isAllZero(s) {
  const nums = s.match(/\d+(?:\.\d+)?/g);
  if (!nums || !nums.length) return false;
  return nums.every((n) => Number(n) === 0);
}

/** 把「同值的不同写法」折成同一个数：'1h 1m 1s' 与 '01:01:01' 都是 3661 秒。 */
function canonicalOf(s) {
  let m = s.match(CLOCK_RE);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const c = m[3] == null ? null : Number(m[3]);
    const secs = c == null ? a * 60 + b : a * 3600 + b * 60 + c;
    return { n: secs, unit: '秒' };
  }
  const parts = Array.from(s.matchAll(DUR_PART_RE));
  if (parts.length) {
    let secs = 0;
    for (const p of parts) {
      const n = Number(p[1]);
      const u = String(p[2]).toLowerCase();
      if (/^(毫秒|ms|millisecond)/.test(u)) secs += n / 1000;
      else if (/^(小时|时|h|hr|hour)/.test(u)) secs += n * 3600;
      else if (/^(分钟|分|m|min|minute)/.test(u)) secs += n * 60;
      else secs += n;
    }
    return { n: secs, unit: '秒' };
  }
  m = s.match(BYTE_RE);
  if (m) {
    const scale = BYTE_SCALE[String(m[2]).toLowerCase()] || 1;
    return { n: Number(m[1]) * scale, unit: '字节' };
  }
  m = s.match(PERCENT_RE);
  if (m) return { n: Number(m[1]), unit: '%' };
  m = s.match(NUMBER_RE);
  if (m) return { n: Number(s), unit: '' };
  return null;
}

/** 一个输出值「行为上是什么」—— 这是分组的唯一依据，故意不看字面。 */
function classifyValue(v) {
  if (v === null || v === undefined) return '空值';
  if (typeof v === 'number') {
    if (Number.isNaN(v)) return 'NaN';
    if (v < 0) return '保留负号';
    if (v === 0) return '夹成 0';
    return '给出 ' + trimNum(v);
  }
  if (typeof v === 'boolean') return '给出 ' + v;
  if (typeof v !== 'string') return '给出 ' + literalOf(v);

  const s = v.trim();
  if (!s) return '空值';
  if (PLACEHOLDER_RE.test(s)) return '占位符';
  if (isNegative(s)) return '保留负号';
  if (isAllZero(s)) return '夹成 0';
  const c = canonicalOf(s);
  if (c) return '给出 ' + trimNum(c.n) + c.unit;
  return '原样输出 ' + s.replace(/\s+/g, '');
}

function moduleOf(p) {
  if (!p || typeof p !== 'object') return p;
  for (const k of ['fn', 'mod', 'module', 'impl', 'api']) {
    if (Object.prototype.hasOwnProperty.call(p, k)) return p[k];
  }
  return p;
}

function fnNameOf(c, name) {
  if (c && typeof c.fn === 'string' && c.fn) return c.fn;
  if (c && typeof c.function === 'string' && c.function) return c.function;
  const m = String(name == null ? '' : name).match(/^[A-Za-z_$][\w$]*/);
  if (m) return m[0];
  const first = String(name == null ? '' : name).trim().split(/\s+/)[0];
  return first || '?';
}

/** 议题 = 用例名去掉函数名之后的「问的是哪一类输入」。同一议题才可能合成一个决策点。 */
function topicOf(name, fn) {
  const full = String(name == null ? '' : name);
  let rest = full;
  if (fn && rest.startsWith(fn)) rest = rest.slice(fn.length);
  rest = rest.trim();
  for (const [re, label] of TOPIC_RULES) {
    if (rest && re.test(rest)) return label;
  }
  for (const [re, label] of TOPIC_RULES) {
    if (re.test(full)) return label;
  }
  const first = rest.split(/[\s,，、:：()（）[\]【】]+/).filter(Boolean)[0] || '';
  if (!first) return '一般';
  if (/^[-+]?\d+(?:\.\d+)?$/.test(first)) return '一般数值';
  return first;
}

/** 从选项集里算推荐：先比好坏次序，再比有多少 agent 这么做，最后按出现先后。 */
function pickBestBehavior(options) {
  let best = null;
  for (let i = 0; i < options.length; i += 1) {
    const o = options[i] || {};
    const score = [rankOf(o.behavior), -(Array.isArray(o.agents) ? o.agents.length : 0), i];
    if (!best || cmpScore(score, best.score) < 0) best = { o, score };
  }
  return best ? String(best.o.behavior) : '';
}

function cmpScore(a, b) {
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

function questionOf(scope, topic) {
  const s = scope || '这个函数';
  const t = topic || '这种输入';
  return s + ' 在「' + t + '」时该给出什么？';
}

/**
 * 逐用例、逐产物跑一遍，只有「同一用例上字面不一致」才算分歧。
 * 返回 { divergences }，每条带 name / fn / topic / groups[{behavior, agents, examples}]。
 */
export function groupByBehavior(products, cases) {
  const ps = Array.isArray(products) ? products.filter((p) => p != null) : [];
  const cs = Array.isArray(cases) ? cases.filter((c) => c != null) : [];
  const divergences = [];

  for (const c of cs) {
    const name = String(c.name == null ? '' : c.name);
    const fn = fnNameOf(c, name);
    const topic = topicOf(name, fn);
    const runs = [];
    const seenAgents = new Set();

    for (let i = 0; i < ps.length; i += 1) {
      const p = ps[i];
      const agent = p && typeof p === 'object' && p.agent != null ? String(p.agent) : 'a' + i;
      if (seenAgents.has(agent)) continue;
      seenAgents.add(agent);

      const mod = moduleOf(p);
      let value;
      let err = null;
      try {
        if (typeof c.call !== 'function') throw new TypeError('case 没有 call');
        value = c.call(mod, p, agent);
      } catch (e) {
        err = e || new Error('throw');
      }
      const raw = err ? errText(err) : literalOf(value);
      runs.push({ agent, raw, behavior: err ? '报错' : classifyValue(value), err });
    }

    // 字面一样就不算分歧 —— 这时连 formatOnly 都不该出现（根本没人做出第二种样子）。
    if (new Set(runs.map((r) => r.raw)).size < 2) continue;

    const groups = [];
    for (const r of runs) {
      let g = groups.find((x) => x.behavior === r.behavior);
      if (!g) {
        g = { behavior: r.behavior, agents: [], examples: [], outputs: [] };
        groups.push(g);
      }
      if (!g.agents.includes(r.agent)) g.agents.push(r.agent);
      if (!g.examples.includes(r.raw)) g.examples.push(r.raw);
      g.outputs.push({ agent: r.agent, value: r.raw });
    }

    divergences.push({
      name,
      fn,
      topic,
      agents: runs.map((r) => r.agent),
      outputs: runs.map((r) => ({ agent: r.agent, value: r.raw })),
      groups,
    });
  }

  return { divergences };
}

function resolveRecommend(raw, options) {
  let rb = raw.recommendBehavior || raw.recommendedBehavior || '';
  if (!rb && raw.recommend && typeof raw.recommend === 'object' && raw.recommend.behavior) {
    rb = String(raw.recommend.behavior);
  }
  if (!rb && typeof raw.recommend === 'number' && options[raw.recommend]) {
    rb = String(options[raw.recommend].behavior);
  }
  if (!rb && typeof raw.recommend === 'string' && raw.recommend) {
    const s = raw.recommend.trim();
    if (/^[A-Za-z]$/.test(s) && options.length) {
      const i = LETTERS.indexOf(s.toUpperCase());
      if (i >= 0 && options[i]) rb = String(options[i].behavior);
    } else if (options.some((o) => o.behavior === s)) {
      rb = s;
    }
  }
  if (rb && !options.some((o) => o.behavior === rb)) rb = '';
  if (!rb) rb = pickBestBehavior(options);
  return rb;
}

function normalizeDraft(raw) {
  // 允许直接把 groupByBehavior 的分歧条目（带 groups、没有 options）喂进来：
  // 两条路都归到同一份草稿形状，merge 的判据才只有一条。
  const src = Array.isArray(raw.options) ? raw.options
    : Array.isArray(raw.groups) ? raw.groups : [];
  const options = [];
  for (const o of src) {
    const behavior = typeof o === 'string' ? o : String((o && (o.behavior ?? o.name)) ?? '');
    if (!behavior) continue;
    let opt = options.find((x) => x.behavior === behavior);
    if (!opt) {
      opt = { behavior, examples: [], agents: [] };
      options.push(opt);
    }
    if (o && typeof o === 'object') {
      for (const ex of Array.isArray(o.examples) ? o.examples : []) {
        const s = literalOf(ex);
        if (!opt.examples.includes(s)) opt.examples.push(s);
      }
      for (const a of Array.isArray(o.agents) ? o.agents : []) {
        const s = String(a);
        if (!opt.agents.includes(s)) opt.agents.push(s);
      }
    }
  }
  const name = raw.name != null ? String(raw.name) : '';
  const fn = typeof raw.fn === 'string' && raw.fn ? raw.fn : fnNameOf(raw, name);
  let topic = raw.topic != null ? String(raw.topic) : raw.issue != null ? String(raw.issue) : raw.subject != null ? String(raw.subject) : '';
  if (!topic && name) topic = topicOf(name, fn);
  let scope = typeof raw.scope === 'string' ? raw.scope
    : typeof raw.fn === 'string' && raw.fn ? raw.fn
      : typeof raw.function === 'string' ? raw.function
        : '';
  if (!scope && name) scope = fn && fn !== '?' && name.startsWith(fn) ? fn : name;
  const covers = Array.isArray(raw.covers) ? raw.covers.map(String)
    : Array.isArray(raw.cases) ? raw.cases.map(String) : [];
  return {
    scope,
    topic,
    covers,
    options,
    recommendBehavior: resolveRecommend(raw, options),
    question: raw.question,
    why: raw.why,
  };
}

function unionStrings(a, b) {
  const out = Array.isArray(a) ? a.slice() : [];
  for (const x of Array.isArray(b) ? b : []) if (!out.includes(x)) out.push(x);
  return out;
}

function unionOptions(a, b) {
  const out = (Array.isArray(a) ? a : []).map((o) => ({ behavior: o.behavior, examples: o.examples.slice(), agents: o.agents.slice() }));
  for (const o of Array.isArray(b) ? b : []) {
    let t = out.find((x) => x.behavior === o.behavior);
    if (!t) {
      t = { behavior: o.behavior, examples: [], agents: [] };
      out.push(t);
    }
    for (const ex of o.examples) if (!t.examples.includes(ex)) t.examples.push(ex);
    for (const ag of o.agents) if (!t.agents.includes(ag)) t.agents.push(ag);
  }
  return out;
}

function joinScope(a, b) {
  const parts = [];
  for (const s of [a, b]) {
    for (const x of String(s == null ? '' : s).split(/\s*\/\s*/)) {
      const t = x.trim();
      if (t && !parts.includes(t)) parts.push(t);
    }
  }
  return parts.join(' / ');
}

function finalizeDecision(d) {
  const options = [];
  for (const o of Array.isArray(d.options) ? d.options : []) {
    const opt = typeof o === 'string' ? { behavior: o, examples: [], agents: [] } : {
      behavior: String((o && (o.behavior ?? o.name)) == null ? '' : (o.behavior ?? o.name)),
      examples: Array.isArray(o && o.examples) ? o.examples.slice() : [],
      agents: Array.isArray(o && o.agents) ? o.agents.slice() : [],
    };
    if (!opt.behavior) continue;
    const same = options.find((x) => x.behavior === opt.behavior);
    if (!same) {
      options.push(opt);
      continue;
    }
    for (const ex of opt.examples) if (!same.examples.includes(ex)) same.examples.push(ex);
    for (const a of opt.agents) if (!same.agents.includes(a)) same.agents.push(a);
  }

  for (const o of options) if (!o.examples.length) o.examples.push(o.behavior);

  let rb = d.recommendBehavior && options.some((o) => o.behavior === d.recommendBehavior) ? String(d.recommendBehavior) : '';
  if (!rb) rb = resolveRecommend(d, options);
  if (!rb && options.length) rb = options[0].behavior;

  const withLetters = options.map((o, i) => ({
    behavior: o.behavior,
    examples: o.examples,
    agents: o.agents,
    letter: letterOf(i),
    label: letterOf(i),
    recommended: o.behavior === rb,
  }));
  const idx = withLetters.findIndex((o) => o.behavior === rb);
  const scope = String(d.scope == null ? '' : d.scope);
  const topic = String(d.topic == null ? '' : d.topic);

  return {
    scope,
    topic,
    covers: Array.from(new Set(Array.isArray(d.covers) ? d.covers : [])),
    options: withLetters,
    recommend: idx >= 0 ? letterOf(idx) : 'A',
    recommendIndex: idx >= 0 ? idx : 0,
    recommendBehavior: idx >= 0 ? rb : (withLetters[0] ? withLetters[0].behavior : ''),
    question: d.question || questionOf(scope, topic),
    why: d.why || whyOf(idx >= 0 ? rb : ''),
    agents: Array.from(new Set(withLetters.flatMap((o) => o.agents))),
    key: topic + '|' + (idx >= 0 ? rb : ''),
  };
}

function flattenArgs(args) {
  const out = [];
  for (const a of args) {
    if (!a) continue;
    if (Array.isArray(a)) out.push(...a);
    else if (Array.isArray(a.decisions)) out.push(...a.decisions);
    else if (typeof a === 'object') out.push(a);
  }
  return out;
}

/**
 * 第二步归并：把「同议题 + 同推荐答案」的桶合成一个决策点。
 * 同议题但推荐不同绝不合并 —— 否则推荐语答非所问。
 */
export function mergeDecisions(...args) {
  const list = flattenArgs(args);
  const order = [];
  const byKey = new Map();

  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const d = normalizeDraft(raw);
    const key = d.topic + '|' + d.recommendBehavior;
    const t = byKey.get(key);
    if (!t) {
      byKey.set(key, d);
      order.push(d);
      continue;
    }
    t.scope = joinScope(t.scope, d.scope);
    t.covers = unionStrings(t.covers, d.covers);
    t.options = unionOptions(t.options, d.options);
  }

  return order.map(finalizeDecision);
}

/**
 * 先按「函数名 + 议题」分桶，再把「同议题 + 同推荐答案」的桶合成决策点。
 * 只有一个行为的用例不进决策点，但也不许静默消失 —— 它们进 formatOnly。
 */
export function splitByBehavior(input) {
  const list = Array.isArray(input) ? input
    : input && Array.isArray(input.divergences) ? input.divergences : [];
  const formatOnly = [];
  const buckets = new Map();

  for (const d of list) {
    if (!d || typeof d !== 'object') continue;
    const name = String(d.name == null ? '' : d.name);
    const fn = typeof d.fn === 'string' && d.fn ? d.fn : fnNameOf(d, name);
    const topic = d.topic != null ? String(d.topic) : topicOf(name, fn);
    const groups = Array.isArray(d.groups)
      ? d.groups.filter((g) => g && typeof g.behavior === 'string' && g.behavior)
      : [];

    if (groups.length < 2) {
      formatOnly.push({ ...d, name, fn, topic, reason: '行为一致，只是字面不同' });
      continue;
    }

    const key = fn + '::' + topic;
    let b = buckets.get(key);
    if (!b) {
      b = { scopeList: [], topic, covers: [], options: [] };
      buckets.set(key, b);
    }
    if (!b.scopeList.includes(fn)) b.scopeList.push(fn);
    if (!b.covers.includes(name)) b.covers.push(name);

    for (const g of groups) {
      let o = b.options.find((x) => x.behavior === g.behavior);
      if (!o) {
        o = { behavior: g.behavior, examples: [], agents: [] };
        b.options.push(o);
      }
      for (const ex of Array.isArray(g.examples) ? g.examples : []) {
        if (!o.examples.includes(ex)) o.examples.push(ex);
      }
      for (const a of Array.isArray(g.agents) ? g.agents : []) {
        const s = String(a);
        if (!o.agents.includes(s)) o.agents.push(s);
      }
    }
  }

  const drafts = [];
  for (const b of buckets.values()) {
    drafts.push({
      scope: b.scopeList.join(' / '),
      topic: b.topic,
      covers: b.covers.slice(),
      options: b.options.map((o) => ({ behavior: o.behavior, examples: o.examples.slice(), agents: o.agents.slice() })),
    });
  }

  return { decisions: mergeDecisions(drafts), formatOnly };
}

function normalizeRenderInput(input, extra) {
  if (Array.isArray(input)) {
    return {
      decisions: input.filter((d) => d && typeof d === 'object'),
      formatOnly: Array.isArray(extra) ? extra : (extra && extra.formatOnly) || [],
    };
  }
  if (input && Array.isArray(input.decisions)) {
    return { decisions: input.decisions.filter((d) => d && typeof d === 'object'), formatOnly: Array.isArray(input.formatOnly) ? input.formatOnly : [] };
  }
  if (input && typeof input === 'object') {
    return { decisions: [input], formatOnly: [] };
  }
  return { decisions: [], formatOnly: [] };
}

/** 渲染成人要看的一张问答题：每个决策点一条，选项带例子，推荐单独一行。 */
export function renderDecisions(input, extra) {
  const { decisions, formatOnly } = normalizeRenderInput(input, extra);
  const lines = [];

  if (!decisions.length) {
    lines.push('没有需要人拍板的决策点。');
    if (formatOnly.length) lines.push('另有 ' + formatOnly.length + ' 个用例字面不同但行为一致，不算决策点。');
    return lines.join('\n');
  }

  lines.push('共 ' + decisions.length + ' 个决策点，每个只需一个答案：');
  decisions.forEach((raw, i) => {
    const d = finalizeDecision(raw);
    lines.push('');
    lines.push('### ' + (i + 1) + '. ' + d.scope + ' · ' + d.topic);
    lines.push('问题：' + d.question);
    if (d.covers.length) lines.push('覆盖用例：' + d.covers.join('、'));
    lines.push('选项：');
    for (const o of d.options) {
      const ex = o.examples && o.examples.length ? '（例：' + o.examples.slice(0, 3).join(' / ') + '）' : '';
      lines.push('- ' + o.letter + '. ' + o.behavior + ex + (o.letter === d.recommend ? ' ← 推荐' : ''));
    }
    const rec = d.options.find((o) => o.letter === d.recommend);
    lines.push('推荐：' + d.recommend + (rec ? '. ' + rec.behavior : '') + (d.why ? ' —— ' + d.why : ''));
  });

  if (formatOnly.length) {
    lines.push('');
    lines.push('另有 ' + formatOnly.length + ' 个用例字面不同但行为一致，不算决策点。');
  }

  return lines.join('\n');
}
