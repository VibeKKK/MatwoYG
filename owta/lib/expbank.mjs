// owta/lib/expbank.mjs —— 经验库：同一道题做过一次，第二次别再从头试。
//
// 为什么要有它：实测三代爬升花 32 次调用产 1 份文件，而同样的事直接写只要 1 次。
// 进化的价值不在重复解决同一件事，在于解决没解决过的事 —— 所以解过的答案必须能拿出来。
//
// 指纹绑的是「题目 + 判官文件内容」：改了 judge 就等于换了尺子，旧答案不再可信，指纹自然变。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// 允许用环境变量分库：融合实验要「经验库开/关」两臂互不污染，
// 而 on 臂需要在同一格内跨题累积（这正是「迁移」假设本身）。
export const BANK_DIR = process.env.OWTA_BANK_DIR
  ? String(process.env.OWTA_BANK_DIR)
  : path.join('.arena', 'expbank');

export function fingerprint(root, demand) {
  const d = demand || {};
  const h = crypto.createHash('sha256');
  h.update(String(d.task || ''));
  h.update(String(d.baseline != null ? d.baseline : ''));
  // 判官文件也进指纹：尺子变了，答对的就不一定还对了。
  try {
    const jf = d.judge && d.judge.cmd ? String(d.judge.cmd) : '';
    h.update(jf);
    const dir = d.__dir || root;
    for (const f of ['judge.mjs', 'judge-contract.json']) {
      const p = path.join(dir, f);
      if (fs.existsSync(p)) h.update(fs.readFileSync(p));
    }
  } catch { /* 读不到就只按题目算指纹 */ }
  return h.digest('hex').slice(0, 16);
}

function bankFile(root, fp) {
  return path.join(root, BANK_DIR, fp + '.json');
}

export function lookup(root, fp) {
  const f = bankFile(root, fp);
  if (!fs.existsSync(f)) return null;
  try {
    const rec = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (!rec || typeof rec.text !== 'string' || typeof rec.score !== 'number') return null;
    return rec;
  } catch {
    return null;
  }
}

// 命中之后该怎么用，决策只留这一处（纯函数，不许 async）：
//   done  = 分数已达标，别重做；seed = 分数不够，但旧解比空壳强，拿去当 gen0 种子；miss = 没命中。
// 库坏了必须吞掉异常返回 miss —— 经验库是加速器，不许让它把整跑弄崩。
export function planBankUse(banked, baseline) {
  try {
    // 空白文本等于空壳：拿它当种子只会让 gen0 白跑一代，所以按「没命中」处理。
    if (!banked || typeof banked.text !== 'string' || !banked.text.trim()) {
      return { mode: 'miss', seedText: null, note: '未命中' };
    }
    // 与旧语义 `Number(demand.baseline || 1)` 对齐：不是有限正数（0/负数/NaN/undefined）一律按 1 算。
    const b = Number(baseline);
    const base = Number.isFinite(b) && b > 0 ? b : 1;
    const score = Number(banked.score);
    if (score >= base) {
      return { mode: 'done', seedText: null, note: '命中 ' + score + ' ≥ 基线 ' + base + '，不必重做' };
    }
    return { mode: 'seed', seedText: String(banked.text), note: '命中 ' + score + ' < 基线 ' + base + '，拿旧解当种子' };
  } catch (e) {
    return { mode: 'miss', seedText: null, note: '经验库读取失败：' + String(e && e.message ? e.message : e) };
  }
}

export function deposit(root, opts = {}) {
  const { fp, score, text, gen, id } = opts;
  if (!fp || typeof text !== 'string') return { ok: false, why: '缺 fp 或 text' };
  if (typeof score !== 'number') return { ok: false, why: '缺 score' };
  const prev = lookup(root, fp);
  // 只有更高分才覆盖 —— 经验库不许被一次差劲的跑动弄坏。
  if (prev && prev.score >= score) return { ok: true, kept: true, prev: prev.score };
  const dir = path.join(root, BANK_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const rec = { fp, score, text, gen: gen == null ? null : gen, id: id == null ? null : id, at: new Date().toISOString() };
  fs.writeFileSync(bankFile(root, fp), JSON.stringify(rec, null, 2), 'utf8');
  return { ok: true, kept: false, score };
}

export function bankSummary(root) {
  const dir = path.join(root, BANK_DIR);
  if (!fs.existsSync(dir)) return { count: 0, rows: [] };
  const rows = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    try {
      const r = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      rows.push({ fp: r.fp, score: r.score, gen: r.gen, at: r.at, bytes: String(r.text || '').length });
    } catch { /* 坏档跳过 */ }
  }
  rows.sort((a, b) => (b.score || 0) - (a.score || 0));
  return { count: rows.length, rows };
}
