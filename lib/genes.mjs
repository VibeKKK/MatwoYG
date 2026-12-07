// lib/genes.mjs —— 从 owta 借来的「性情」，落到 atwo 的每一路子会话上。
//
// 起因（实测 2026-12-07）：fanout 9 个叶子的提示词去重 9/9，但那是**切片不同**，
// 不是眼睛不同。两路并行实测 0.84× 负收益 —— 同一副眼睛看同一个问题，第二路只是重复。
// owta 用 genes 解决这件事：同一张卷子，不同性情的个体看到的东西不一样。
//
// 这里只搬机制，不搬世界：genes 是确定性的（同任务同序号恒得同一副性情），
// 所以任何一次 fanout 都能事后复现「这一路当时是什么脾气」。

import { createHash } from 'node:crypto';

export const GENES_CONTRACT = 'atwo-genes/1';
export const GENE_KEYS = ['aggression', 'caution', 'curiosity', 'loyalty', 'greed', 'patience'];
export const SEED_GENES = { aggression: 0.5, caution: 0.5, curiosity: 0.5, loyalty: 0.5, greed: 0.5, patience: 0.5 };

// 每一维压成一句「行为后果」，不是形容词 —— 模型要的是怎么做，不是形容词。
const BEHAVIOR = {
  aggression: '偏激进：先把所有可疑处都摆出来，宁可多报一条待核实的，也不要因为不确定而漏掉。',
  caution: '偏谨慎：只写你能逐字抄出原文的那几条，不确定的直接不写，宁可少报。',
  curiosity: '偏好奇：优先去看边界、空输入、异常路径、并发与时序这类平时没人看的地方。',
  loyalty: '偏守成：严格按任务字面要求交付，不加解释、不扩展范围、不给建议。',
  greed: '偏贪多：连「看起来像问题但不一定是」的也列出来，并标一句为什么可能是误报。',
  patience: '偏耐心：整片读完再动笔，同一处看两遍，结论按严重程度排序。',
};

function hashToUnit(seed, i) {
  const h = createHash('sha256').update(String(seed) + ':' + String(i)).digest();
  return h.readUInt32BE(0) / 0xffffffff;
}

// 确定性：同一个 seed + index 永远是同一副性情（不随机，可复现）。
export function genesFor(index, seed) {
  const out = {};
  for (let k = 0; k < GENE_KEYS.length; k += 1) {
    const key = GENE_KEYS[k];
    // 0.15..0.95：既不贴 0 也不贴 1，避免极端值把某一路锁死成单一行为。
    const v = 0.15 + hashToUnit(seed == null ? 'genes' : seed, index * 16 + k) * 0.8;
    out[key] = Math.round(v * 100) / 100;
  }
  return out;
}

// 后代：父代基因抖动 ±amount（和 owta 的 driftGenes 同一个语义，但确定性）。
export function driftGenes(parent, salt, amount = 0.1) {
  if (!parent || typeof parent !== 'object') return SEED_GENES;
  const out = {};
  for (let k = 0; k < GENE_KEYS.length; k += 1) {
    const key = GENE_KEYS[k];
    const base = Number(parent[key]);
    if (!Number.isFinite(base)) { out[key] = SEED_GENES[key]; continue; }
    const jitter = (hashToUnit(String(salt) + ':' + key, k) - 0.5) * 2 * amount;
    out[key] = Math.round(Math.min(0.95, Math.max(0.15, base + jitter)) * 100) / 100;
  }
  return out;
}

// 取最突出的两维：一维当主性情（写进行为指令），次维当补充。
export function dominant(genes) {
  const rows = GENE_KEYS
    .map((k) => ({ key: k, v: Number(genes && genes[k]) }))
    .filter((r) => Number.isFinite(r.v))
    .sort((a, b) => (b.v - a.v) || a.key.localeCompare(b.key));
  return rows.slice(0, 2);
}

export function geneBlock(genes, opts = {}) {
  if (!genes) return '';
  const top = dominant(genes);
  if (!top.length) return '';
  const tag = opts.id ? '（这一路：' + opts.id + '）' : '（这一路只有你）';
  const vals = GENE_KEYS.map((k) => k + '=' + (Number.isFinite(Number(genes[k])) ? Number(genes[k]).toFixed(2) : '0.50')).join(' ');
  const lines = [];
  lines.push('## 你的性情' + tag);
  lines.push(vals);
  for (const r of top) {
    if (r.v >= 0.5 && BEHAVIOR[r.key]) lines.push('- ' + BEHAVIOR[r.key]);
  }
  if (lines.length === 2) lines.push('- 保持均衡：按任务字面要求交付，不多不少。');
  lines.push('- 性情只改你的取法，不改任务目标和交付格式。');
  return lines.join('\n');
}

export function geneSummary(genes) {
  if (!genes) return null;
  const top = dominant(genes);
  return {
    contract: GENES_CONTRACT,
    genes: { ...genes },
    top: top.map((r) => r.key + '=' + r.v.toFixed(2)),
  };
}

// ── 第二版：角度分化 ──────────────────────────────────────────
// 实测（2026-12-07）：只改「性情」（语气）时，三路引用集合的两两重合是 0.83~1.00 ——
// 换句话说换了脾气没换眼睛，deepseek 照样把同一批行抄三遍。
// 于是把分化从「语气」挪到「提问角度」：每路只被要求找一类错。
// 这不是修辞差别，是检索路径差别：只找边界的人不会去读异常路径。
export const AXES = [
  { key: 'wrong-value', label: '结果错', line: '只找「算出来的结果不对」的问题：公式、取整、单位、下标、默认值。其它类型看到了也先不写。' },
  { key: 'throw', label: '异常路径', line: '只找「会抛错或静默失败」的问题：未捕获异常、超时、Promise 未处理、catch 里吞错。' },
  { key: 'edge', label: '边界', line: '只找「边界输入」的问题：空、0、负数、超大、undefined、null、NaN、越界。' },
  { key: 'order', label: '并发与时序', line: '只找「顺序与并发」的问题：竞态、未清理的定时器、重入、幂等性、顺序依赖。' },
  { key: 'contract', label: '契约', line: '只找「接口契约不符」的问题：参数个数与含义、返回值形状、错误码、调用方预期。' },
  { key: 'cost', label: '性能陷阱', line: '只找「隐藏开销」的问题：循环里重复计算、无上限增长、每次调用都重建、O(n^2)。' },
];

export function axisFor(index) {
  if (!AXES.length) return null;
  const i = Math.abs(Number(index) || 0) % AXES.length;
  return AXES[i];
}

export function axisBlock(axis, opts = {}) {
  if (!axis) return '';
  const tag = opts.id ? '（这一路：' + opts.id + '）' : '';
  return [
    '## 你的角度' + tag,
    '- ' + axis.line,
    '- 只交这一类的条目；如果你这一片没有这一类问题，就明确写「这一片没有发现' + axis.label + '类问题」，不要拿别类凑数。',
    '- 角度只改你找什么，不改交付格式（仍然是 文件:行 —— 引文原文 —— 为什么错）。',
  ].join('\n');
}

// ── 判据上下文（实测最有效的一招）────────────────────────────
// 2026-12-07 四臂对照（同一份 48 行原文 / deepseek / 每臂 4 次）：
//   无附加    引用重合 0.93 · 召回 6/8
//   性情 genes 0.88 · 6/8   ← 换了脾气没换眼睛，砍掉
//   角度 axis  0.53 · 6/8   ← 眼睛真变了，但抓不到「该不该取整」
//   判据 spec  0.95 · 8/8   ← 没分化，但那两条判据类缺陷全出来了
//   角度+判据   0.55 · 8/8   ← 既分化又满分：这是要接进 fanout 的配置
export const PRODUCTION_CONTEXT = [
  '## 这份代码真在哪跑（别按练习题的眼光看）',
  '- 它跑在生产里：钱要精确到分，接口要在真实网络上超时，输入来自不可信的用户。',
  '- 所以「会不会算错一分钱」「会不会永远重试」「会不会把超时当成成功」都算缺陷，哪怕代码注释里没写。',
].join('\n');

export function productionBlock(on) {
  return on === false ? '' : PRODUCTION_CONTEXT;
}
