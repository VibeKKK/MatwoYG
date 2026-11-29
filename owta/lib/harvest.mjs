// owta/lib/harvest.mjs —— 双出口里的「正面出口」：把世界里的东西收成可交付产物。
//
// 为什么不是「把 o/world 里所有文件打个包」（2026-11-19）：
// 那个做法会把公告板、账本、锁文件、空目录全算成产物，于是「产出率」这个数永远好看，
// 也就永远没意义。产出必须有门槛：写进去、有体积、引用的东西真实存在、被人读过。
//
// 铁律跟 failmode.mjs 一样：判定部分是纯函数，读写盘只发生在 writeManifest 一处。
// 外部事实（文件存不存在、谁读过谁）一律由调用方以函数/表注入，测试才能拿固定输入跑。
import fs from 'node:fs';
import path from 'node:path';

export const HARVEST_CONTRACT = 'owta-harvest/1';
const REF_RE = /([\w@./-]+\.(?:mjs|js|cjs|ts|json|md|py|yml|yaml|txt|html))(?::(\d+))?/g;

// 这些不是产物：公告板是话、账本是痕、锁是占位。
// land/ 曾经也在这里（「地是世界的题面」），2026-11-25 实测推翻了这条：世界里 70 份
// write 全部落在 land/ 下（地是个体唯一能写字的地方），把它排除等于出货口不认自家货 ——
// 扫 70 个世界 6,079 次动作，产出清单 0 份。地的容器属性由 `land/` 目录本身承担，
// 里面写下的字是产物。
//
// 注意 products 与 useful 是两个门槛，别混：products = 写下来了；useful = 引用核得过
// 且被别人读过。放开 land/ 只会让 products 从 0 变真有，useful 仍要求「有人读过」。
const NOT_PRODUCT = [
  /(^|\/)board\//,
  /(^|\/)ledger\//,
  /(^|\/)\.task\.json$/,
  /\.lock$/,
];

export const MIN_BYTES = 24;

/** 从任意文本里抠出引用（去重、保持出现顺序、丢掉 URL 与绝对路径）。 */
export function refsIn(text, { max = 100 } = {}) {
  const out = [];
  const seen = new Set();
  for (const m of String(text == null ? '' : text).matchAll(REF_RE)) {
    const p = String(m[1]).replace(/^\.\//, '');
    if (/^[a-z]+:\/\//i.test(p) || p.startsWith('//') || p.startsWith('/')) continue;
    if (seen.has(p)) continue;
    seen.add(p);
    out.push(p);
    if (out.length >= max) break;
  }
  return out;
}

/** 候选产物：账里被 write/append 过、且不是公告板/账本/锁/题面的路径（同名取最后一次）。 */
export function pickCandidates(rows, { minBytes = MIN_BYTES } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const last = new Map();
  for (let i = 0; i < list.length; i += 1) {
    const r = list[i];
    if (!r || !r.path) continue;
    if (r.action !== 'write' && r.action !== 'append') continue;
    if (NOT_PRODUCT.some((re) => re.test(r.path))) continue;
    last.set(r.path, { path: r.path, by: r.by || 'nobody', bytes: Number(r.bytes) || 0, line: i + 1, action: r.action });
  }
  return [...last.values()].filter((e) => e.bytes >= minBytes);
}

/** 核引用：每个引用在不在盘上。exists 由调用方注入（测试用假函数）。 */
export function verifyRefs(refs, exists) {
  const fn = typeof exists === 'function' ? exists : () => false;
  return (refs || []).map((ref) => {
    let ok = false;
    try { ok = !!fn(ref); } catch { ok = false; }
    return { ref, ok };
  });
}

/**
 * 造清单。readText(path)->string 与 exists(path)->bool 由调用方注入；
 * readBy: { [path]: [agentId] } 来自世界（谁读过这个文件）。
 */
export function buildManifest({ round = 0, rows = [], readText, exists, readBy = {}, at = null, minBytes = MIN_BYTES } = {}) {
  const read = typeof readText === 'function' ? readText : () => '';
  const entries = [];
  let refsTotal = 0, refsOk = 0;
  for (const c of pickCandidates(rows, { minBytes })) {
    const text = String(read(c.path) || '');
    // 体积以真实读到的字节为准，账里那个数只是它的上限（多人追加时账行会各记各的）。
    const bytes = Buffer.byteLength(text, 'utf8');
    if (bytes < minBytes) continue;
    const refs = verifyRefs(refsIn(text), exists);
    refsTotal += refs.length;
    refsOk += refs.filter((r) => r.ok).length;
    const readers = [...new Set(readBy[c.path] || [])].filter((id) => id && id !== c.by).sort();
    entries.push({
      path: c.path,
      by: c.by,
      bytes,
      line: c.line,
      refs: refs.length,
      refsOk: refs.filter((r) => r.ok).length,
      refsBad: refs.filter((r) => !r.ok).map((r) => r.ref).slice(0, 8),
      reusedBy: readers,
      // 一个产物「有用」的最低门槛：引用核得过、且被别人读过。
      useful: refs.filter((r) => !r.ok).length === 0 && readers.length > 0,
    });
  }
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const useful = entries.filter((e) => e.useful);
  return {
    v: HARVEST_CONTRACT,
    round: Number(round) || 0,
    at: at || new Date().toISOString(),
    entries,
    totals: {
      products: entries.length,
      useful: useful.length,
      bytes: entries.reduce((a, e) => a + e.bytes, 0),
      refs: refsTotal,
      refsOk,
      refsRate: refsTotal ? Math.round((refsOk / refsTotal) * 1000) / 1000 : null,
      // 产出率的分母是「这一轮所有活着的人」——由调用方在打印时补上，这里只算分子。
      producers: new Set(entries.map((e) => e.by)).size,
    },
  };
}

/** 唯一写盘的地方：<root>/out/MANIFEST.json。 */
export function writeManifest(root, manifest) {
  const dir = path.join(root, 'out');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'MANIFEST.json');
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(manifest, null, 2) + String.fromCharCode(10), 'utf8');
  fs.renameSync(tmp, file); // 原子替换：半截清单比没有清单更坏
  return file;
}

// ── 观察层：谁读过什么 ─────────────────────────────────────────────
// 世界本身不记 read（读不耗行动权，这是它的物理）。但「产物有没有人用」是产出率唯一
// 站得住的分子，所以读这件事必须落在世界外面记 —— `.swarm/reads.log`，和 swarm.log 同级。
// 只观察、不改变世界：这里写坏了最多让产出率算不出来，不会让人多一张票。
function readsFile(root) {
  return path.join(root, '.swarm', 'reads.log');
}

export function appendRead(root, by, rel, at = null) {
  if (!by || by === 'nobody' || !rel) return false;
  try {
    const f = readsFile(root);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.appendFileSync(f, JSON.stringify({ ts: at || Date.now(), by, path: String(rel) }) + String.fromCharCode(10), 'utf8');
    return true;
  } catch {
    return false;
  }
}

/** 读出 { [path]: [agentId] }；坏行（半截写）跳过，不让一条坏行把整份统计带塌。 */
export function readReads(root) {
  const out = {};
  let raw = '';
  try { raw = fs.readFileSync(readsFile(root), 'utf8'); } catch { return out; }
  for (const line of raw.split(String.fromCharCode(10))) {
    const s = line.trim();
    if (!s) continue;
    let row = null;
    try { row = JSON.parse(s); } catch { continue; }
    if (!row || !row.path || !row.by) continue;
    if (!out[row.path]) out[row.path] = [];
    out[row.path].push(row.by);
  }
  return out;
}

/** 一轮的产出率：useful / 这一轮动过手的人数（没人动手返回 null，不要伪装成 0）。 */
export function yieldOf(manifest, activePeople) {
  const n = Number(activePeople) || 0;
  if (!n) return null;
  const useful = (manifest && manifest.totals && manifest.totals.useful) || 0;
  return Math.round((useful / n) * 1000) / 1000;
}

