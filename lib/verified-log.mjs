// verified change 的账本：一改动一条，只记「过了外部真值」的那些。
// 为什么要单独一个文件：`memory/cost.jsonl` 记花掉多少，这个记换回多少。
// 两边分开，才能回答「同样的钱，哪一边换回来的真值多」—— 混在一张表里就永远算不清。
// 纪律：宁可少记，绝不乱记。没有 ext=true 的读数就不落账。
import fs from 'node:fs';
import path from 'node:path';
import { f as summarize } from './verified-change.mjs';

export const DEFAULT_VERIFIED = path.join(process.cwd(), 'memory', 'verified.jsonl');

/** 一条记录。task 是题（外部判官的身份），cases 是这一次过了多少条断言。 */
export function verifiedRecord({ task, who, cases, family, at } = {}) {
  const t = typeof task === 'string' ? task.trim() : '';
  if (!t) throw new Error('verified 记录必须有 task');
  const n = Number(cases);
  if (!Number.isFinite(n) || n <= 0) throw new Error('verified 记录必须有正数 cases');
  const when = at ? new Date(at) : new Date();
  const fam = typeof family === 'string' && family.trim() ? family.trim() : (t.split(/[-_/]/)[0] || 'unknown');
  return {
    task: t,
    who: typeof who === 'string' && who.trim() ? who.trim() : 'unknown',
    family: fam,
    // owta 进化出的汇总函数按 `ext` 分组（外部判官的身份），这里两栏都写：
    // `family` 给人看，`ext` 给 f() 用 —— 不写 ext 会被归进 unknown。
    ext: fam,
    cases: n,
    at: Number.isNaN(when.getTime()) ? new Date().toISOString() : when.toISOString(),
  };
}

export function appendVerified(rec, file = DEFAULT_VERIFIED) {
  // 只在目录真的不存在时建。原来无条件 mkdir 遇到盘根（D:/x.jsonl → dirname "D:/"）
  // 会抛 EPERM: operation not permitted, mkdir 'D:'，记账在最后一米丢掉。
  const dir = path.dirname(file);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(file, JSON.stringify(rec) + '\n', 'utf8');
  return rec;
}

/** 坏行跳过：账本是证据，不是数据库。 */
export function readVerified(file = DEFAULT_VERIFIED) {
  if (!fs.existsSync(file)) return [];
  const out = [];
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    try { out.push(JSON.parse(t)); } catch { /* 坏行不毁账本 */ }
  }
  return out;
}

export function summarizeVerified(file = DEFAULT_VERIFIED) {
  return summarize(readVerified(file));
}

/**
 * 择优结果 → 要不要落账。
 * 只认「真过外部真值」的那条：mech.ext 为 true，且不是参考实现自己
 * （参考实现满分是判官自检，不是这个系统的产出，记进去等于自己给自己发工资）。
 */
export function recordFromPick(pick, { task, file = DEFAULT_VERIFIED, at } = {}) {
  // pickRun 的真实形状：{ pick: '<who>', ordered: [{who,file,verified,unit,tri}], rejected: [...] }
  // 早先这里按 pick.winner 读，结果永远取不到 —— 记账静默不触发比记错更隐蔽。
  const cands = Array.isArray(pick && pick.ordered) ? pick.ordered : [];
  const name = typeof (pick && pick.pick) === 'string' ? pick.pick : ((pick && pick.winner && pick.winner.who) || '');
  const win = cands.find((c) => c && c.who === name) || cands[0] || (pick && pick.winner) || null;
  if (!win) return null;

  // 老形状带 mech（候选集原始读数），新形状（ordered）只有过了 mech 的才会在这里。
  if (win.mech && win.mech.ext !== true) return null;

  const who = String(win.who || '');
  if (!who) return null;
  // 参考实现满分是判官自检，不是这个系统的产出。
  if (/^(ground-)?ref$/i.test(who) || /^__ref/i.test(who)) return null;

  const cases = Number(win.verified != null ? win.verified : (win.meter && win.meter.verified));
  if (!(cases > 0)) return null;
  return appendVerified(verifiedRecord({ task, who, cases, at }), file);
}

export function formatVerified(sum) {
  const t = (sum && sum.total) || { changes: 0, cases: 0 };
  const fams = Object.entries((sum && sum.families) || {});
  const lines = ['[真值账] ' + t.changes + ' 次改动 · ' + t.cases + ' 条断言'];
  for (const [k, v] of fams) lines.push('  · ' + k + '　' + v.changes + ' 次 · ' + v.cases + ' 条');
  if (!fams.length) lines.push('  （还没有一次「过了外部真值」的改动）');
  return lines.join(String.fromCharCode(10));
}
