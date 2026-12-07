import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_HINT = '无固定模式，按提示逐条自查';

const CATS = [
  { id: 'boundary', name: '边界与越界', hint: '检查循环上下界、数组下标、切片范围是否越界' },
  { id: 'null', name: '空值与缺省', hint: '检查 null/undefined/缺考/空集合是否被当作正常值参与运算' },
  { id: 'type', name: '类型与污染', hint: '检查隐式类型转换、字符串与数字混算、外部输入污染' },
  { id: 'other', name: '其他', hint: DEFAULT_HINT },
];

const CAT_IDS = CATS.map((c) => c.id);

const PATTERNS = {
  boundary: [/越界/, /上界/, /下界/, /边界/, /下标/, /索引/, /循环.*(<=|<|>|>=)/, /off.?by.?one/i, /out.?of.?range/i],
  null: [/null/i, /undefined/i, /空值/, /缺考/, /空集合/, /空数组/, /空对象/, /NaN/i, /恒为真/, /恒为假/],
  type: [/类型/, /污染/, /字符串/, /隐式转换/, /混算/, /parseInt/, /parseFloat/, /Number\(/, /typeof/],
};

export function CATEGORIES() {
  return CATS.map((c) => ({ ...c }));
}

export function classify(text) {
  const s = String(text == null ? '' : text);
  for (const cat of CATS) {
    if (cat.id === 'other') continue;
    const pats = PATTERNS[cat.id] || [];
    for (const p of pats) {
      if (p.test(s)) return { ...cat };
    }
  }
  return { ...CATS[CATS.length - 1] };
}

function isSubItem(line) {
  return /^\s*[-*+]\s*/.test(line) && /(在哪|怎么改|位置|建议|修复|原因)/.test(line);
}

export function extractIssues(reviewText) {
  const text = String(reviewText == null ? '' : reviewText);
  const lines = text.split(/\r?\n/);
  const issues = [];
  let current = null;

  const flush = () => {
    if (current) {
      const t = current.text.trim();
      if (t) issues.push({ text: t, category: classify(t).id });
    }
    current = null;
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^VERDICT\s*:/i.test(trimmed)) { flush(); continue; }
    if (isSubItem(line)) continue;

    const m = trimmed.match(/^\*{0,2}\s*(\d+)[.、)]\s*(.*)$/);
    if (m) {
      flush();
      let body = m[2] || '';
      body = body.replace(/\*{1,2}/g, '').trim();
      current = { text: body };
      continue;
    }
    if (current) {
      current.text += ' ' + trimmed.replace(/\*{1,2}/g, '').trim();
    }
  }
  flush();
  return issues;
}

function emptyStore() {
  return { agents: {}, updatedAt: null };
}

export function load(opts = {}) {
  const file = opts.file;
  if (!file) return emptyStore();
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const d = JSON.parse(raw);
    if (!d || typeof d !== 'object') return emptyStore();
    if (!d.agents || typeof d.agents !== 'object') d.agents = {};
    return d;
  } catch {
    return emptyStore();
  }
}

export function save(store, opts = {}) {
  const file = opts.file;
  if (!file) return store;
  const dir = path.dirname(file);
  try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  const data = store && typeof store === 'object' ? store : emptyStore();
  data.updatedAt = new Date().toISOString();
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
  return data;
}

function ensureAgent(store, agent) {
  if (!store.agents[agent]) {
    store.agents[agent] = { counts: {}, examples: {} };
  }
  const a = store.agents[agent];
  if (!a.counts || typeof a.counts !== 'object') a.counts = {};
  if (!a.examples || typeof a.examples !== 'object') a.examples = {};
  return a;
}

export function record(entry = {}, opts = {}) {
  const agent = entry.agent;
  if (!agent) return load(opts);
  const store = load(opts);
  const a = ensureAgent(store, agent);
  const issues = extractIssues(entry.reviewText);
  for (const issue of issues) {
    if (issue.category === 'other') continue;
    if (!CAT_IDS.includes(issue.category)) continue;
    a.counts[issue.category] = (a.counts[issue.category] || 0) + 1;
    const ex = a.examples[issue.category] || (a.examples[issue.category] = []);
    ex.push(issue.text);
    while (ex.length > 3) ex.shift();
  }
  save(store, opts);
  return store;
}

export function recall(agent, opts = {}) {
  const store = load(opts);
  const a = store.agents && store.agents[agent];
  if (!a) return [];
  const out = [];
  for (const id of CAT_IDS) {
    if (id === 'other') continue;
    const count = (a.counts && a.counts[id]) || 0;
    if (!count) continue;
    const cat = CATS.find((c) => c.id === id);
    out.push({
      id,
      name: cat.name,
      hint: cat.hint,
      count,
      examples: ((a.examples && a.examples[id]) || []).slice(-3),
    });
  }
  out.sort((x, y) => y.count - x.count);
  return out;
}

export function renderBlock(agent, opts = {}) {
  const limit = typeof opts.limit === 'number' && opts.limit > 0 ? opts.limit : 3;
  const items = recall(agent, opts).slice(0, limit);
  if (!items.length) return '';
  const lines = [];
  lines.push('## 历史盲区自查（仅供参考，不是任务要求）');
  lines.push('');
  for (const it of items) {
    lines.push('- ' + it.name + '：被挑出 ' + it.count + ' 次。自查提示：' + it.hint);
    if (it.examples && it.examples.length) {
      for (const ex of it.examples) {
        lines.push('  - 例：' + ex);
      }
    }
  }
  lines.push('');
  return lines.join('\n');
}