// 简报的 IO 层：把散在六处的现状收成一份。只读，不写任何东西。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as B from './brief.mjs';
import * as COST from './taskcost.mjs';
import * as OQ from './openq-cli.mjs';
import * as Q from './openq.mjs';
import * as GR from './grants-cli.mjs';
import * as TC from './truth-cli.mjs';

export const BRIEF_CONTRACT = B.BRIEF_CONTRACT;
export const buildBrief = B.buildBrief;
import * as DECIDE from './decision.mjs';
export const formatBrief = B.formatBrief;

function costOf(cwd) {
  try {
    const p = path.join(cwd, 'memory', 'cost.jsonl');
    if (!fs.existsSync(p)) return {};
    const rows = fs.readFileSync(p, 'utf8').split(String.fromCharCode(10)).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
    const mine = rows.filter((r) => String(r.startedAt || '').slice(0, 10) === today);
    const usd = mine.reduce((s, r) => s + (Number(r.usd) || 0), 0);
    const measured = mine.filter((r) => r.source === 'measured').length;
    return { calls: mine.length, usd, measuredShare: mine.length ? measured / mine.length : 0 };
  } catch { return {}; }
}

function fanoutOf(cwd) {
  try {
    const d = path.join(cwd, '.atw', 'fanout');
    if (!fs.existsSync(d)) return {};
    const dirs = fs.readdirSync(d).filter((n) => /^\d{8}-\d{6}$/.test(n)).sort();
    const latest = dirs[dirs.length - 1] || null;
    let ago = null;
    if (latest) {
      const h = Number(latest.slice(9, 11)), mi = Number(latest.slice(11, 13)), day = latest.slice(0, 8);
      ago = day + ' ' + String(h).padStart(2, '0') + ':' + String(mi).padStart(2, '0');
    }
    return { batches: dirs.length, latest, latestAgo: ago };
  } catch { return {}; }
}

function truthOf(cwd) {
  try {
    const rows = TC.truths(cwd);
    const v = TC.verifyChain(cwd);
    return { truths: rows.length, chainCount: v.count || 0, byWho: TC.byWho(cwd), chainOk: !!v.ok };
  } catch { return {}; }
}

function openqOf(cwd) {
  try {
    // 故意不调 OQ.load()：它会在过期结算时 appendEvents 写盘，而简报必须只读。
    const qs = Q.replay(OQ.readEvents(cwd));
    const opens = Q.openOnes(qs);
    const now = new Date().toISOString();
    const ages = opens.map((q) => Q.daysBetween(String(q.at || q.askedAt || q.createdAt || now), now)).filter((n) => Number.isFinite(n));
    return { open: opens.length, oldestDays: ages.length ? Math.max(...ages) : 0 };
  } catch { return {}; }
}
function gitOf(cwd) {
  try {
    const out = execFileSync('git', ['status', '--porcelain'], { cwd, encoding: 'utf8' });
    return { dirty: out.split(String.fromCharCode(10)).filter(Boolean).length };
  } catch { return {}; }
}

export function run(cwd) {
  const grant = (() => { try { return { signed: !!GR.readGrants(cwd).signed }; } catch { return {}; } })();
  // 最近决策：决策只活在对话里就等于没决策 —— 简报是每天第一眼看的东西，它该在那儿。
  const decisions = (() => { try { const l = DECIDE.list(cwd, { limit: 3 }); return { recent: l.rows, total: l.total, bad: l.bad }; } catch { return {}; } })();
  const b = B.buildBrief({ cost: costOf(cwd), fanout: fanoutOf(cwd), truth: truthOf(cwd), openq: openqOf(cwd), grant, git: gitOf(cwd), decisions });
  return b;
}