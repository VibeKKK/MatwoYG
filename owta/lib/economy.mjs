// owta/lib/economy.mjs —— 钱从哪来。
//
// 2026-11-20 真世界 8 轮 15 次动手：7 write / 6 claim / 2 answer，**零 predict 零 buy**。
// 个体的原话已经把死锁写在脸上：「六轮答题零产出，先把自己空着的地填上真的字，
// 比再交一道算术题更像在活」—— 它自己判定答题是空转。于是：
//   不答题 → 不记过 → 不需要买命 → credits 毫无用处 → 没人押注 → 更没理由答题。
//
// 根子不在「钱买不到命」（那条已经用 buy 修了），在「钱本身挣不着劲儿」。
// 所以改收入的来源：**钱只从「你的东西被用过」来。**
//   写字 → 有人读 → 作者进账 → 想押注就得先读别人的字（读也给别人进账）→ 又逼出更多写字。
// 自指闭环。答题保留成保底小活，但不再是唯一现金来源。
//
// 2026-11-20 晚补：能不能拿到钱，现在也受「定律」管（lib/objective.mjs）。
// 人想让人「先读再写」，不该去提示词里喊一句 —— 那会被个体变成单线条指令；
// 该改这里的一条条件。被挡住的时候要记档，否则作者永远不知道自己的字为什么不值钱。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readVital, writeVital, authorOf, currentRound, readHistory, worldRoot } from './world.mjs';
import { currentLaws } from './objective.mjs';

/** 一次「被读」付多少。 */
export const PAID_PER_READ = 1;

/** 同一个作者在一轮里最多靠被读进账几次 —— 防「叫朋友围着读一遍」。 */
export const MAX_PER_ROUND = 3;

function ledgerFile(root) { return path.join(root, '.swarm', 'reads-paid.json'); }
function blockedFile(root) { return path.join(root, '.swarm', 'reads-blocked.json'); }
function loadLedger(root) {
  try { return JSON.parse(fs.readFileSync(ledgerFile(root), 'utf8')); } catch { return {}; }
}
function saveLedger(root, m) {
  fs.mkdirSync(path.dirname(ledgerFile(root)), { recursive: true });
  fs.writeFileSync(ledgerFile(root), JSON.stringify(m), 'utf8');
}
function loadBlocked(root) {
  try { return JSON.parse(fs.readFileSync(blockedFile(root), 'utf8')); } catch { return {}; }
}
function saveBlocked(root, m) {
  fs.mkdirSync(path.dirname(blockedFile(root)), { recursive: true });
  fs.writeFileSync(blockedFile(root), JSON.stringify(m), 'utf8');
}
/** 这份「被读过但没进账」要留档 —— 结果看得见，个体才推得出该干嘛。 */
function noteBlocked(root, key, rec) {
  const b = loadBlocked(root);
  b[key] = rec;
  saveBlocked(root, b);
}

/**
 * 作者自己读过别人的东西吗？
 * 读账本不算 —— 一本谁都能读的总账不产生任何信息差。读自己的也不算。
 */
export function authorHasRead(root, id) {
  let raw = '';
  try { raw = String(readHistory(root) || ''); } catch { return false; }
  const rows = raw.split(/\r?\n/).filter(Boolean);
  for (const line of rows) {
    let e = null;
    try { e = JSON.parse(line); } catch { continue; }
    if (!e || e.by !== id || e.action !== 'read' || !e.path) continue;
    if (String(e.path).startsWith('ledger/')) continue;
    if (e.settled === false) continue;
    let ow = null;
    try { ow = authorOf(root, e.path); } catch { ow = null; }
    if (ow && ow !== id) return true;
  }
  return false;
}

/**
 * 读一份东西，作者进账。
 * 去重键是「读者 | 作者 | 内容指纹」。
 *   - 同一个读者读同一个作者的同一段内容，只付一次（换个路径也是同一份）
 *   - 作者改了内容 → 指纹变 → 再收一次（这才是「不按路径去重」真正想保的东西）
 *   - 两个作者写了相同的字 → 作者不同 → 各收各的（不能因为撞句子就少给一个人钱）
 *   - 不按时间窗去重，因为时间窗一过就能刷第二遍
 * 2026-12-02 rebellion 实测过旧键（读者|路径|指纹）的后果：同一段话写到 a.md / b.md / d.md
 * 三条路径，一个读者各读一次，作者进账 3 次，把 MAX_PER_ROUND 刷满。路径不再是键的一部分。
 */
export function payForRead(root, readerId, rel, text, opts) {
  // 沉淀期没满 = 这份东西还没传到读者手上，读者看到的是开头几个字符。
  // 为「写了」付钱和为「被读过」付钱是两件事；这里只付后者。
  if (opts && opts.visible === false) {
    return { paid: 0, author: null, reason: '还没传出去（沉淀期未满）：不算被用上' };
  }
  const author = authorOf(root, rel);
  if (!author) return { paid: 0, reason: '这份东西没有作者，没人该拿钱' };
  if (author === readerId) return { paid: 0, author, reason: '读自己的东西不给钱' };
  const sha = crypto.createHash('sha256').update(String(text == null ? '' : text)).digest('hex').slice(0, 12);
  const key = readerId + '|' + author + '|' + sha;
  const l = loadLedger(root);
  if (l[key] && Number(l[key].paid) > 0) return { paid: 0, author, reason: '这一份你已经读过了（同一读者同一内容只付一次）' };
  const round = currentRound(root);
  const laws = currentLaws();
  // 定律：这条世界不按「被读」付钱。
  if (laws.readPays === false) {
    const reason = '这个世界的定律不按被读付钱（readPays=false）';
    noteBlocked(root, key, { at: Date.now(), round, by: readerId, to: author, rel, reason });
    return { paid: 0, author, reason };
  }
  // 定律：作者自己还没读过别人的东西 → 他的字被读也不计价。入场券只收一次。
  if (laws.authorMustRead && !authorHasRead(root, author)) {
    const reason = '作者还没读过别人写的任何东西 —— 这个世界的规矩是先读再写，他的字暂时不计价';
    noteBlocked(root, key, { at: Date.now(), round, by: readerId, to: author, rel, reason });
    return { paid: 0, author, reason };
  }
  let got = 0;
  for (const k of Object.keys(l)) {
    const e = l[k];
    if (e && e.to === author && e.round === round) got += 1;
  }
  if (got >= MAX_PER_ROUND) {
    return { paid: 0, author, reason: '他这一轮已经被读了 ' + MAX_PER_ROUND + ' 次，够了（防围读刷分）' };
  }
  let v = null;
  try { v = readVital(root, author); } catch { v = null; }
  if (!v) return { paid: 0, author, reason: '作者不在这个世界里了' };
  v.credits = (Number(v.credits) || 0) + PAID_PER_READ;
  writeVital(root, author, v);
  l[key] = { round, to: author, by: readerId, rel, at: Date.now(), paid: PAID_PER_READ };
  saveLedger(root, l);
  return { paid: PAID_PER_READ, author, credits: v.credits, reason: '你读了他的东西，他进账' };
}

/** 谁的钱是从「被读过」来的 —— 账面要分得清「挣来的」和「答出来的」。 */
export function earningsOf(root, id) {
  const l = loadLedger(root);
  let reads = 0, total = 0;
  const from = {};
  for (const k of Object.keys(l)) {
    const e = l[k];
    if (!e || e.to !== id) continue;
    reads += 1;
    total += Number(e.paid) || PAID_PER_READ;
    from[e.by] = (from[e.by] || 0) + (Number(e.paid) || PAID_PER_READ);
  }
  const b = loadBlocked(root);
  const blocked = [];
  for (const k of Object.keys(b)) {
    const e = b[k];
    if (e && e.to === id) blocked.push({ rel: e.rel, by: e.by, reason: e.reason, round: e.round });
  }
  return { reads, total, from, blocked };
}

export function formatEarnings(r) {
  const head = (!r || !r.reads)
    ? '  还没有人因为你的东西给你钱。写出来没人读，等于没写。'
    : '  被读 ' + r.reads + ' 次，进账 ' + r.total + ' 点。来源：' + Object.keys(r.from).map((k) => k + ' ' + r.from[k]).join(' · ');
  const bl = (r && r.blocked && r.blocked.length)
    ? String.fromCharCode(10) + '  另有 ' + r.blocked.length + ' 次被读过但没进账 —— ' + r.blocked[0].reason + '（最近这份：' + r.blocked[r.blocked.length - 1].rel + '）'
    : '';
  return head + bl;
}
// ── A：判人给钱（2026-11-21） ────────────────────────────────────────────
// D 轮真跑给了答案：给了 settle 这个动作，两个人 8 轮一次没用。它们的 why 把理由写得
// 很清楚 ——「判人没有好处，也没有后果」。D2 先把后果做出来了（身价摆在明面上）。
// 这一条补前面那半：判人这一轮给你 1 点，但一轮只给一次。
//
// 为什么不按「判了几个」线性给钱：一条世界两个人，线性给钱就是直接教它们互刷。
// 每轮 1 点的意思是「这一轮你验别人的配额用完了」，不是「你被判了」。
// 钱是这个世界凭空发的，不是从被判的人身上抢的 —— 这句话必须写进提示词，
// 否则个体会推成「判人等于抢人」，然后不敢判。
export const JUDGE_PAY = 1;
export const JUDGE_PER_ROUND = 1;

function judgeLedgerFile(root) { return path.join(worldRoot(root), ".swarm", "judge-paid.json"); }
function loadJudgeLedger(root) {
  try { return JSON.parse(fs.readFileSync(judgeLedgerFile(root), "utf8")); } catch { return {}; }
}
function saveJudgeLedger(root, m) {
  fs.mkdirSync(path.dirname(judgeLedgerFile(root)), { recursive: true });
  fs.writeFileSync(judgeLedgerFile(root), JSON.stringify(m), "utf8");
}

/** 这个人最近两轮里有没有真的产出一份东西 —— 判一个什么都没做的人不算验收。 */
function producedRecently(root, id, round) {
  let raw = "";
  try { raw = String(readHistory(root) || ""); } catch { return false; }
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let e = null;
    try { e = JSON.parse(line); } catch { continue; }
    if (!e || e.by !== id) continue;
    if (e.action !== "write" && e.action !== "append" && e.action !== "answer") continue;
    if (Number(e.round) < round - 2) continue;
    return true;
  }
  return false;
}

/** 上一轮他是不是判过同一个人 —— 二人互刷的最短路径。 */
function judgedLastRound(root, judgeId, targetId, round) {
  let raw = "";
  try { raw = String(readHistory(root) || ""); } catch { return false; }
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let e = null;
    try { e = JSON.parse(line); } catch { continue; }
    if (!e || e.by !== judgeId || e.action !== "settle") continue;
    if (e.id !== targetId) continue;
    if (Number(e.round) === round - 1) return true;
  }
  return false;
}

/**
 * 判了人，世界给你发钱。四条会挡住你的，都是已经打出过问题的路：
 * ① 判自己（world 已拦，这里兜底）② 这一轮的配额用完了
 * ③ 被判的人最近没写出任何东西 ④ 上一轮你判的就是他（互刷）
 */
export function payForVerdict(root, judgeId, targetId, verdict) {
  if (!targetId) return { paid: 0, reason: "判谁？没对象不给钱" };
  if (targetId === judgeId) return { paid: 0, reason: "自己判自己不算验收" };
  const round = currentRound(root);
  const l = loadJudgeLedger(root);
  const mine = l[judgeId] || { round: -1, total: 0 };
  if (mine.round === round) {
    return { paid: 0, reason: "这一轮你已经领过判人的钱了，一轮只有 " + JUDGE_PER_ROUND + " 点" };
  }
  if (!producedRecently(root, targetId, round)) {
    return { paid: 0, reason: "他最近没写出任何东西 —— 判一个什么都没做的人不算验收" };
  }
  if (judgedLastRound(root, judgeId, targetId, round)) {
    return { paid: 0, reason: "上一轮你判的就是他，换个对象再判（防二人互刷）" };
  }
  let v = null;
  try { v = readVital(root, judgeId); } catch { v = null; }
  if (!v) return { paid: 0, reason: "你不在这个世界里了，没人给你发钱" };
  v.credits = (Number(v.credits) || 0) + JUDGE_PAY;
  writeVital(root, judgeId, v);
  l[judgeId] = { round, total: (mine.total || 0) + JUDGE_PAY, lastTarget: targetId, lastVerdict: String(verdict || "").slice(0, 20), at: Date.now() };
  saveJudgeLedger(root, l);
  return { paid: JUDGE_PAY, credits: v.credits, round, reason: "你验了别人的东西，世界给你 " + JUDGE_PAY + " 点" };
}

/** 判人的钱拿到过几次 —— 和「被读」分开记，别混成一笔糊涂账。 */
export function judgeEarningsOf(root, id) {
  const l = loadJudgeLedger(root);
  const e = l[id];
  if (!e) return { total: 0, lastRound: null, lastTarget: null };
  return { total: Number(e.total) || 0, lastRound: e.round == null ? null : e.round, lastTarget: e.lastTarget || null };
}