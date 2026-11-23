import { readFileSync, existsSync, mkdirSync, appendFileSync } from 'node:fs';
import { join, dirname } from 'node:path';

const SPLIT = /[^a-z0-9\u4e00-\u9fa5_]+/;

function memoryFile(root, id) {
  return join(root, 'o', 'agents', id, 'memory.jsonl');
}

function tokenize(s) {
  if (typeof s !== 'string') return new Set();
  const parts = s.toLowerCase().split(SPLIT);
  const set = new Set();
  for (const p of parts) {
    if (p.length > 0) set.add(p);
  }
  return set;
}

function readEntries(root, id) {
  const file = memoryFile(root, id);
  if (!existsSync(file)) return [];
  const out = [];
  const text = readFileSync(file, 'utf8');
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    try {
      const rec = JSON.parse(t);
      if (rec && typeof rec === 'object') out.push(rec);
    } catch {
      /* skip bad line */
    }
  }
  return out;
}

function daysBetween(a, b) {
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (Number.isNaN(ta) || Number.isNaN(tb)) return 0;
  return Math.abs(tb - ta) / 86400000;
}

function clamp01(x) {
  if (typeof x !== 'number' || Number.isNaN(x)) return 0;
  if (x < 0) return 0;
  if (x > 1) return 1;
  return x;
}

export function remember(root, id, opts = {}) {
  const { text, importance } = opts;
  const rec = {
    text: typeof text === 'string' ? text : String(text ?? ''),
    importance: clamp01(typeof importance === 'number' ? importance : 0.5),
    at: new Date().toISOString(),
  };
  const file = memoryFile(root, id);
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, JSON.stringify(rec) + '\n', 'utf8');
  return rec;
}

export function recall(root, id, opts = {}) {
  const limit = typeof opts.limit === 'number' && opts.limit > 0 ? opts.limit : 10;
  const now = opts.now === undefined || opts.now === null ? new Date().toISOString() : opts.now;
  const nowWords = tokenize(typeof now === 'string' ? now : String(now));
  const entries = readEntries(root, id);
  const scored = entries.map((e, i) => {
    const days = daysBetween(e.at || now, now);
    const recency = 1 / (1 + days);
    const importance = clamp01(typeof e.importance === 'number' ? e.importance : 0);
    const words = tokenize(e.text || '');
    let inter = 0;
    for (const w of words) {
      if (nowWords.has(w)) inter += 1;
    }
    let union = words.size + nowWords.size - inter;
    const relevance = union > 0 ? inter / union : 0;
    const score = (recency + importance + relevance) / 3;
    return { entry: e, score, recency, importance, relevance, index: i };
  });
  scored.sort((a, b) => (b.score - a.score) || (a.index - b.index));
  return scored.slice(0, limit).map((s) => ({
    ...s.entry,
    _score: s.score,
    _recency: s.recency,
    _relevance: s.relevance,
  }));
}
