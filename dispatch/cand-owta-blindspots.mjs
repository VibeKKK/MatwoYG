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
  boundary: /越界|上界|下界|边界|下标|索引|循环|range|off.?by|out.?of.?bound|长度|len/i,
  null: /null|undefined|空值|缺考|缺省|空集合|空数组|空对象|NaN|恒为真|恒为假|未定义/i,
  type: /类型|污染|字符串|数字|隐式|转换|混算|parseInt|parseFloat|typeof|强转/i,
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

function cleanText(line) {
  return String(line)
    .replace(/^\s*[-*+]\s+/, '')
    .replace(/^\s*\d+[.、)]\s*/, '')
    .replace(/\*\*/g, '')
    .trim();
}

export function extractIssues(reviewText) {
  const text = String(reviewText == null ? '' : reviewText);
  const lines = text.split(/\r?\n/);
  const issues = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (/^VERDICT\s*:/i.test(line)) continue;
    const m = line.match(/^(?:\*\*)?\s*(\d+)\s*[.、)]\s*(.+?)(?:\*\*)?\s*$/);
    if (!m) continue;
    const body = cleanText(m[2]);
    if (!body) continue;
    if (/^(在哪|怎么改|位置|修改|建议|原因)\s*[:：]/.test(body)) continue;
    if (/在哪|怎么改/.test(body)) continue;
    const cat = classify(body);
    if (cat.id === 'other') continue;
    issues.push({ text: body, category: cat.id });
  }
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

export function record(input = {}, opts = {}) {
  const agent = input.agent;
  if (!agent) return load(opts);
  const store = load(opts);
  const a = ensureAgent(store, agent);
  const issues = extractIssues(input.reviewText);
  for (const it of issues) {
    const id = it.category;
    if (!id || id === 'other') continue;
    a.counts[id] = (a.counts[id] || 0) + 1;
    if (!Array.isArray(a.examples[id])) a.examples[id] = [];
    a.examples[id].push(it.text);
    if (a.examples[id].length > 3) {
      a.examples[id] = a.examples[id].slice(a.examples[id].length - 3);
    }
  }
  save(store, opts);
  return store;
}

export function recall(agent, opts = {}) {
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

export function renderBlock(agent, opts = {}) {
  const limit = Number.isFinite(opts.limit) ? opts.limit : 3;
  const items = recall(agent, opts);
  if (!items.length) return '';
  const picked = items.slice(0, limit);
  const lines = [];
  lines.push('## 历史盲区自查（不是任务要求，仅供参考）');
  for (const it of picked) {
    lines.push('- ' + it.name + '：被挑出 ' + it.count + ' 次。自查提示：' + it.hint);
  }
  return lines.join('\n');
}