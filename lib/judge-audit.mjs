// lib/judge-audit.mjs —— 判官准确率：拿机器的三条判据当金标准，量判官投的是不是同一件事。
//
// 为什么必须这样量：判官之间「一致」不等于「对」——两个都看错的判官会一致地错。
// 机器这边也不是真理，但它至少是**可复算**的（坏树红 / 好树绿 / 反变异再红），
// 所以拿它当基准，分歧的样本才是真正值得人看的那几个。

import fs from 'node:fs';
import path from 'node:path';
import { judgeDraft } from './sensor-draft.mjs';
import { readLedgerRows, AGREE_REL } from './judge-agree.mjs';

export const AUDIT_REL = path.join('.atw', 'regress', 'audit.json');
export const AUDIT_CONTRACT = 'atwo-judge-audit/1';

// 把「机器判定 × 判官票」分成五类。名字就是结论，不需要再解释一遍。
export function classify(machineVerdict, votes) {
  const real = (votes || []).filter((v) => v.verdict === 'ACCEPT' || v.verdict === 'REVISE');
  const accepts = real.filter((v) => v.verdict === 'ACCEPT').length;
  const revises = real.length - accepts;
  if (!real.length) return { kind: 'unvoted', note: '没有有效票（判官没回或回的不是三档之一）' };
  const machineOk = machineVerdict === 'verified';
  if (machineOk && revises > accepts) return { kind: 'judge-catches-fragile', note: '机器说立起来了，判官说这把尺子有毛病 —— 最值钱的一类' };
  if (machineOk && accepts >= revises) return { kind: 'both-accept', note: '机器与判官都说行' };
  if (!machineOk && revises >= accepts) return { kind: 'both-reject', note: '机器与判官都说不行' };
  return { kind: 'judge-too-lenient', note: '机器说不行（坏树也绿 / 好树也红），判官却说行' };
}

export function auditSamples(repo, items, votes) {
  const bySha = new Map();
  for (const v of votes || []) {
    if (!bySha.has(v.sha)) bySha.set(v.sha, []);
    bySha.get(v.sha).push(v);
  }
  const rows = [];
  for (const it of items) {
    const mine = bySha.get(it.sha) || [];
    const c = classify(it.machineVerdict, mine);
    rows.push({
      sha: it.sha,
      sensor: it.sensor,
      machineVerdict: it.machineVerdict,
      machineWhy: it.machineWhy,
      votes: mine.map((v) => ({ lane: v.lane, verdict: v.verdict, hasCite: !!v.hasCite, why: v.why })),
      kind: c.kind,
      note: c.note,
    });
  }
  const tally = (k) => rows.filter((r) => r.kind === k).length;
  const voted = rows.filter((r) => r.kind !== 'unvoted').length;
  return {
    contract: AUDIT_CONTRACT,
    at: new Date().toISOString(),
    samples: rows.length,
    voted,
    bothAccept: tally('both-accept'),
    bothReject: tally('both-reject'),
    judgeCatchesFragile: tally('judge-catches-fragile'),
    judgeTooLenient: tally('judge-too-lenient'),
    unvoted: tally('unvoted'),
    rows,
  };
}

export function writeAudit(repo, audit) {
  const file = path.join(repo, AUDIT_REL);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(audit, null, 2) + String.fromCharCode(10), 'utf8');
  return file;
}

export function formatAudit(a) {
  if (!a || !a.rows) return '✗ 没有结果';
  const L = [];
  L.push('判官准确率（机器三判据当金标准）：' + a.samples + ' 个样本 · 有票 ' + a.voted
    + ' · 双方都说行 ' + a.bothAccept + ' · 双方都说不行 ' + a.bothReject
    + ' · 判官抓到脆弱尺子 ' + a.judgeCatchesFragile + ' · 判官太松 ' + a.judgeTooLenient
    + ' · 无票 ' + a.unvoted);
  for (const r of a.rows) {
    const mark = r.kind === 'both-accept' ? '=' : r.kind === 'both-reject' ? '=' : r.kind === 'judge-catches-fragile' ? '!' : r.kind === 'judge-too-lenient' ? '?' : '-';
    L.push(mark + ' ' + r.sha.slice(0, 8) + '  机器:' + r.machineVerdict + '  ' + r.votes.map((v) => v.lane + ':' + v.verdict).join(' ') + '   [' + r.kind + ']');
    const split = r.votes.some((v) => v.verdict === 'ACCEPT') && r.votes.some((v) => v.verdict === 'REVISE');
    if (r.kind === 'judge-catches-fragile' || r.kind === 'judge-too-lenient' || split) {
      for (const v of r.votes) if (v.why) L.push('    ' + v.lane + ' · ' + String(v.why).slice(0, 120));
    }
  }
  return L.join(String.fromCharCode(10));
}
