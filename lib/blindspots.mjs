// lib/blindspots.mjs
// 把一次评审里被挑出的问题，沉淀成下一次派活前的自查提示。
// 账本按通道（agent）分开记，落盘 JSON，可跨进程读回。

import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_HINT = '无固定模式，按提示逐条自查';

// 类别顺序即匹配优先级：取第一个命中的类别，不重复计数。
const CATS = [
  {
    id: 'boundary',
    name: '边界与越界',
    hint: '检查循环上下界、下标与长度比较，确认端点取得到、不会多走一步',
    match: [
      /越界/,
      /边界/,
      /上界/,
      /下界/,
      /下标/,
      /索引/,
      /off[\s_-]?by[\s_-]?one/i,
      /(?:<=|>=)/,
      /循环.{0,6}(?:终止|条件|范围|上界|下界)/,
    ],
  },
  {
    id: 'null',
    name: '空值与缺省',
    hint: '检查 null/undefined/缺考等空值分支，比较与取值前先判空',
    match: [
      /null/i,
      /undefined/i,
      /\bnil\b/i,
      /\bnone\b/i,
      /NaN/,
      /空值/,
      /空指针/,
      /缺考/,
      /未定义/,
    ],
  },
  {
    id: 'type',
    name: '类型与转换',
    hint: '检查隐式类型转换与字符串污染，必要时显式转型或校验入参类型',
    match: [
      /类型/,
      /字符串/,
      /强转/,
      /隐式/,
      /parseInt/,
      /parseFloat/,
      /Number\(/,
      /浮点/,
      /精度/,
      /\btypeof\b/i,
      /\btype\b/i,
    ],
  },
  { id: 'other', name: '其他', hint: DEFAULT_HINT, match: [] },
];

const CAT_IDS = CATS.map((c) => c.id);

function findCat(id) {
  for (const c of CATS) if (c.id === id) return c;
  return { id, name: id, hint: DEFAULT_HINT, match: [] };
}

function asOpts(v) {
  return v && typeof v === 'object' ? v : {};
}

export function CATEGORIES() {
  return CATS.map((c) => ({
    id: c.id,
    name: c.name,
    hint: c.hint,
    patterns: c.match.map((re) => re.source),
  }));
}

export function classify(text) {
  const s = typeof text === 'string'
    ? text
    : (text && typeof text === 'object' && typeof text.text === 'string' ? text.text : '');
  const src = String(s == null ? '' : s);
  for (const c of CATS) {
    for (const re of c.match) {
      if (re.test(src)) return { id: c.id, name: c.name, hint: c.hint };
    }
  }
  return { id: 'other', name: '其他', hint: DEFAULT_HINT };
}

// 只认「编号标题」，如 `**1. 越界**` / `2、空值`；子项（- 在哪 / - 怎么改）不算独立问题。
const HEAD_RE = /^\s*(?:\*\*|__)?\s*(\d{1,3})\s*[.、．)]\s*(.+?)\s*(?:\*\*|__)?\s*$/;

function cleanHead(body) {
  return String(body)
    .replace(/\s*(?:\*\*|__)\s*$/, '')
    .replace(/^[\s*_]+/, '')
    .replace(/[:：]\s*$/, '')
    .trim();
}

export function extractIssues(reviewText) {
  const src = String(reviewText == null ? '' : reviewText).replace(/\r\n?/g, '\n');
  const out = [];
  for (const line of src.split('\n')) {
    const m = HEAD_RE.exec(line);
    if (!m) continue;
    const text = cleanHead(m[2]);
    if (!text) continue;
    const c = classify(text);
    out.push({ text, category: c.id, name: c.name, hint: c.hint });
  }
  return out;
}

function emptyDb() {
  return { version: 1, agents: {}, updatedAt: null };
}

function fileFrom(a, b) {
  if (typeof a === 'string') return a;
  if (a && typeof a === 'object' && typeof a.file === 'string') return a.file;
  if (b && typeof b === 'object' && typeof b.file === 'string') return b.file;
  return null;
}

export function load(a, b) {
  const file = fileFrom(a, b);
  if (!file) return emptyDb();
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const d = JSON.parse(raw);
    if (!d || typeof d !== 'object' || Array.isArray(d)) return emptyDb();
    if (!d.agents || typeof d.agents !== 'object' || Array.isArray(d.agents)) d.agents = {};
    return d;
  } catch {
    return emptyDb();
  }
}

export function save(a, b) {
  const file = fileFrom(a, b);
  if (!file) return null;
  let data = null;
  if (typeof a === 'string') data = b;
  else if (b && typeof b === 'object' && b.agents) data = b;
  else if (a && typeof a === 'object' && !a.file) data = a;
  else if (a && typeof a === 'object' && a.db) data = a.db;
  const db = (data && typeof data === 'object' && !Array.isArray(data)) ? data : emptyDb();
  if (!db.agents || typeof db.agents !== 'object') db.agents = {};
  db.updatedAt = new Date().toISOString();
  try {
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(db, null, 2), 'utf8');
  } catch {
    return null;
  }
  return db;
}

export function record(input, opts) {
  const a = asOpts(input);
  const o = asOpts(opts);
  const agent = a.agent || o.agent;
  const file = (typeof a.file === 'string' ? a.file : null) || (typeof o.file === 'string' ? o.file : null);
  if (!agent || !file) return { recorded: 0 };

  const rawIssues = Array.isArray(a.issues)
    ? a.issues
    : extractIssues(a.reviewText != null ? a.reviewText : (a.text != null ? a.text : ''));

  const db = load(file);
  const entry = db.agents[agent] && typeof db.agents[agent] === 'object'
    ? db.agents[agent]
    : (db.agents[agent] = { counts: {}, examples: {}, updatedAt: null });
  if (!entry.counts || typeof entry.counts !== 'object') entry.counts = {};
  if (!entry.examples || typeof entry.examples !== 'object') entry.examples = {};

  let recorded = 0;
  for (const it of rawIssues) {
    const isStr = typeof it === 'string';
    const text = isStr ? it : (it && (it.text || it.title)) || '';
    let id = isStr ? classify(text).id : (it && (it.category || it.id));
    if (!id && text) id = classify(text).id;
    if (!id || id === 'other') continue; // 「其他」不记账，避免噪音撑爆账本
    entry.counts[id] = (entry.counts[id] || 0) + 1;
    const list = Array.isArray(entry.examples[id]) ? entry.examples[id] : (entry.examples[id] = []);
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    if (t && list.indexOf(t) === -1) list.push(t);
    if (list.length > 3) entry.examples[id] = list.slice(-3); // 只留最近 3 条例证
    recorded += 1;
  }

  if (!recorded) return { recorded: 0 };
  entry.updatedAt = new Date().toISOString();
  save(file, db);
  return { recorded };
}

export function recall(agent, opts) {
  const o = asOpts(opts);
  const who = typeof agent === 'string' ? agent : (agent && (agent.agent || agent.id));
  const file = o.file || (typeof opts === 'string' ? opts : (agent && agent.file));
  if (!who || !file) return [];

  const db = load(file);
  const entry = db.agents[who];
  if (!entry || !entry.counts) return [];
  const ex = entry.examples && typeof entry.examples === 'object' ? entry.examples : {};

  const items = [];
  for (const id of Object.keys(entry.counts)) {
    const n = Number(entry.counts[id]) || 0;
    if (n <= 0) continue;
    const meta = findCat(id);
    const list = Array.isArray(ex[id]) ? ex[id].slice(0, 3) : [];
    items.push({ id, name: meta.name, hint: meta.hint, count: n, examples: list });
  }
  const rank = (id) => {
    const i = CAT_IDS.indexOf(id);
    return i < 0 ? CAT_IDS.length : i;
  };
  items.sort((x, y) => (y.count - x.count) || (rank(x.id) - rank(y.id)));
  return items;
}

export function renderBlock(agent, opts) {
  const o = asOpts(opts);
  const items = recall(agent, o);
  if (!items.length) return '';

  const rawLimit = o.limit == null ? items.length : Number(o.limit);
  const limit = Number.isFinite(rawLimit) ? Math.max(0, Math.floor(rawLimit)) : items.length;
  const rows = items.slice(0, limit).map((it) => {
    const head = `- ${it.name}：被挑出 ${it.count} 次`;
    const exText = it.examples.length
      ? `；例：${String(it.examples[it.examples.length - 1]).slice(0, 60)}`
      : '';
    return `${head}${exText}；自查：${it.hint}`;
  });
  if (!rows.length) return '';

  return [
    '## 这个通道过去被挑出的盲区（仅供参考，不是任务要求）',
    ...rows,
  ].join('\n');
}