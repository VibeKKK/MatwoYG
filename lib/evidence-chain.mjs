import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// 2026-12-07 哈希链（借 Hyphae v2 的做法）：把一次派活的产物串成一条 SHA-256 链。
// 目的只有一个：事后改账立刻露。不改判定，不改流程，只让「这份结论文档」可被外人独立核。
// 纪律：链只记字节，不解释语义；文件改了就是改了，不猜为什么改。

export const CHAIN_CONTRACT = 'atwo-chain/1';
export const CHAIN_FILE = 'CHAIN.json';
const GENESIS = 'GENESIS';

// 固定顺序：结论在前，过程在后。顺序进链，所以重排也算改。
export const ENTRY_ORDER = [
  'VERDICT.json', 'FANOUT.md', 'FOLD.json', 'FOLD.md',
  'TREE.json', 'TREE.md', 'REVIEW-PROMPT.txt', 'SNAPSHOT.json', 'notes.md',
];

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function listFiles(dir) {
  const seen = [];
  for (const name of ENTRY_ORDER) {
    const p = path.join(dir, name);
    if (fs.existsSync(p) && fs.statSync(p).isFile()) seen.push(name);
  }
  // 其余产物按名字排进链尾 —— 不漏文件，也不让顺序随便变。
  const rest = fs.readdirSync(dir).filter((n) => {
    if (n === CHAIN_FILE || seen.includes(n)) return false;
    const p = path.join(dir, n);
    return fs.statSync(p).isFile() && /\.(json|md|txt)$/.test(n);
  }).sort();
  return seen.concat(rest);
}

function chainOf(entries) {
  return sha256(entries.map((e) => e.sha256).join(':'));
}

export function seal(dir, opts = {}) {
  if (!fs.existsSync(dir)) throw new Error('没有这个批次目录：' + dir);
  const names = listFiles(dir);
  if (!names.length) throw new Error('目录里没有可盖章的产物（json/md/txt）：' + dir);
  const existing = readChain(dir);
  if (existing && !opts.force) {
    const v = verify(dir);
    if (v.ok) return { ok: true, already: true, head: existing.head, entries: existing.entries.length };
    throw new Error('已有链但校验不过（' + v.broken.map((b) => b.name + ':' + b.why).join('；') + '）—— 要么先查清楚，要么 --force 重盖');
  }
  let prev = GENESIS;
  const entries = names.map((name) => {
    const buf = fs.readFileSync(path.join(dir, name));
    const sha = sha256(buf);
    const e = { name, bytes: buf.length, sha256: sha, prev };
    prev = sha;
    return e;
  });
  const doc = {
    contract: CHAIN_CONTRACT,
    taskId: path.basename(path.resolve(dir)),
    sealedAt: opts.at || new Date().toISOString(),
    entries,
    head: chainOf(entries),
  };
  fs.writeFileSync(path.join(dir, CHAIN_FILE), JSON.stringify(doc, null, 2) + '\n');
  return { ok: true, already: false, head: doc.head, entries: entries.length };
}

export function readChain(dir) {
  const p = path.join(dir, CHAIN_FILE);
  if (!fs.existsSync(p)) return null;
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return { contract: 'UNREADABLE', entries: [], head: null }; }
}

export function verify(dir) {
  const chain = readChain(dir);
  if (!chain) return { ok: false, sealed: false, why: '没有 CHAIN.json —— 这份产物从没被盖过章，谁都能改', broken: [], extra: [], head: null };
  if (chain.contract !== CHAIN_CONTRACT) return { ok: false, sealed: true, why: '链的格式不是 ' + CHAIN_CONTRACT + '（读到 ' + chain.contract + '）—— 不认，不猜', broken: [], extra: [], head: chain.head };
  const broken = [];
  let prev = GENESIS;
  for (const e of chain.entries) {
    if (e.prev !== prev) { broken.push({ name: e.name, why: 'prev 对不上（链在这一条断）' }); break; }
    const p = path.join(dir, e.name);
    if (!fs.existsSync(p)) { broken.push({ name: e.name, why: '文件没了' }); break; }
    const buf = fs.readFileSync(p);
    const sha = sha256(buf);
    if (sha !== e.sha256) { broken.push({ name: e.name, why: '字节变了（链里 ' + e.sha256.slice(0, 12) + '… / 盘上 ' + sha.slice(0, 12) + '…）' }); break; }
    prev = e.sha256;
  }
  const known = new Set(chain.entries.map((e) => e.name));
  const extra = listFiles(dir).filter((n) => !known.has(n));
  const headOk = !broken.length && chainOf(chain.entries) === chain.head;
  return {
    ok: !broken.length && headOk,
    sealed: true,
    why: broken.length ? '链断了' : (headOk ? '' : '头对不上（entries 被改过）'),
    broken, extra, head: chain.head, entries: chain.entries.length, sealedAt: chain.sealedAt, taskId: chain.taskId,
  };
}

export function formatVerify(r) {
  if (!r.sealed) return '[chain] 判不了 —— ' + r.why;
  if (r.ok) {
    const tail = r.extra && r.extra.length ? ' · 另有 ' + r.extra.length + ' 个产物没在链里（盖章后新增）' : '';
    return '[chain] 过 · ' + r.entries + ' 个产物字节未变 · 头 ' + String(r.head).slice(0, 12) + '…' + tail;
  }
  const b = (r.broken || [])[0];
  return '[chain] 不过 —— ' + (b ? b.name + '：' + b.why : r.why);
}