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
  boundary: /越界|上界|下界|边界|下标|索引|循环|range|off.?by|out.?of.?bound|index/i,
  null: /null|undefined|空值|缺考|缺省|空集合|空数组|NaN|恒为真|恒为假/i,
  type: /类型|字符串|数字|隐式|转换|污染|混算|parse|coerce|type/i,
};

export function CATEGORIES() {
  return CATS.map((c) => ({ ...c }));
}

export function classify(text) {
  const s = String(text == null ? '' : text);
  for (const id of CAT_IDS) {
    if (id === 'other') continue;
    const re = PATTERNS[id];
    if (re && re.test(s)) {
      const cat = CATS.find((c) => c.id === id);
      return { ...cat };
    }
  }
  const other = CATS.find((c) => c.id === 'other');
  return { ...other };
}

function splitIssues(reviewText) {
  const text = String(reviewText == null ? '' : reviewText);
  const lines = text.split(/\r?\n/);
  const items = [];
  let cur = null;
  for (const line of lines) {
    const m = line.match(/^\s*(?:\*\*)?\s*(\d+)[.、)]\s*(.*)$/);
    if (m) {
      if (cur) items.push(cur);
      cur = { num: Number(m[1]), text: m[2].replace(/\*\*\s*$/, '').trim() };
      continue;
    }
    if (cur) {
      const sub = line.match(/^\s*[-*]\s*(.*)$/);
      if (sub) {
        const body = sub[1].trim();
        if (/^(在哪|怎么改|位置|修改|建议|原因)/.test(body)) continue;
        cur.text += ' ' + body;
      } else if (line.trim() && !/^VERDICT/i.test(line.trim())) {
        cur.text += ' ' + line.trim();
      }
    }
  }
  if (cur) items.push(cur);
  return items;
}

export function extractIssues(reviewText) {
  const items = splitIssues(reviewText);
  const out = [];
  for (const it of items) {
    const text = it.text.trim();
    if (!text) continue;
    const cat = classify(text);
    if (cat.id === 'other') continue;
    out.push({ num: it.num, text, category: cat.id, categoryName: cat.name });
  }
  return out;
}

function emptyStore() {
  return { agents: {}, updatedAt: null };
}

export function load(opts) {
  const file = opts && opts.file;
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

export function save(store, opts) {
  const file = opts && opts.file;
  if (!file) return store;
  const d = store && typeof store === 'object' ? store : emptyStore();
  if (!d.agents || typeof d.agents !== 'object') d.agents = {};
  d.updatedAt = new Date().toISOString();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(d, null, 2), 'utf8');
  } catch {
    // 落盘失败不阻断调用方
  }
  return d;
}

function ensureAgent(store, agent) {
  if (!store.agents[agent] || typeof store.agents[agent] !== 'object') {
    store.agents[agent] = { counts: {}, examples: {} };
  }
  const a = store.agents[agent];
  if (!a.counts || typeof a.counts !== 'object') a.counts = {};
  if (!a.examples || typeof a.examples !== 'object') a.examples = {};
  return a;
}

export function record(input, opts) {
  const agent = input && input.agent;
  const reviewText = input && input.reviewText;
  if (!agent) return load(opts);
  const store = load(opts);
  const a = ensureAgent(store, agent);
  const issues = extractIssues(reviewText);
  for (const issue of issues) {
    const id = issue.category;
    if (id === 'other') continue;
    a.counts[id] = (a.counts[id] || 0) + 1;
    const list = Array.isArray(a.examples[id]) ? a.examples[id] : [];
    list.push(issue.text);
    while (list.length > 3) list.shift();
    a.examples[id] = list;
  }
  save(store, opts);
  return store;
}

export function recall(agent, opts) {
  const store = load(opts);
  const a = store.agents && store.agents[agent];
  if (!a || !a.counts) return [];
  const out = [];
  for (const id of CAT_IDS) {
    if (id === 'other') continue;
    const count = a.counts[id] || 0;
    if (!count) continue;
    const cat = CATS.find((c) => c.id === id);
    const examples = Array.isArray(a.examples && a.examples[id]) ? a.examples[id].slice(-3) : [];
    out.push({ id, name: cat.name, hint: cat.hint, count, examples });
  }
  out.sort((x, y) => y.count - x.count);
  return out;
}

export function renderBlock(agent, opts) {
  const limit = opts && typeof opts.limit === 'number' ? opts.limit : 3;
  const items = recall(agent, opts);
  if (!items.length) return '';
  const picked = items.slice(0, Math.max(0, limit));
  if (!picked.length) return '';
  const lines = [];
  lines.push('## 历史盲区（仅供参考，不是任务要求）');
  for (const it of picked) {
    lines.push('- ' + it.name + '：被挑出 ' + it.count + ' 次。自查：' + it.hint);
  }
  return lines.join('\n') + '\n';
}