// 决策记录：把「为什么这么定」从对话搬进磁盘。
//
// 为什么值得单独做：决策目前只活在我的上下文里 —— 用户问「你为什么这么做」得翻对话，
// 下一个会话接手更是什么都看不到。docs/decisions/ 里那些 markdown 是人读的，机器读不了
// （`atwo brief` 汇总不到，adapter 也 ingest 不到）。
//
// 三条纪律：
// 1) **被否决的选项必须记**。只记「选了什么」的决策账本是有偏的 —— 它把「考虑过但没选」
//    整段抹掉，后人看到的是一条没有岔路的直线。
// 2) **每条决策必须带一条凭据**。凭据可以是命令、文件行、测试数字、外部证据；
//    写不出凭据的，老实标成 preference（偏好也是决策，但要让人知道它是偏好）。
// 3) **只追加**。改主意不是改旧记录，是追加一条新的并用 supersedes 指向旧的那条。
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const DECISION_CONTRACT = 'atwo-decision/1';
export const REL = '.atw/decisions.jsonl';
export const BASES = ['command', 'file', 'test', 'external', 'preference'];

const nowIso = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
const idOf = (o) => 'd-' + createHash('sha256').update(String(o.title) + '|' + String(o.picked) + '|' + String(o.at)).digest('hex').slice(0, 10);

/** 一次选择。options 里每个选项要么被 pick，要么进 rejected（带理由）。 */
export function record(cwd, opts = {}) {
  const title = String(opts.title || '').trim();
  const picked = String(opts.picked || '').trim();
  if (title.length < 6) return { ok: false, exit: 2, reason: '标题太短（至少 6 字）—— 决策要先能被一句话说清' };
  if (!picked) return { ok: false, exit: 2, reason: '没有 --pick（选了哪一个？）' };
  const basisKind = String((opts.basis && opts.basis.kind) || '').trim();
  const basisRef = String((opts.basis && opts.basis.ref) || '').trim();
  if (BASES.indexOf(basisKind) < 0) return { ok: false, exit: 2, reason: '凭据类型必须是 ' + BASES.join(' / ') + '（写不出凭据就选 preference，别留空）' };
  if (basisRef.length < 3) return { ok: false, exit: 2, reason: '凭据得有内容（一条命令、一个文件行、一个数字都行）' };
  const rejected = (opts.rejected || []).map((r) => ({ option: String(r.option || '').trim(), why: String(r.why || '').trim() })).filter((r) => r.option);
  const bad = rejected.find((r) => !r.why);
  if (bad) return { ok: false, exit: 2, reason: '被否决的选项「' + bad.option + '」没写为什么 —— 只记否决不记理由，等于假装没考虑过它' };
  const at = nowIso();
  const row = {
    contract: DECISION_CONTRACT,
    id: idOf({ title, picked, at }),
    at,
    title,
    picked,
    why: String(opts.why || '').trim(),
    basis: { kind: basisKind, ref: basisRef },
    rejected,
    supersedes: opts.supersedes ? String(opts.supersedes) : null,
    by: String(opts.by || 'ai'),
  };
  const file = path.join(cwd, REL);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(row) + String.fromCharCode(10), 'utf8');
  } catch (e) {
    return { ok: false, exit: 6, reason: '写不进决策账本：' + String((e && e.message) || e).slice(0, 120) };
  }
  return { ok: true, exit: 0, id: row.id, at, row, file: REL };
}

/** 读最近 N 条；坏行只记数，不抛错（账本是累积写的，一行坏了不该让整本读不出来）。 */
export function list(cwd, opts = {}) {
  const limit = Math.max(1, Number(opts.limit) || 10);
  const file = path.join(cwd, REL);
  let raw = '';
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return { ok: true, exit: 0, rows: [], total: 0, bad: 0, file: REL, empty: true }; }
  const rows = [];
  let bad = 0;
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    try { const r = JSON.parse(t); if (r && r.contract === DECISION_CONTRACT) rows.push(r); else bad += 1; } catch { bad += 1; }
  }
  return { ok: true, exit: 0, rows: rows.slice(-limit), total: rows.length, bad, file: REL, empty: rows.length === 0 };
}

export function formatRecord(r) {
  const L = [];
  L.push('决策已记    ' + r.id + '  （' + r.file + '）');
  L.push('  定了      ' + r.row.title);
  L.push('  选        ' + r.row.picked);
  if (r.row.why) L.push('  因为      ' + r.row.why);
  L.push('  凭据      ' + r.row.basis.kind + ' · ' + r.row.basis.ref);
  if (r.row.rejected.length) {
    L.push('  否决了    ' + r.row.rejected.length + ' 条');
    for (const x of r.row.rejected) L.push('    · ' + x.option + ' —— ' + x.why);
  } else L.push('  否决了    （没记否决项 —— 如果你真的只考虑过一个选项，这条决策可能不是决策）');
  return L.join(String.fromCharCode(10));
}

// 账本里存 UTC（跨机器一致），给人看的时候必须转本地 —— 否则用户会以为自己半夜三点做的决定。
const localStamp = (iso) => { const d = new Date(iso); if (Number.isNaN(d.getTime())) return String(iso || ''); const t = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString(); return t.slice(0, 16).replace('T', ' '); };

export function formatList(l) {
  if (l.empty) return '决策账本是空的（' + l.file + ' 还不存在）—— 用 atwo decide "标题" --pick X --basis command:"…" 记第一条';
  const L = [];
  L.push('最近 ' + l.rows.length + ' 条决策（共 ' + l.total + ' 条' + (l.bad ? '，另有 ' + l.bad + ' 行读不出来' : '') + '）');
  for (const r of l.rows) {
    L.push('  ' + localStamp(r.at) + '  ' + r.title);
    L.push('      选了 ' + r.picked + '（凭据 ' + r.basis.kind + '）' + (r.rejected.length ? ' · 否决 ' + r.rejected.length + ' 条' : ''));
  }
  return L.join(String.fromCharCode(10));
}