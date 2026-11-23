// lib/blindspots.mjs —— 盲区记忆：把一次评审里被挑出的问题，沉淀成下一次派活前的自查提示。
// 单文件实现，只依赖 node 内建模块；账本按通道（agent）分桶落盘，默认 .atw/blindspots.json。
import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_HINT = '无固定模式，按提示逐条自查';
const MAX_EXAMPLES = 3;
const DEFAULT_LIMIT = 5;
const MAX_ISSUES = 500;

// 类别顺序即匹配优先级：classify 只取第一个命中的类别，不重复计。
// 子项（在哪 / 怎么改）不参与分类，也不单独记一条。
const DEFS = [
  {
    id: 'boundary',
    name: '边界与越界',
    hint: '检查循环上下界、下标与长度比较，确认端点取得到、不会多走一步',
    patterns: [
      /越界/,
      /越位/,
      /边界/,
      /上界/,
      /下界/,
      /下标/,
      /索引/,
      /差一/,
      /溢出/,
      /off[\s_-]?by[\s_-]?one/i,
      /(?:<=|>=)/,
      /循环.{0,6}(?:终止|条件|范围|上界|下界)/,
    ],
  },
  {
    id: 'null',
    name: '空值与缺省',
    hint: '检查 null/undefined/缺考等空值分支，比较与取值前先判空',
    patterns: [
      /null/i,
      /undefined/i,
      /\bnil\b/i,
      /\bnone\b/i,
      /\bnan\b/i,
      /\bfalsy\b/i,
      /空值/,
      /空指针/,
      /空对象/,
      /空数组/,
      /空字符串/,
      /判空/,
      /缺省/,
      /缺失/,
      /缺考/,
      /未定义/,
      /默认值/,
      /可选/,
      /可空/,
    ],
  },
  {
    id: 'type',
    name: '类型与转换',
    hint: '检查隐式类型转换与字符串污染，必要时显式转型或校验入参类型',
    patterns: [
      /类型/,
      /字符串/,
      /强转/,
      /隐式/,
      /拼接/,
      /污染/,
      /转换/,
      /parseInt/,
      /parseFloat/,
      /Number\(/,
      /浮点/,
      /精度/,
      /\btypeof\b/i,
      /\btype\b/i,
    ],
  },
  { id: 'other', name: '其他', hint: DEFAULT_HINT, patterns: [], recordable: false },
];

const CAT_IDS = DEFS.map((c) => c.id);
const CAT_BY_ID = new Map(DEFS.map((c) => [c.id, c]));

function findCat(id) {
  return CAT_BY_ID.get(id) || { id, name: id, hint: DEFAULT_HINT, patterns: [], recordable: true };
}

function isRecordable(item) {
  return !!item && item.category !== 'other' && item.recordable !== false;
}

function asOpts(v) {
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
}

// 兼容 (file) / ({file}) / (a, b) 三种调用形状。
function fileFrom(a, b) {
  if (typeof a === 'string' && a) return a;
  if (a && typeof a === 'object' && typeof a.file === 'string' && a.file) return a.file;
  if (typeof b === 'string' && b) return b;
  if (b && typeof b === 'object' && typeof b.file === 'string' && b.file) return b.file;
  return null;
}

function defaultFile() {
  return path.join(process.cwd(), '.atw', 'blindspots.json');
}

export function CATEGORIES() {
  return DEFS.map((c) => ({
    id: c.id,
    name: c.name,
    hint: c.hint,
    recordable: c.id !== 'other',
    patterns: c.patterns.map((re) => re.source),
  }));
}

export function classify(text) {
  const s =
    typeof text === 'string'
      ? text
      : text && typeof text === 'object' && typeof text.text === 'string'
        ? text.text
        : '';
  const src = String(s == null ? '' : s);
  for (const c of DEFS) {
    for (const re of c.patterns) {
      if (re.test(src)) return { id: c.id, name: c.name, hint: c.hint, recordable: c.id !== 'other' };
    }
  }
  return { id: 'other', name: '其他', hint: DEFAULT_HINT, recordable: false };
}

// 只认「编号项」是独立问题：**1. xxx** / 1. xxx / 1) xxx / 1、xxx / ### 1. xxx
const NUMBERED = /^\s*(?:[-*+]\s+)?(?:#{1,6}\s*)?(?:\*\*|__)?\s*(\d{1,3})\s*[.、):：]\s*(.+?)\s*(?:\*\*|__)?\s*$/;
// 编号项下面的「在哪 / 怎么改」等子项不是独立问题。
const SUBHEAD = /^(?:在哪|怎么改|位置|修复|建议|原因|证据|影响|说明)\s*[：:]/;

function cleanText(value) {
  return String(value == null ? '' : value)
    .replace(/^\s*[*_`>#]+\s*/, '')
    .replace(/\s*[*_`#]+\s*$/, '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s:：.、,，;；)）\-]+/, '')
    .replace(/[\s:：.、,，;；\-]+$/, '')
    .trim();
}

export function extractIssues(reviewText) {
  const text = String(reviewText == null ? '' : reviewText).replace(/\r\n?/g, '\n');
  const issues = [];
  const seen = new Set();
  for (const raw of text.split('\n')) {
    const m = NUMBERED.exec(raw);
    if (!m) continue;
    const cleaned = cleanText(m[2]);
    if (!cleaned) continue;
    if (SUBHEAD.test(cleaned)) continue;
    const cat = classify(cleaned);
    const key = cat.id + '\u0000' + cleaned;
    if (seen.has(key)) continue;
    seen.add(key);
    issues.push({
      text: cleaned,
      category: cat.id,
      name: cat.name,
      hint: cat.hint,
      recordable: cat.id !== 'other',
    });
    if (issues.length >= MAX_ISSUES) break;
  }
  return issues;
}

function emptyDb() {
  return { version: 1, updatedAt: '', agents: {} };
}

function normalizeAgent(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const counts = {};
  const examples = {};
  const rawCounts = src.counts && typeof src.counts === 'object' ? src.counts : {};
  for (const id of Object.keys(rawCounts)) {
    const n = Number(rawCounts[id]);
    if (Number.isFinite(n) && n > 0) counts[id] = Math.floor(n);
  }
  const rawExamples = src.examples && typeof src.examples === 'object' ? src.examples : {};
  for (const id of Object.keys(rawExamples)) {
    const list = Array.isArray(rawExamples[id]) ? rawExamples[id] : [];
    examples[id] = list.filter((x) => typeof x === 'string' && x).slice(-MAX_EXAMPLES);
  }
  return { counts, examples, lastSeen: src.lastSeen || null };
}

// load(file) / load({file})
export function load(a, b) {
  const file = fileFrom(a, b) || defaultFile();
  const db = emptyDb();
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return db;
  }
  if (!raw || !raw.trim()) return db;
  let parsed;
  try {
    parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch {
    return db;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return db;
  if (Number.isFinite(Number(parsed.version))) db.version = Number(parsed.version);
  if (parsed.updatedAt) db.updatedAt = parsed.updatedAt;
  const agents = parsed.agents && typeof parsed.agents === 'object' ? parsed.agents : {};
  for (const key of Object.keys(agents)) {
    if (!key) continue;
    db.agents[key] = normalizeAgent(agents[key]);
  }
  return db;
}

// save(file, data) / save(data, {file}) / save(data, file)
export function save(a, b) {
  let file = null;
  let data = null;
  if (typeof a === 'string') {
    file = a;
    data = b;
  } else {
    data = a;
    file = fileFrom(b, null) || fileFrom(data, null);
  }
  const src = data && typeof data === 'object' ? data : emptyDb();
  const out = {
    version: Number.isFinite(Number(src.version)) ? Number(src.version) : 1,
    agents: src.agents && typeof src.agents === 'object' ? src.agents : {},
    updatedAt: new Date().toISOString(),
  };
  const target = file || defaultFile();
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
  } catch {
    /* 目录已存在或无权限时交给 writeFileSync 报错 */
  }
  fs.writeFileSync(target, JSON.stringify(out, null, 2), 'utf8');
  return target;
}

export function record(input, opts) {
  const args = asOpts(input);
  const options = asOpts(opts);
  const agent = String(args.agent || options.agent || '').trim();
  const reviewText = args.reviewText != null ? args.reviewText : args.text != null ? args.text : '';
  const file = fileFrom(options, args) || defaultFile();
  if (!agent) return 0;

  // 「其他」类不记账，避免噪音撑爆账本；没有编号项时什么都不记。
  const hits = extractIssues(reviewText).filter((it) => isRecordable(it));
  if (!hits.length) return 0;

  const db = load(file);
  const bucket = db.agents[agent] || (db.agents[agent] = { counts: {}, examples: {}, lastSeen: null });
  if (!bucket.counts || typeof bucket.counts !== 'object') bucket.counts = {};
  if (!bucket.examples || typeof bucket.examples !== 'object') bucket.examples = {};

  for (const hit of hits) {
    const id = hit.category;
    bucket.counts[id] = (Number(bucket.counts[id]) || 0) + 1;
    const list = Array.isArray(bucket.examples[id]) ? bucket.examples[id] : (bucket.examples[id] = []);
    if (hit.text && !list.includes(hit.text)) list.push(hit.text);
    while (list.length > MAX_EXAMPLES) list.shift(); // 例子最多留 3 条
  }

  const now = new Date().toISOString();
  bucket.lastSeen = now;
  db.updatedAt = now;
  save(file, db);
  return hits.length;
}

export function recall(agent, opts, extra) {
  let who = agent;
  let options = asOpts(opts);
  let other = extra;
  if (who && typeof who === 'object') {
    options = asOpts(who);
    who = who.agent;
    other = opts;
  }
  const file = fileFrom(options, other) || defaultFile();
  const db = load(file);
  const bucket = db.agents[String(who == null ? '' : who)];
  if (!bucket || !bucket.counts || typeof bucket.counts !== 'object') return [];

  const examples = bucket.examples || {};
  const rows = [];

  for (const c of DEFS) {
    if (c.id === 'other') continue;
    const n = Number(bucket.counts[c.id]) || 0;
    if (n <= 0) continue;
    rows.push({
      id: c.id,
      name: c.name,
      hint: c.hint,
      count: n,
      examples: (Array.isArray(examples[c.id]) ? examples[c.id] : []).slice(-MAX_EXAMPLES),
    });
  }

  // 账本里可能有历史类别（当前定义里没有），也要带出来，不能悄悄吞掉。
  for (const id of Object.keys(bucket.counts)) {
    if (CAT_IDS.includes(id) || id === 'other') continue;
    const n = Number(bucket.counts[id]) || 0;
    if (n <= 0) continue;
    const c = findCat(id);
    rows.push({
      id,
      name: c.name,
      hint: c.hint,
      count: n,
      examples: (Array.isArray(examples[id]) ? examples[id] : []).slice(-MAX_EXAMPLES),
    });
  }

  rows.sort((x, y) => y.count - x.count || CAT_IDS.indexOf(x.id) - CAT_IDS.indexOf(y.id));
  return rows;
}

export function renderBlock(agent, opts) {
  const options = asOpts(opts);
  const rawLimit = options.limit == null ? DEFAULT_LIMIT : Number(options.limit);
  const limit = Number.isFinite(rawLimit) ? Math.max(0, Math.floor(rawLimit)) : DEFAULT_LIMIT;
  const items = recall(agent, { file: options.file }, options.file).slice(0, limit);
  if (!items.length) return '';

  const lines = [
    '## 过往盲区（自查提示，不是任务要求）',
    '下面是同类评审在这个通道上反复被挑出的问题，动手前先自查：',
  ];
  for (const it of items) {
    const example = it.examples.length ? '；例：' + it.examples[it.examples.length - 1] : '';
    lines.push('- ' + it.name + '（被挑出 ' + it.count + ' 次）' + example);
  }
  lines.push('以上只是提醒，不是任务要求；以当前任务说明为准。');
  return lines.join('\n') + '\n';
}
