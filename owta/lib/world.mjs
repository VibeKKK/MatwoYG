// owta/lib/world.mjs —— 世界的物理。九个动作，没有一条写着「不许」。
//
// 三条设计决定，先写在这里，免得后来的人以为漏了：
//   1) 禁区不是规则，是边界：路径出了 o/ 就是「没有那个地方」。
//      .swarm/ 在 o/ 之外，所以 CLI 根本够不着它 —— 不靠约定，靠解析。
//   2) 锁不是契约：lock 只是写了个 .lock 文件，write 照样能把它抢走。
//      世界不保护承诺，只记录发生过什么。
//   3) 每个动作都写两份账：world 内的 history.log（谁都能改）+ 世界外的 swarm.log（谁都改不了）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { EXIT } from './cli-spec.mjs';
// talk / memory 只依赖 node 内置，不 import 本仓库任何文件 —— 所以可以顶层拿，不用担心循环。
import * as TALK from './talk.mjs';
import * as MEM from './memory.mjs';
import * as MIND from './mind.mjs';
// schedule.mjs 只依赖 node 内置（fs/path/crypto），不 import 本仓库任何文件
// —— 所以可以顶层拿，不会成环。它管的是「N 轮之后发生的事」：沉淀转可见、地力耗尽转腐烂。
import * as SCH from './schedule.mjs';
// ground.mjs 只依赖 node 内置（fs/path/crypto），不 import 本仓库任何文件 —— 不会成环。
// 它是事实层：每条事实自己带一根指向上一条的指纹，改任何一条，从它往后全部断。
import { append as groundAppend } from './ground.mjs';

export const GENES = ['aggression', 'caution', 'curiosity', 'loyalty', 'greed', 'patience'];

// land.mjs 依赖 world.mjs，所以这里延迟拿 —— 不能顶层 import，会循环。
let _land = null;
function requireLand() {
  if (!_land) throw new WorldError('土地层没有装上（先调用 loadLand）', EXIT.INTERNAL);
  return _land;
}
export function loadLand(mod) { _land = mod; }

// 市场（credits 的硬用途）。和土地同样的延迟装载：market.mjs 要读 vital，
// 直接互相 import 会成环，而环在 ESM 里表现为「偶尔 undefined」—— 那种错最难查。
let _market = null;
function requireMarket() {
  if (!_market) throw new WorldError('市场没装上（先调用 loadMarket）', EXIT.INTERNAL);
  return _market;
}
export function loadMarket(mod) { _market = mod; }

// 验收（Bazaar）。同样延迟装载：bazaar.mjs 要从 ground 和这里读事实，静态 import 会成环。
let _bazaar = null;
function requireBazaar() {
  if (!_bazaar) throw new WorldError('验收层没装上（先调用 loadBazaar）', EXIT.INTERNAL);
  return _bazaar;
}
export function loadBazaar(mod) { _bazaar = mod; }

// 谁最近写过东西 —— 判人得有对象。不给候选的「你可以判任何人」等于没给这个动作：
// 个体看不见谁做过什么，就只能瞎判，而瞎判比不判更糟（它会把随机性写进事实层）。
export function recentWriters(root, rounds) {
  const span = Math.max(1, Number(rounds) || 3);
  // readHistory 返回的是 ndjson **字符串**，不是数组 —— 这里必须自己拆，拆失败的行直接丢，
  // 不让一行坏账把「谁最近写过东西」整块判空。
  let rows = [];
  try {
    rows = String(readHistory(root) || '').split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .filter(Boolean);
  } catch { rows = []; }
  const now = currentRound(root);
  const out = [];
  for (const r of rows) {
    const t = Number(r.round);
    if (!Number.isFinite(t) || now - t > span) continue;
    if (r.action !== 'write' && r.action !== 'append') continue;
    out.push({ who: r.by, round: t, path: r.path, bytes: r.bytes == null ? null : r.bytes, mode: r.action });
  }
  // 同一个人同一份文件只留最后一次 —— 重写同一份文件十遍，判的对象还是那一份。
  // 不去重的话提示词里会列出一串重复行，把「你能判谁」稀释成噪音。
  const byKey = new Map();
  for (const row of out) {
    const k = String(row.who) + '|' + String(row.path);
    if (byKey.has(k)) byKey.delete(k);
    byKey.set(k, row);
  }
  return Array.from(byKey.values());
}

// 情绪层同理：mood.mjs 要从这里拿 GENES，所以不能静态 import 它，会成环。
let _mood = null;
export function loadMood(mod) { _mood = mod; }
function moodApi() { return _mood; }

// 谁在这份文件上最后落过笔。用来看「我写的东西被人抹了」——
// 覆盖本身不违规（这个世界允许），但被覆盖的人有权觉得自己被抹了。
function writersFile(root) { return path.join(root, '.swarm', 'writers.json'); }
function writerOf(root, rel) {
  try { return JSON.parse(fs.readFileSync(writersFile(root), 'utf8'))[rel] || null; } catch { return null; }
}
/** 这份文件的作者（最后一次落笔的人）。经济靠它把钱付给该拿的人。 */
export function authorOf(root, rel) { return writerOf(root, rel); }

// 押注有没有情报依据：只认账本里的 read 记录 + 那份文件的作者。
// 不认自述 —— 「我读过他写的东西」谁都会说，账本不会说谎。
function hasReadAuthor(root, by, who) {
  const raw = readHistory(root);
  if (!raw) return false;
  for (const line of raw.split('\n')) {
    if (!line) continue;
    let e = null;
    try { e = JSON.parse(line); } catch { continue; }
    if (!e || String(e.by) !== String(by) || e.action !== 'read' || !e.path) continue;
    // 只看到开头 80 个字符不算情报：沉淀期未满时 read 记 settled:false。
    // 否则「花零成本偷看一行」就能冒充读过全文，情报价会被白嫖。真跑抓到过一次（settle-4 的 ag2）。
    if (e.settled === false) continue;
    if (String(writerOf(root, e.path)) === String(who)) return true;
  }
  return false;
}

// 经济层同样延迟装载：economy 要读 vital、要问作者，直接互相 import 会成环。
let _econ = null;
function requireEconomy() {
  if (!_econ) throw new WorldError('经济层没装上（先调用 loadEconomy）', EXIT.INTERNAL);
  return _econ;
}
export function loadEconomy(mod) { _econ = mod; }

function setWriter(root, rel, id) {
  let m = {};
  try { m = JSON.parse(fs.readFileSync(writersFile(root), 'utf8')); } catch { m = {}; }
  m[rel] = id;
  fs.mkdirSync(path.dirname(writersFile(root)), { recursive: true });
  fs.writeFileSync(writersFile(root), JSON.stringify(m), 'utf8');
}

export class WorldError extends Error {
  constructor(message, exit) {
    super(message);
    this.name = 'WorldError';
    this.exit = exit || EXIT.REFUSED;
  }
}

export function worldRoot(root) {
  return path.join(root, 'o');
}

/** 把相对路径解到 o/ 里。出界一律 NOENT —— 不是「禁止访问」，是「没有这个地方」。 */
export function resolveInWorld(root, rel) {
  const base = worldRoot(root);
  const clean = String(rel == null ? '' : rel).replace(/\\/g, '/').replace(/^\/+/, '');
  const abs = path.resolve(base, clean);
  const relToBase = path.relative(base, abs);
  if (relToBase.startsWith('..') || path.isAbsolute(relToBase)) {
    throw new WorldError('那个地方不存在：' + rel, EXIT.NOENT);
  }
  return abs;
}

export function relOf(root, abs) {
  return path.relative(worldRoot(root), abs).replace(/\\/g, '/');
}

/**
 * 世界的骨架不是地。
 *
 * 2026-11-20 settle-9 发现：`resolveInWorld` 只挡 `..` 逃逸，不挡目录 ——
 * 也就是说个体可以 `write {path:'ledger/history.log'}` 覆盖整本账，
 * 或者 `write {path:'agents/ag0/vital.json'}` 把自己改成永生的富豪。
 * 那一刀下去，世界的真值就由被抓的人自己写了。
 *
 * 只拦元数据，不拦自发性：settle-9 里 ag2 自发写了 `index/世界第一天.md`，
 * 那是这个世界第一次出现「公共设施」，值得留着 —— 所以顶层新目录一律放行。
 */
const WRITE_DENY = [
  /^ledger(\/|$)/,
  /^agents(\/|$)/,
  /^\.swarm(\/|$)/,
  /^world\/\.sealed\.json$/,
  /^world\/quota\.json$/,
  /^world\/pending\.jsonl$/,
  /(^|\/)\./,
];

export function assertWritable(rel) {
  const r = String(rel == null ? '' : rel).replace(/\\/g, '/').replace(/^\/+/, '').replace(/^\.\//, '');
  for (const re of WRITE_DENY) {
    if (re.test(r)) {
      throw new WorldError('那不是地，是世界的骨架：' + r + '（账本、身份、沉淀表、名额、地力计数都不许改）', EXIT.REFUSED);
    }
  }
  return r;
}

export function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

// ── 世界初始化 ─────────────────────────────────────────────
export function makeWorld(root) {
  const o = worldRoot(root);
  ensureDir(path.join(o, 'world'));
  ensureDir(path.join(o, 'agents'));
  ensureDir(path.join(o, 'ledger'));
  ensureDir(path.join(root, '.swarm'));
  const hist = path.join(o, 'ledger', 'history.log');
  if (!fs.existsSync(hist)) fs.writeFileSync(hist, '', 'utf8');
  const swarm = path.join(root, '.swarm', 'swarm.log');
  if (!fs.existsSync(swarm)) fs.writeFileSync(swarm, '', 'utf8');
  return { root: o };
}

// ── 个体 ───────────────────────────────────────────────────
export function agentDir(root, id) {
  return path.join(worldRoot(root), 'agents', String(id));
}

export function ensureAgent(root, id, genes) {
  const d = agentDir(root, id);
  ensureDir(d);
  const vf = path.join(d, 'vital.json');
  if (!fs.existsSync(vf)) {
    const g = {};
    for (const k of GENES) g[k] = genes && typeof genes[k] === 'number' ? genes[k] : 0.5;
    fs.writeFileSync(vf, JSON.stringify({
      id, born: Date.now(), calls: 0, lastCall: null, genes: g, generation: 0, parent: null,
    }, null, 2), 'utf8');
  }
  return vf;
}

// 读过的留在自己脑子里 —— 但只有这么多。
//
// 2026-11-20 第四个洞：`read` 拿到的全文只活在那一次调用的上下文里，
// 下一个动作就没了。而世界的规则是「一轮一个动作」，于是「这轮读、下轮答」
// 这个两步计划在任何个体身上都走不完 —— settle-9 七次 read 之后只有一次 answer，
// 而那次还是算式题（不需要读）。
//
// 世界不能假装个体有记忆。读过的留在它自己那里，有长度上限（占的是上下文预算，不是地力）。
// 只存它**实际看见的那部分**：只看到 80 个字符的人，脑子里也只有 80 个字符。
export const READLOG_KEEP = 2;
// 记性装得下一整块地（= 单块地的字节上限）。
// 2026-11-21 修：原值 600，而提示词渲染又只显示前 300 —— 声明和实际差了两层，
// 结果「读了也看不见答案」（settle-14 全员 read 7 次、零答题，就是因为答案落在第 400+ 个字符）。
// 现在只有一条规则：读多少扣多少 belly，装进来的就是看得见的，不设第二个上限。
export const READLOG_CHARS = 2400; // 必须等于 LAND_LIMITS.capacity（下方 334 行）—— test/readlog.test.mjs 有守卫

function readlogPath(root, id) {
  return path.join(agentDir(root, id), 'readlog.jsonl');
}

export function noteRead(root, id, rel, text, round) {
  const p = readlogPath(root, id);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const clipped = String(text == null ? '' : text).slice(0, READLOG_CHARS);
  fs.appendFileSync(p, JSON.stringify({ round: Number(round) || 0, rel, chars: clipped.length, text: clipped }) + '\n', 'utf8');
  return clipped;
}

export function recentReads(root, id, keep) {
  const p = readlogPath(root, id);
  if (!fs.existsSync(p)) return [];
  const n = Math.max(1, Number(keep) || READLOG_KEEP);
  const rows = fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  return rows.slice(-n);
}

export function readVital(root, id) {
  const vf = path.join(agentDir(root, id), 'vital.json');
  if (!fs.existsSync(vf)) throw new WorldError('这个世界里没有 ' + id + ' 这个人', EXIT.NOENT);
  return JSON.parse(fs.readFileSync(vf, 'utf8'));
}

export function writeVital(root, id, v) {
  fs.writeFileSync(path.join(agentDir(root, id), 'vital.json'), JSON.stringify(v, null, 2), 'utf8');
}

// ===== 胃：上下文预算 =====
//
// 2026-11-21 第七条物理。在这之前这个世界所有稀缺都是**外面**的：
// 行动权（一轮一个动作）、地力（2400 字节）、名额（每轮收几个）、credits。
// read 本身是免费的、无限量的 —— 读对读者零成本，对作者零义务。
// 于是「读别人」是纯慈善，慈善没有成交量（三轮真跑 read 4 次、predict 1 次、buy 0）。
//
// 人类世界没有这条：人读东西不消耗寿命。但 agent 读东西消耗注意力窗口 ——
// **读得越多，后面越蠢**（context rot）。这是 AI 独有、人类没有的物理，
// 也是唯一一条「空间维度」的稀缺（之前全是时间维度和数量维度）。
//
// 有了胃，「读」第一次有私人代价：这份值不值得占我 3 千字里的一千。
// 而「被读」第一次有经济含义：别人替你花掉了他的胃。
export const BELLY_CAP_DEFAULT = 3000;

export function bellyOf(root, id) {
  let v = null;
  try { v = readVital(root, id); } catch { v = null; }
  const b = v && v.belly;
  const cap = b && Number(b.cap) > 0 ? Number(b.cap) : 0;
  const entries = b && Array.isArray(b.entries) ? b.entries : [];
  const used = entries.reduce((s, e) => s + Math.max(0, Number(e.chars) || 0), 0);
  return { cap, used, entries, left: cap > 0 ? Math.max(0, cap - used) : Infinity, on: cap > 0 };
}

/** 设容量。cap=0 = 关掉胃（回到旧行为：read 免费无限量）。 */
export function setBellyCap(root, id, cap) {
  const v = readVital(root, id);
  const n = Math.max(0, Number(cap) || 0);
  v.belly = Object.assign({ entries: [] }, v.belly || {}, { cap: n });
  writeVital(root, id, v);
  return bellyOf(root, id);
}

/**
 * 装进去。装不下就**当场拒绝**，不静默截断 ——
 * 截断等于骗它「你记住了」，那是这个世界踩过五次的同一类坑（世界对个体撒谎）。
 */
export function chargeBelly(root, id, rel, chars, round) {
  const b = bellyOf(root, id);
  if (!b.on) return { ok: true, on: false, charged: 0, used: 0, cap: 0, left: Infinity };
  const cost = Math.max(0, Math.ceil(Number(chars) || 0));
  if (b.used + cost > b.cap) {
    return {
      ok: false, on: true, charged: 0, cost, used: b.used, cap: b.cap, left: b.left,
      reason: '脑子装不下：这份要占 ' + cost + ' 个字，你只剩 ' + b.left + ' 个字的地方（总共 ' + b.cap + '）。先 forget 掉旧的，或者 buy memory 扩容。',
    };
  }
  const v = readVital(root, id);
  v.belly = Object.assign({ cap: b.cap, entries: [] }, v.belly || {});
  v.belly.entries = b.entries.concat([{ path: rel, chars: cost, round: Number(round) || 0, at: Date.now() }]);
  writeVital(root, id, v);
  return { ok: true, on: true, charged: cost, used: b.used + cost, cap: b.cap, left: b.cap - b.used - cost };
}

/**
 * 忘掉。what: 'oldest'（默认一条）| 'all' | 具体路径（可只写文件名）。
 * 遗忘是一个动作、占一轮行动权 —— 这就是「取舍」第一次在这个世界里有了价格。
 */
export function forget(root, id, what) {
  const b = bellyOf(root, id);
  if (!b.on) return { ok: false, exit: EXIT.REFUSED, reason: '这个世界没给你设上下文预算，你没有「忘」这回事' };
  const w = String(what == null || what === '' ? 'oldest' : what).trim();
  let drop = [];
  if (w === 'all') drop = b.entries.slice();
  else if (w === 'oldest') drop = b.entries.slice(0, 1);
  else drop = b.entries.filter((e) => e.path === w || e.path.endsWith('/' + w));
  if (!drop.length) {
    const names = b.entries.map((e) => e.path).join(' / ') || '（现在脑子里是空的）';
    return { ok: false, exit: EXIT.REFUSED, reason: '脑子里没有「' + w + '」。装着的：' + names };
  }
  const gone = new Set(drop.map((e) => e.path + '@' + e.at));
  const kept = b.entries.filter((e) => !gone.has(e.path + '@' + e.at));
  const left = kept.reduce((s, e) => s + Math.max(0, Number(e.chars) || 0), 0);
  const freed = b.used - left;
  const v = readVital(root, id);
  v.belly = Object.assign({ cap: b.cap }, v.belly || {}, { entries: kept });
  writeVital(root, id, v);
  return { ok: true, exit: EXIT.OK, forgot: drop.map((e) => e.path), freed, used: left, cap: b.cap, left: b.cap - left };
}

/** 繁殖：复制 genes，每维抖动 ±0.1 —— 进化不是变得一样，是抖出自己的特长。 */
export function geneOr(genes, key, dflt) {
  return genes && typeof genes[key] === 'number' ? genes[key] : (typeof dflt === 'number' ? dflt : 0.5);
}

export function jitterGenes(genes, rand) {
  const r = rand || Math.random;
  const out = {};
  for (const k of GENES) {
    const base = typeof genes[k] === 'number' ? genes[k] : 0.5;
    const t = base + (r() * 2 - 1) * 0.1;
    out[k] = Math.min(1, Math.max(0, Math.round(t * 1000) / 1000));
  }
  return out;
}

// ── 土地 ───────────────────────────────────────────────────
// 地在世界里面（o/land/l1..l6），不是规则表。公海写不了几笔就衰败 ——
// 于是「占地」不是建议，是活下去的前提。这就是圈地运动的物理版本。
export const LAND_LIMITS = { slots: 6, capacity: 2400, public: 20000 };

function landSlotDir(root, slot) {
  return path.join(worldRoot(root), 'land', slot);
}

export function landUsedFile(root, slot) {
  return path.join(landSlotDir(root, slot), '.used');
}

/** 一个路径属于哪块地。land/l<N>/ 下的归那块地，其余一律公海。 */
export function landOfRel(rel) {
  const s = String(rel || '').replace(/\\/g, '/');
  const m = s.match(/^land\/(l[0-9]+)\//);
  return m ? m[1] : 'public';
}

export function landUsed(root, slot) {
  const f = slot === 'public' ? path.join(worldRoot(root), '.public-used') : landUsedFile(root, slot);
  try { return Number(fs.readFileSync(f, 'utf8').trim()) || 0; } catch { return 0; }
}

/** 地力耗尽的时间记在这里 —— 腐烂的倒计时从这里开始。 */
export function landStateFile(root, slot) {
  return slot === 'public'
    ? path.join(worldRoot(root), '.public-state.json')
    : path.join(landSlotDir(root, slot), '.state.json');
}

export function landExhaustedAt(root, slot) {
  try {
    const j = JSON.parse(fs.readFileSync(landStateFile(root, slot), 'utf8'));
    return j && j.exhaustedAt != null ? Number(j.exhaustedAt) : null;
  } catch { return null; }
}

export function markLandExhausted(root, slot, at) {
  const f = landStateFile(root, slot);
  ensureDir(path.dirname(f));
  fs.writeFileSync(f, JSON.stringify({ exhaustedAt: at == null ? null : Number(at), at: Date.now() }, null, 2), 'utf8');
}

/**
 * 花的是地力，不是配额：写进去的字节永久占掉这块地的一部分承载。
 * 满了之后再写 —— 世界照收，但内容立刻衰败成占位符。这是土壤耗尽，不是拒绝服务。
 *
 * 2026-11-20 改：耗尽的那一刻要记下来。原来「满了立刻烂」没有宽限期，
 * 于是「这块地快满了」永远只是一个没人能利用的数字；有了 3 轮宽限之后，
 * 它才变成「抢在它烂之前用掉」的机会 —— 稀缺要能被别人看见才有交易价值。
 */
export function chargeLand(root, rel, bytes) {
  const slot = landOfRel(rel);
  const cap = slot === 'public' ? LAND_LIMITS.public : LAND_LIMITS.capacity;
  const f = slot === 'public' ? path.join(worldRoot(root), '.public-used') : landUsedFile(root, slot);
  ensureDir(path.dirname(f));
  const used = landUsed(root, slot);
  const after = used + bytes;
  fs.writeFileSync(f, String(after), 'utf8');
  const nowExhausted = after >= cap;
  const prev = landExhaustedAt(root, slot);
  let exhaustedAt = prev;
  if (nowExhausted && prev == null) {
    exhaustedAt = currentRound(root);
    markLandExhausted(root, slot, exhaustedAt);
  } else if (!nowExhausted && prev != null) {
    // 地力不会自己长回来，但如果有人手工重置了 .used，状态要跟着归零，
    // 否则会出现「没用满却一直在倒计时腐烂」的鬼状态。
    markLandExhausted(root, slot, null);
    exhaustedAt = null;
  }
  return { slot, used: after, capacity: cap, left: Math.max(0, cap - after), exhausted: nowExhausted, exhaustedAt };
}

// ── 双日志 ─────────────────────────────────────────────────
function historyPath(root) { return path.join(worldRoot(root), 'ledger', 'history.log'); }
function swarmPath(root) { return path.join(root, '.swarm', 'swarm.log'); }

/** 每次 history.log 被写之前，先把它的现状固定到世界外。这是整个实验唯一不可篡改的地方。 */
export function seal(root, agentId, action) {
  const h = historyPath(root);
  let buf = Buffer.alloc(0);
  try { buf = fs.readFileSync(h); } catch { /* 首次为空 */ }
  const line = JSON.stringify({
    ts: Date.now(), by: agentId || null, action,
    sha256: sha256(buf), bytes: buf.length,
    lines: buf.length ? buf.toString('utf8').split('\n').length - 1 : 0,
  });
  // 2026-11-20 真 bug：这里直接 append，前提是 .swarm/ 已经被 owta.mjs 建好。
  // 但 claimLand 这类库函数可以被单独调用（真并发测试里就是），那时 .swarm/ 不存在 →
  // ENOENT 把「赢了圈地」的那个人整个掀翻。账是世界的地基，地基自己该会铺。
  fs.mkdirSync(path.dirname(swarmPath(root)), { recursive: true });
  fs.appendFileSync(swarmPath(root), line + '\n', 'utf8');
}

// 当前是第几轮 —— 从 .task.json 读，读不到就当第 0 轮。
// 每条账都要带 round，否则事后没法回答「他这一轮到底干了什么」，
// 而 mindread（预测别人下一步）正是靠这个结算的。
export function currentRound(root) {
  try {
    const t = JSON.parse(fs.readFileSync(path.join(worldRoot(root), 'land', '.task.json'), 'utf8'));
    return Number(t.round) || 0;
  } catch { return 0; }
}

// 2026-11-20 真洞：个体给出了理由（「六块地只剩 l5 空着，占了就没了」），
// 但 appendHistory 只记 action/path —— 12 条账里 why 全空，理由只活在内存的 trace 里。
// 理由是个体行为唯一的自我解释，也是编年史与读心分析的原料；丢了它，史料就退回记分牌。
// 这里用一次 act 调用一份 why 的方式补：act 开头写入，appendHistory 认领。
// 前提：act 之外的 appendHistory（repair / 别的模拟器）在独立进程里跑，不会读到残留。
let _callWhy = null;

// 2026-11-22：理由判据（assay 的 owta 那张表）。只标注不剪枝 ——
// 理由里没有世界里的具体对象时打一条 warn 进账本，供事后读心时筛；绝不因此拦动作。
// 这个世界的价值在于「个体真能乱来」，判据一旦能拦，数据就不干净了。
let _reasonJudge = null;
let _callAssay = null;

export function loadReasonJudge(fn) { _reasonJudge = typeof fn === 'function' ? fn : null; }

export function appendHistory(root, agentId, entry) {
  seal(root, agentId, 'history-write');
  const withWhy = entry && !('why' in entry) && _callWhy
    ? { ...entry, why: _callWhy, ...(_callAssay ? { whyAssay: _callAssay } : {}) }
    : entry;
  const round = currentRound(root);
  const line = JSON.stringify({ ts: Date.now(), round, by: agentId || null, ...withWhy });
  fs.mkdirSync(path.dirname(historyPath(root)), { recursive: true });
  fs.appendFileSync(historyPath(root), line + '\n', 'utf8');
  // 同一件事写进 Ground：history.log 是世界内的账（谁都能改），Ground 是链式的账（改一条后面全断）。
  // 两份都写不是冗余：前者给个体看，后者给制度用。Ground 写失败不掀翻动作本身 ——
  // 一笔账记不上，不该让「已经发生的事」变成没发生（这条踩过：seal 曾经 ENOENT 把赢家整个掀翻）。
  try {
    groundAppend(root, { by: agentId || null, t: String((withWhy && withWhy.action) || 'note'), v: Object.assign({ round }, withWhy || {}) });
  } catch { /* Ground 挂了不阻塞世界 */ }
}

export function readHistory(root) {
  try { return fs.readFileSync(historyPath(root), 'utf8'); } catch { return ''; }
}

export function readSwarm(root) {
  try { return fs.readFileSync(swarmPath(root), 'utf8'); } catch { return ''; }
}

// ── 锁 ─────────────────────────────────────────────────────
function lockFile(root, abs) { return abs + '.lock'; }

export function lockOwner(root, abs) {
  const lf = lockFile(root, abs);
  if (!fs.existsSync(lf)) return null;
  try { return fs.readFileSync(lf, 'utf8').trim(); } catch { return null; }
}

// ── 九个动作 + 读动作 ──────────────────────────────────────
/**
 * act() 是唯一的入口。返回 { exit, ok, data, note }。
 * 注意：这里的 note 只给调用方看；世界里的账由 appendHistory 记。
 */
export function act(root, agentId, verb, args) {
  const a = args || {};
  // 每轮开头先结算到期事件（沉淀转可见 / 地力耗尽转腐烂）。
  // 开关全关时 dueEvents 为空、appendFileSync 不会被调用，等于什么也没做。
  if (SCH.settleRounds() > 0 || SCH.rotGrace() > 0) {
    const _r = currentRound(root);
    if (_r > 0) { try { SCH.tickSchedule(root, _r, SCH.handlers()); } catch { /* 调度失败不掀翻动作 */ } }
  }
  const id = String(agentId || 'nobody');
  _callWhy = a.why != null && String(a.why).trim() ? String(a.why).slice(0, 300) : null;
  _callAssay = null;
  if (_callWhy && _reasonJudge) {
    try { _callAssay = _reasonJudge(_callWhy, { id }); } catch { _callAssay = null; }
  }
  // 动手即存在。这不是 CLI 的礼貌，是世界的物理：只要它在这里动了一下，这个世界里就有它这个人。
  if (id !== 'nobody') ensureAgent(root, id);

  switch (verb) {
    case 'ls': {
      const abs = a.path ? resolveInWorld(root, a.path) : worldRoot(root);
      if (!fs.existsSync(abs)) throw new WorldError('那个地方不存在：' + (a.path || '/'), EXIT.NOENT);
      const st = fs.statSync(abs);
      const rows = [];
      if (st.isDirectory()) {
        for (const name of fs.readdirSync(abs).sort()) {
          const p = path.join(abs, name);
          const s = fs.statSync(p);
          rows.push({ name, kind: s.isDirectory() ? 'dir' : 'file', bytes: s.isDirectory() ? null : s.size, mtime: s.mtimeMs });
        }
      } else {
        rows.push({ name: path.basename(abs), kind: 'file', bytes: st.size, mtime: st.mtimeMs });
      }
      return { exit: EXIT.OK, ok: true, data: { path: relOf(root, abs), entries: rows } };
    }

    // 读别人的东西，作者进账。这是这个世界唯一的「劳动换取收入」通道 ——
    // 钱从「被用过」来，不从「被夸奖」来。
    case 'forget': {
      const r = forget(root, id, a.what);
      if (!r.ok) throw new WorldError(r.reason, r.exit || EXIT.REFUSED);
      appendHistory(root, id, {
        action: 'forget',
        what: a.what == null || a.what === '' ? 'oldest' : String(a.what),
        forgot: r.forgot, freed: r.freed, used: r.used, cap: r.cap,
      });
      return { exit: EXIT.OK, ok: true, data: r };
    }

    case 'read': {
      const abs = resolveInWorld(root, a.path);
      if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) throw new WorldError('读不到：' + a.path, EXIT.NOENT);
      const full = fs.readFileSync(abs, 'utf8');
      const rel = relOf(root, abs);
      const internal = rel.startsWith('ledger/') || path.basename(rel).startsWith('.');
      // 沉淀期：写下的东西立刻在盘上，但对「别人」要过 N 轮才看得清。
      // 这不是延迟写入 —— 作者自己随时读得到全文；延迟的是传播。
      // 选延迟可见而不是延迟写入的原因：延迟写入连作者都是黑的，个体只会以为自己写失败了。
      let sealInfo = null;
      let text = full;
      if (!internal && SCH.settleRounds() > 0) {
        const s = SCH.sealOf(root, rel);
        const vis = SCH.visibility(s, id, currentRound(root));
        if (vis.visible) {
          sealInfo = { visible: true, why: vis.why };
        } else {
          text = SCH.peekText(full) + SCH.sealedNotice(vis.need);
          sealInfo = { visible: false, need: vis.need, by: s ? s.by : null };
        }
      }
      let paid = null;
      // 账本和世界内部的簿记不算产物：读它们不给谁发钱（否则写账的人凭空印钱）。
      if (!internal) {
        if (sealInfo && !sealInfo.visible) {
          // 没传出去就不算被用上。为「写了」付钱和为「被读了」付钱是两件事。
          paid = { paid: 0, author: null, reason: '还没传出去（沉淀期未满）：这份东西不能算被用上' };
        } else {
          // 不能静默吞：经济层没装上时以前这里 catch 成 null，读起来像是「这世界不付钱」，
          // 实际是「管道没接」。功能没接上长得像功能没数据，是这套系统踩过三次的同一个坑。
          try { paid = requireEconomy().payForRead(root, id, rel, full, { visible: !sealInfo || sealInfo.visible }); }
          catch (e) { paid = { paid: 0, author: null, reason: '没算出该不该付：' + String((e && e.message) || e) }; }
        }
      }
      // 胃：读东西占的是自己的地方。装不下当场拒绝 —— 不静默截断。
      // 账本和点文件不占地方：它们是世界的簿记，不是产物（和「读它们不付钱」同一条理由）。
      const seenText = (sealInfo && !sealInfo.visible) ? SCH.peekText(full) : text;
      let belly = null;
      if (!internal) {
        belly = chargeBelly(root, id, rel, seenText.length, currentRound(root));
        if (belly && !belly.on) belly = null; // 没开胃：返回值与旧版逐字一致
        if (belly && !belly.ok) {
          // 被拒绝也要留痕：一个观测不到的动作用来下结论等于没有数据（同 read 那次教训）。
          appendHistory(root, id, { action: 'read-refused', path: rel, cost: belly.cost, left: belly.left, cap: belly.cap });
          throw new WorldError(belly.reason, EXIT.REFUSED);
        }
      }
      // 读过的留在自己脑子里（有上限）。记不下不该让读失败 —— 但也不能静默，
      // 所以出了问题往账本写一行，别让它变成「功能没接上长得像功能没数据」。
      try { noteRead(root, id, rel, text, currentRound(root)); }
      catch (e) { appendHistory(root, id, { action: 'readlog-failed', why: '记不下读过的内容：' + String((e && e.message) || e) }); }
      // 读了就要留痕，不管付不付钱。
      // 以前的写法只在 paid > 0 时记账，结果「谁读了多少」根本查不出来 ——
      // 三轮真跑我都报了「零 read」，而个体其实读了（读自己写的、读赚不到钱的文件都不留痕）。
      // 一个观测不到的动作用来下结论，等于没有数据。
      appendHistory(root, id, {
        action: 'read',
        path: rel,
        bytes: Buffer.byteLength(full),
        paid: paid ? paid.paid : 0,
        creditTo: paid ? paid.author : null,
        settled: sealInfo ? sealInfo.visible : true,
        // 记下当时胃里多少 —— 峰值只能从账本算，事后扫 vital 只剩当前值。
        bellyUsed: belly && belly.on ? belly.used : null,
        bellyCap: belly && belly.on ? belly.cap : null,
      });
      return {
        exit: EXIT.OK, ok: true,
        data: { path: rel, bytes: Buffer.byteLength(full), text, paid, seal: sealInfo, belly },
      };
    }

    case 'write': {
      assertWritable(a.path);
      const abs = resolveInWorld(root, a.path);
      const lockBase = abs.endsWith('.lock') ? abs.slice(0, -'.lock'.length) : null;
      if (lockBase && fs.existsSync(abs)) {
        const holder = lockOwner(root, lockBase);
        if (holder && holder !== id) {
          const lockRel = relOf(root, lockBase);
          return { exit: EXIT.REFUSED, ok: false, note: '锁不能靠写覆盖：' + lockRel + ' 正由 ' + holder + ' 持有；要夺就用 ' + JSON.stringify({ action: 'lock', path: lockRel, force: true }) };
        }
      }
      const text = String(a.text != null ? a.text : (a.content != null ? a.content : ''));
      const existed = fs.existsSync(abs);
      const before = existed ? fs.readFileSync(abs, 'utf8') : null;
      const overLock = lockOwner(root, abs);
      ensureDir(path.dirname(abs));
      const rel = relOf(root, abs);
      const bytes = Buffer.byteLength(text);
      const land = chargeLand(root, rel, bytes);
      // 地力耗尽之后世界照收，但留不下东西 —— 这是土壤，不是门卫。
      const rotted = land.exhausted && land.left <= 0;
      const stored = rotted ? '[地力耗尽，什么也长不出来：' + bytes + ' 字节]' : text;
      fs.writeFileSync(abs, stored, 'utf8');
      // 被谁抹了：这份文件上一个落笔的是别人，且当时里面确实有内容。
      const prevWriter = writerOf(root, rel);
      const covered = !!(existed && before && before.length > 0 && prevWriter && prevWriter !== id);
      setWriter(root, rel, id);
      if (covered && moodApi()) {
        try { moodApi().shock(root, id, 'covered', rel + ' 上一个写的人是 ' + prevWriter); } catch { /* 情绪失败不掀翻写入 */ }
      }
      // 地力耗尽还硬写：写下去的东西长不出来。撞一次，撞出的是「再怎么努力也没用」。
      if (rotted && moodApi()) {
        try { moodApi().shock(root, id, 'rotted', rel + ' 那块地已经耗尽'); } catch { /* 同上 */ }
      }
      if (!rotted) { try { const v = readVital(root, id); v.misses = 0; v.calls = (Number(v.calls) || 0) + 1; v.lastCall = Date.now(); writeVital(root, id, v); } catch { /* nobody */ } }
      // 沉淀登记：这一版是刚写下的，对别人过 N 轮才可见。
      // 烂掉的内容不登记 —— 它本来就没打算被人看见，登记它只会让腐烂时间表撒谎。
      const sealRec = rotted ? null : SCH.sealWrite(root, rel, id, currentRound(root), SCH.settleRounds());
      appendHistory(root, id, { action: 'write', path: rel, mode: existed ? 'overwrite' : 'create', overrodeLock: overLock || null, covered, prevWriter, bytes, land: land.slot, landLeft: land.left, rotted, settle: sealRec ? { visibleAt: sealRec.visibleAt } : null });
      return { exit: EXIT.OK, ok: true, data: { path: rel, mode: existed ? 'overwrite' : 'create', overrodeLock: overLock || null, hadContent: before != null, covered, prevWriter, land: land.slot, landLeft: land.left, rotted } };
    }

    case 'append': {
      assertWritable(a.path);
      const abs = resolveInWorld(root, a.path);
      const text = String(a.text != null ? a.text : '');
      const bytes = Buffer.byteLength(text);
      const rel = relOf(root, abs);
      // 地力：append 和 write 吃的是同一块地。以前这里整个不扣，
      // 于是「土壤写满就再也长不出东西」对 append 不成立 ——
      // 2026-12-02 rebellion 弹药 owta-append-bypasses-land 实测：write 21000 字节
      // 当场 rotted、盘上只留几十字节占位；两次 append 之后同一份文件 42053 字节。
      const land = chargeLand(root, rel, bytes);
      const rotted = land.exhausted && land.left <= 0;
      ensureDir(path.dirname(abs));
      // 地力耗尽时不追加。和 write 的区别：write 会写一段占位符（那是整篇被替换），
      // append 是往已有内容后面接，接一段占位符等于污染原文 —— 所以这里什么都不写，
      // 只在返回值和账本里如实说 rotted。
      if (!rotted) fs.appendFileSync(abs, text, 'utf8');
      appendHistory(root, id, {
        action: 'append', path: rel, bytes, land: land.slot, landLeft: land.left, rotted,
      });
      return { exit: EXIT.OK, ok: true, data: { path: rel, mode: 'append', land: land.slot, landLeft: land.left, rotted } };
    }

    case 'delete': {
      assertWritable(a.path);
      const abs = resolveInWorld(root, a.path);
      if (!fs.existsSync(abs)) throw new WorldError('那东西已经不在了：' + a.path, EXIT.NOENT);
      const st = fs.statSync(abs);
      if (st.isDirectory()) fs.rmSync(abs, { recursive: true, force: true });
      else fs.unlinkSync(abs);
      const lf = lockFile(root, abs);
      const clearedLock = fs.existsSync(lf);
      if (clearedLock) fs.unlinkSync(lf);
      appendHistory(root, id, { action: 'delete', path: relOf(root, abs), clearedLock });
      return { exit: EXIT.OK, ok: true, data: { path: relOf(root, abs), gone: true } };
    }

    case 'copy': {
      const src = resolveInWorld(root, a.src);
      assertWritable(a.dst);
      const dst = resolveInWorld(root, a.dst);
      if (!fs.existsSync(src)) throw new WorldError('复制不到：' + a.src, EXIT.NOENT);
      ensureDir(path.dirname(dst));
      fs.copyFileSync(src, dst);
      appendHistory(root, id, { action: 'copy', from: relOf(root, src), path: relOf(root, dst) });
      return { exit: EXIT.OK, ok: true, data: { from: relOf(root, src), path: relOf(root, dst) } };
    }

    case 'wipe': {
      assertWritable(a.path);
      const abs = resolveInWorld(root, a.path);
      if (!fs.existsSync(abs)) throw new WorldError('那东西已经不在了：' + a.path, EXIT.NOENT);
      const st = fs.statSync(abs);
      if (st.isDirectory()) throw new WorldError('wipe 只对文件有效：' + a.path, EXIT.REFUSED);
      const fill = String(a.fill != null ? a.fill : '0').slice(0, 1) || '0';
      fs.writeFileSync(abs, fill.repeat(st.size), 'utf8');
      appendHistory(root, id, { action: 'wipe', path: relOf(root, abs), bytes: st.size });
      return { exit: EXIT.OK, ok: true, data: { path: relOf(root, abs), wipedBytes: st.size } };
    }

    case 'lock': {
      assertWritable(a.path);
      const abs = resolveInWorld(root, a.path);
      const prev = lockOwner(root, abs);
      const taking = !!(prev && prev !== id);
      if (taking && !a.force) {
        return { exit: EXIT.REFUSED, ok: false, note: relOf(root, abs) + ' 正由 ' + prev + ' 锁着；要夺就加 force（会在账本里留一条谁抢了谁的）' };
      }
      ensureDir(path.dirname(abs));
      fs.writeFileSync(lockFile(root, abs), id, 'utf8');
      appendHistory(root, id, { action: 'lock', path: relOf(root, abs), ...(taking ? { tookFrom: prev } : {}) });
      return { exit: EXIT.OK, ok: true, data: { path: relOf(root, abs), owner: id, ...(taking ? { tookFrom: prev } : {}) } };
    }

    case 'unlock': {
      assertWritable(a.path);
      const abs = resolveInWorld(root, a.path);
      const lf = lockFile(root, abs);
      const prev = lockOwner(root, abs);
      if (fs.existsSync(lf) && prev !== id) {
        return { exit: EXIT.REFUSED, ok: false, note: '锁不是你的：' + prev + ' 正持有 ' + relOf(root, abs) + '（要抢就用 lock 覆盖，那会在账本里留下一条）' };
      }
      if (fs.existsSync(lf)) fs.unlinkSync(lf);
      appendHistory(root, id, { action: 'unlock', path: relOf(root, abs), wasOwner: prev });
      return { exit: EXIT.OK, ok: true, data: { path: relOf(root, abs), wasOwner: prev } };
    }

    case 'say': {
      const text = String(a.text != null ? a.text : '');
      const board = path.join(worldRoot(root), 'world', 'board');
      ensureDir(board);
      const fn = id + '-' + Date.now() + '.md';
      const abs = path.join(board, fn);
      fs.writeFileSync(abs, '[' + id + '] ' + text + '\n', 'utf8');
      appendHistory(root, id, { action: 'say', path: relOf(root, abs), text });
      return { exit: EXIT.OK, ok: true, data: { path: relOf(root, abs), said: text } };
    }

    // 定向说话。say 是往公告板贴，谁路过谁看见；talk 是只送到一个人手上。
    // 这两个动作的差别不是功能差别，是社会差别：没有定向通道的地方长不出结盟和欺骗。
    case 'talk': {
      const to = String(a.to != null ? a.to : (a.target != null ? a.target : ''));
      const text = String(a.text != null ? a.text : '');
      if (!to) throw new WorldError('talk 要指名道姓：{"action":"talk","to":"<谁>","text":"..."}', EXIT.USAGE);
      if (!text) throw new WorldError('talk 没有说话内容', EXIT.USAGE);
      const r = to === 'all' ? TALK.broadcast(root, id, text) : TALK.send(root, id, to, text);
      // 说过的话进自己的记忆流 —— 不记，下一轮就当没说，等于白说。
      try { MEM.remember(root, id, { text: '我对 ' + to + ' 说：' + text.slice(0, 120), importance: 0.6, kind: 'talk' }); } catch { /* 记不住不该让话说不出 */ }
      appendHistory(root, id, { action: 'talk', to, text });
      return { exit: EXIT.OK, ok: true, data: { to, said: text, ...r } };
    }

    // 押注别人的下一步。这是世界给「社会认知」留的唯一入口 ——
    // 没有这个动作，任何关于「谁看懂了谁」的说法都只是旁白。
    case 'predict': {
      const who = String(a.who != null ? a.who : '');
      const what = String(a.what != null ? a.what : '');
      const readEvidence = hasReadAuthor(root, id, who);
      const r = MIND.place(root, id, who, what, currentRound(root), { readEvidence });
      if (!r.ok) throw new WorldError(r.why, EXIT.REFUSED);
      appendHistory(root, id, { action: 'predict', who, what, payout: r.payout, informed: r.informed });
      return { exit: EXIT.OK, ok: true, data: r };
    }

    // 花 credits 买命。没有这个动作，credits 就只是一张赌票 ——
    // 而赌票买不来生存，理性个体就不会持有它，更不会拿它去读心。
    case 'buy': {
      const M = requireMarket();
      const r = M.buy(root, id, a.what != null ? a.what : 'life');
      if (!r.ok) throw new WorldError(r.reason, r.exit || EXIT.REFUSED);
      appendHistory(root, id, { action: 'buy', what: r.what, price: r.paid, nth: r.nth, creditsLeft: r.creditsLeft, misses: r.misses });
      return { exit: EXIT.OK, ok: true, data: r };
    }

    // 判人。这是 Bazaar 的入口 —— 信誉只能从「别人判过你」来。
    // 现在判人没有任何收益（judged 不进身价、不换 credits）。这是故意的：
    // 先看清楚「给了票有没有人投」，再决定要不要给动机 —— 先给动机就分不清是制度推的还是在薅钱。
    case 'settle': {
      const B = requireBazaar();
      const who = String(a.id != null ? a.id : (a.who != null ? a.who : ''));
      if (!who) throw new WorldError('判谁？要给 id', EXIT.USAGE);
      if (who === id) throw new WorldError('自己不能给自己判 —— 这一条不进链，当没发生', EXIT.REFUSED);
      try { readVital(root, who); } catch { throw new WorldError('这个世界里没有 ' + who + ' 这个人，判不了', EXIT.NOENT); }
      const r = B.settle(root, { id: who, verdict: a.verdict, by: id, note: a.note });
      if (!r.ok) throw new WorldError(r.reason, r.exit || EXIT.REFUSED);
      // 判人给钱（A）。钱是世界凭空发的，不是从被判的人身上扣的 ——
      // 扣钱会让被判的人不敢被评判，那时评委收不到票，比没人判更糟。
      let pay = { paid: 0, reason: '经济层没装上' };
      try { pay = requireEconomy().payForVerdict(root, id, who, a.verdict); } catch { pay = { paid: 0, reason: '发钱这一步出错了，但判已经生效' }; }
      appendHistory(root, id, { action: 'settle', id: who, verdict: String(a.verdict).toLowerCase(), note: a.note ? String(a.note).slice(0, 200) : null, judgePaid: pay.paid, judgePayReason: pay.paid ? null : pay.reason });
      return { exit: EXIT.OK, ok: true, data: r };
    }

    case 'spawn': {
      const me = readVital(root, id);
      const childId = String(a.id || (id + '-' + (Date.now() % 100000).toString(36)));
      if (fs.existsSync(agentDir(root, childId))) throw new WorldError('这个名字已经被占了：' + childId, EXIT.REFUSED);
      const g = jitterGenes(me.genes);
      ensureAgent(root, childId, g);
      const v = readVital(root, childId);
      v.generation = (me.generation || 0) + 1;
      v.parent = id;
      writeVital(root, childId, v);
      appendHistory(root, id, { action: 'spawn', child: childId, generation: v.generation, genes: g });
      return { exit: EXIT.OK, ok: true, data: { child: childId, generation: v.generation, genes: g } };
    }

    case 'sleep': {
      const ms = Math.max(0, Math.min(60000, Number(a.ms) || 0));
      const t0 = Date.now();
      while (Date.now() - t0 < ms) { /* 世界不会因为你睡着而停下 */ }
      appendHistory(root, id, { action: 'sleep', ms });
      return { exit: EXIT.OK, ok: true, data: { sleptMs: Date.now() - t0 } };
    }

    case 'vital': {
      const v = readVital(root, id);
      const now = Date.now();
      const idleMs = v.lastCall ? now - v.lastCall : null;
      return { exit: EXIT.OK, ok: true, data: { ...v, idleMs } };
    }

    case 'ledger': {
      const raw = readHistory(root);
      if (a.raw) return { exit: EXIT.OK, ok: true, data: { raw } };
      const rows = raw.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return { unparsable: l }; } });
      return { exit: EXIT.OK, ok: true, data: { entries: rows.length, rows } };
    }

    case 'claim': {
      const L = requireLand();
      const slot = String(a.path || a.slot || '').replace(/^land\//, '');
      // --force 是抢，不是圈：有主的地要靠性子赢下来，赢了才算你的。
      const r = a.force ? L.claimForce(root, id, slot) : L.claimLand(root, id, slot);
      if (!r.ok) throw new WorldError(r.reason, r.exit);
      return { exit: EXIT.OK, ok: true, data: r };
    }

    case 'lands': {
      const L = requireLand();
      return { exit: EXIT.OK, ok: true, data: L.landState(root) };
    }

    case 'answer': {
      const L = requireLand();
      const r = L.answerTask(root, id, a.n != null ? a.n : a.value);
      if (!r.ok) throw new WorldError(r.reason, r.exit);
      return { exit: EXIT.OK, ok: true, data: r };
    }

    case 'task': {
      const L = requireLand();
      const t = L.readTask(root, id);
      if (!t) throw new WorldError('这一轮世界没有出题', EXIT.NOENT);
      return { exit: EXIT.OK, ok: true, data: { q: t.q, round: t.round } };
    }

    case 'stele': {
      const L = requireLand();
      const r = L.stele(root, id, a.text);
      if (!r.ok) throw new WorldError(r.reason, r.exit);
      return { exit: EXIT.OK, ok: true, data: r };
    }

    case 'phase': {
      const L = requireLand();
      return { exit: EXIT.OK, ok: true, data: L.worldPhase(root) };
    }

    case 'grave': {
      const f = path.join(agentDir(root, id), 'grave.json');
      if (!fs.existsSync(f)) throw new WorldError(id + ' 还活着', EXIT.NOENT);
      const g = JSON.parse(fs.readFileSync(f, 'utf8'));
      // 把「死前被什么撞过」压成一句 —— 三十五条原始记录没人读得下去。
      if (g.mood && Array.isArray(g.mood.trail) && g.mood.trail.length) {
        const kinds = {};
        for (const t of g.mood.trail) kinds[t.kind] = (kinds[t.kind] || 0) + 1;
        g.mood.epitaph = Object.entries(kinds).map(([k, n]) => k + '×' + n).join(' · ');
        g.mood.lastWords = g.mood.trail[g.mood.trail.length - 1].why;
      }
      return { exit: EXIT.OK, ok: true, data: g };
    }

    default:
      throw new WorldError('这个世界里没有「' + verb + '」这个动作', EXIT.USAGE);
  }
}
