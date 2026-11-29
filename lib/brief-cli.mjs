// 简报的 IO 层：把散在六处的现状收成一份。只读，不写任何东西。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as B from './brief.mjs';
import * as COST from './taskcost.mjs';
import * as OQ from './openq-cli.mjs';
import * as Q from './openq.mjs';
import * as GR from './grants-cli.mjs';
import * as EXT from './external-truth.mjs';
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
    // 「真测」现在要求两件事：用量是真读数 + 有交付。只算前者的话，
    // 一批 0 产出的调用也能把「token 真测 100%」撑起来。
    const measured = mine.filter((r) => COST.isUsableMeasure(r)).length;
    const produced = mine.filter((r) => r.produced === true).length;
    return {
      calls: mine.length, usd,
      measuredShare: mine.length ? measured / mine.length : 0,
      producedShare: mine.length ? produced / mine.length : 0,
    };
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
function signinOf(cwd) {
  try {
    // 只读最后一轮快照。签到的失败没有时效性判断就没意义：
    // 2026-11-23 凭据过期，直到 11-28 才发现 —— 因为失败只写在 jsonl 里，没人读。
    const p = path.join(cwd, 'memory', 'signin.jsonl');
    if (!fs.existsSync(p)) return { runs: 0 };
    const rows = fs.readFileSync(p, 'utf8').split(String.fromCharCode(10)).filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    const last = rows[rows.length - 1];
    if (!last) return { runs: 0 };
    const res = Array.isArray(last.results) ? last.results : [];
    const bad = res.filter((r) => r.state === 'FAIL' || r.state === 'BLOCKED');
    return {
      runs: rows.length,
      at: String(last.at || ''),
      total: res.length,
      bad: bad.length,
      badWho: bad.map((r) => r.provider + (r.state === 'BLOCKED' ? '(未接通)' : '(失败)')),
    };
  } catch { return {}; }
}

function externalOf(cwd) {
  try {
    // 导线要每天被看见才有用 —— 只在 external show 里能查，等于没有稀缺。
    const s = EXT.formatShow(cwd);
    return { perDay: s.perDay, used: s.quota.used, left: s.quota.left, day: s.quota.day, full: s.full, anyUse: s.anyUse, days: s.days };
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
  const b = B.buildBrief({ cost: costOf(cwd), fanout: fanoutOf(cwd), truth: truthOf(cwd), openq: openqOf(cwd), grant, git: gitOf(cwd), decisions, signin: signinOf(cwd), external: externalOf(cwd) });
  return b;
}