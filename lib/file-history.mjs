// 每个文件的改动史 —— 这是 MG 现在完全缺的一条轴：时间。
//
// 现在它的一切判断都是「一片一刻」：这批活对不对、这次闸门绿不绿。
// 1300 次 gate 记录、147 条信誉、80 批有结论的 fanout 都躺在账本里，
// 但从没按「文件」join 过 —— 所以它答不了这个问题：
//
//   改 lib/lock.mjs 这件事，历史上成功率是多少？改完平均多久又被动？
//
// 这里只做一件事：从 git 历史里算出每个文件的「改动次数 / 谁改的 /
// 最后一次什么时候 / 返工率」。返工率的定义是：相邻两次改动的间隔
// 小于 24 小时 —— 那往往意味着第一次没改对。它不需要任何账本，
// 只需要 git，所以现在就能落地。
//
// 为什么不做「改动后闸门有没有红」：gate.log 没有文件维度，
// 硬 join 会把别人的红算到这个文件头上。宁可先给一个确定的三列，
// 不给一个可能是错的四列。

import { execFileSync } from 'node:child_process';

export const HISTORY_CONTRACT = 'matwoyg-file-history/1';

const REWORK_WINDOW_MS = 24 * 3600 * 1000;
const MAX_COMMITS = 400;

/**
 * 一个文件的改动史。
 * @param {string} cwd 仓库根
 * @param {string} relPath 相对仓库根的路径
 */
export function fileHistory(cwd, relPath) {
  const out = execFileSync('git', [
    '-C', cwd, 'log', '--follow', '--name-only',
    '--format=@@%H|%at|%an|%s',
    '-n', String(MAX_COMMITS),
    '--', relPath,
  ], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

  const commits = [];
  let cur = null;
  for (const line of out.split(/\r?\n/)) {
    if (line.startsWith('@@')) {
      const [hash, at, author, subject] = line.slice(2).split('|');
      cur = { hash, at: Number(at) * 1000, author, subject };
      commits.push(cur);
    } else if (cur && line.trim() === relPath) {
      cur.touched = true;
    }
  }

  const real = commits.filter((c) => c.touched).sort((a, b) => a.at - b.at);
  if (real.length === 0) {
    return {
      contract: HISTORY_CONTRACT, path: relPath, changes: 0,
      authors: [], lastAt: null, reworkRate: null, recent: [],
      note: 'git 历史里找不到这个路径 —— 未提交过，或者路径写错了',
    };
  }

  const authors = [];
  const seen = new Set();
  for (let i = real.length - 1; i >= 0; i -= 1) {
    const a = real[i].author;
    if (!seen.has(a)) { seen.add(a); authors.push(a); }
  }

  // 返工率：相邻两次改动 < 24h 的比例（除第一次之外的每一次）
  let rework = 0;
  for (let i = 1; i < real.length; i += 1) {
    if (real[i].at - real[i - 1].at < REWORK_WINDOW_MS) rework += 1;
  }
  const reworkRate = real.length > 1 ? Math.round((rework / (real.length - 1)) * 1000) / 1000 : null;

  return {
    contract: HISTORY_CONTRACT,
    path: relPath,
    changes: real.length,
    authors,
    lastAt: real[real.length - 1].at,
    reworkRate,
    recent: real.slice(-8).reverse().map((c) => ({
      hash: c.hash.slice(0, 8),
      at: new Date(c.at).toISOString(),
      author: c.author,
      subject: String(c.subject || '').slice(0, 70),
    })),
    note: null,
  };
}

/** 给人看的一段。 */
export function formatHistory(h) {
  if (!h || h.changes === 0) return (h && h.path ? h.path : '?') + '：' + ((h && h.note) || '没有改动史');
  const L = [];
  L.push(h.path);
  L.push('  改动 ' + h.changes + ' 次 · 经手 ' + h.authors.length + ' 人（' + h.authors.slice(0, 3).join(' / ') + (h.authors.length > 3 ? ' …' : '') + '）');
  const d = new Date(h.lastAt);
  L.push('  最后一次 ' + d.toISOString().slice(0, 16).replace('T', ' '));
  if (h.reworkRate === null) {
    L.push('  返工率 —（只改过一次，看不出）');
  } else {
    const pct = Math.round(h.reworkRate * 100);
    L.push('  返工率 ' + pct + '%' + (pct >= 50 ? '（改完一天内又被改的占一半以上 —— 这地方不好改）' : pct >= 25 ? '（偏高）' : '（稳）'));
  }
  if (h.recent && h.recent.length) {
    L.push('  最近：');
    for (const c of h.recent.slice(0, 5)) L.push('    ' + c.hash + '  ' + c.at.slice(0, 10) + '  ' + c.author + '  ' + c.subject);
  }
  return L.join('\n');
}
