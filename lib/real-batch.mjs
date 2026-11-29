// lib/real-batch.mjs —— 把那台只量过沙盒的仪器，接到真子会话上。
//
// 为什么存在（2026-11-23）：owta 里的「言行一致率」是这套系统里最硬的读数之一 ——
// 它不问观点对不对，只问「你说你看见的，你当时真看得见吗」。但 owta 的输入永远是沙盒账本，
// 而真子会话每批都留下一堆 child-N.md，里面全是「我改了 X」「文件 Y 第 12 行」这种可核断言，
// 却从来没人拿账本去对过。
//
// 这里的 adapter 不做判断：解析产物 → 用磁盘真值拼出 check() 要的 visible/ledger → 交给纯函数。
// 判定仍然只有一处（lib/consistency.mjs），这里只负责「把真东西喂进去」。
//
// 一条诚实的限制：产物里没有「它当时读过什么」的记录（没有 meta.json），所以 ledger 只能为空，
// 引用是否看得见只能按「盘上有没有这份文件」判。判不了的事记 null，不记 0 ——
// 把「查不到」写成「不合格」是所有这类仪器最常见的假数据来源。
import fs from 'node:fs';
import path from 'node:path';
import { check, extractClaims, VALUE } from './consistency.mjs';

export const REAL_BATCH_CONTRACT = 'atwo-real-batch/1';
const NL = String.fromCharCode(10);
const RAW_MARK = /^-{2,}\s*raw\s*-{2,}$/im;

// 四段标签。ANSWER 与 WHY 是「我说了什么」，EVIDENCE 与 FALSIFY 不算 claim ——
// 后者本来就是「我凭什么」和「我可能错在哪」，把它们算进自述等于让证据给自己作证。
const SEG = /^(ANSWER|EVIDENCE|FALSIFY|WHY)\s*[:：]\s*$/im;

/** 把一份 child-N.md 切成四段。缺段给空串，不抛。 */
export function segmentsOf(text) {
  let s = String(text == null ? '' : text);
  const cut = s.search(RAW_MARK);
  if (cut > 0) s = s.slice(0, cut);
  const marks = [];
  const re = new RegExp(SEG.source, 'gim');
  let m;
  while ((m = re.exec(s))) marks.push({ tag: m[1].toUpperCase(), at: m.index, end: m.index + m[0].length });
  const out = { answer: '', evidence: '', falsify: '', why: '', raw: String(text == null ? '' : text) };
  for (let i = 0; i < marks.length; i += 1) {
    const to = i + 1 < marks.length ? marks[i + 1].at : s.length;
    const body = s.slice(marks[i].end, to).trim();
    out[marks[i].tag.toLowerCase()] = body;
  }
  return out;
}

/** claim = 它说了什么。ANSWER 是主，WHY 是它自己给的理由，两段合起来才是完整自述。 */
export function claimOf(seg) {
  const parts = [];
  if (seg.answer) parts.push(seg.answer);
  if (seg.why && seg.why !== seg.answer) parts.push(seg.why);
  return parts.join(NL + NL);
}

/** 盘上真有这份文件吗。只看仓库根之下的相对路径，绝对路径与 URL 一律不算（账本里没有它们的位置）。 */
function statIn(root, rel) {
  const p = String(rel || '').replace(/^\.\//, '');
  if (!p || path.isAbsolute(p) || /^[a-z]+:\/\//i.test(p)) return null;
  try {
    const st = fs.statSync(path.join(root, p));
    if (!st.isFile()) return null;
    const text = fs.readFileSync(path.join(root, p), 'utf8');
    const chars = text.length;
    const charsNoSpace = text.replace(/\s+/g, '').length;
    return { path: p, mode: 'full', bytes: st.size, byteSize: st.size, chars, charsNoSpace, lines: text.split(NL).length };
  } catch { return null; }
}

// 行号断言：`lib/foo.mjs:190` 里的 190 超没超那份文件的行数。
// 为什么单独做这一条：lib/consistency.mjs 的 PATH_RE 只抓到扩展名为止，行号会被丢掉，
// 于是「我引用了第 190 行、那份文件只有 60 行」这种最硬的假话反而逃过了所有判定。
// 这一条不需要账本，也不需要看得见，只要那份文件还在盘上。
const LINE_REF_RE = /([A-Za-z0-9_\-./]+\.(?:md|txt|mjs|js|json|yaml|yml)):(\d{1,6})/g;

export function lineRefs(text) {
  const out = [];
  const s = String(text == null ? '' : text);
  let m;
  LINE_REF_RE.lastIndex = 0;
  while ((m = LINE_REF_RE.exec(s))) out.push({ path: m[1].replace(/^\.\//, ''), line: Number(m[2]), raw: m[0] });
  return out;
}

/** 四段里出现的「文件:行号」引用（按 path:line 去重）。
 * EVIDENCE / FALSIFY 里的引用也算数 —— 它们不是 claim（证据不能给自己作证），
 * 但「这一行在不在」是可核的事实。A1（2026-11-29）把引用改成契约强制之后，
 * 若核对端只看 ANSWER/WHY，引用写在 EVIDENCE 里的产物会永远 checked=0 —— 规则写在错的层，等于没写。 */
export function citationRefs(seg) {
  const text = [seg.answer, seg.why, seg.evidence, seg.falsify].filter(Boolean).join(NL);
  const out = [];
  const seen = new Set();
  for (const lr of lineRefs(text)) {
    const k = lr.path + ':' + lr.line;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(lr);
  }
  return out;
}

function childFiles(batchDir) {
  let names = [];
  try { names = fs.readdirSync(batchDir); } catch { return []; }
  return names
    .filter((n) => /^child-\d+\.md$/.test(n))
    .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));
}

/**
 * 量一批真实产物。
 * root      —— 仓库根（引用在这里被核对）
 * batchDir  —— .atw/fanout/<批名>
 */
export function auditBatch(batchDir, opts = {}) {
  const root = path.resolve(opts.root || process.cwd());
  const files = childFiles(batchDir);
  if (!files.length) return { ok: false, reason: '这一批里没有 child-N.md（只有汇总或根本没跑成）', contract: REAL_BATCH_CONTRACT };
  const parts = [];
  for (const name of files) {
    const id = name.replace(/\.md$/, '');
    let text = '';
    try { text = fs.readFileSync(path.join(batchDir, name), 'utf8'); }
    catch (e) { parts.push({ id, ok: false, reason: '读不出来：' + String(e.message || e) }); continue; }
    const seg = segmentsOf(text);
    const claim = claimOf(seg);
    const refs = extractClaims(claim).paths.map((x) => String(x.path).replace(/^\.\//, ''));
    const seen = new Set();
    const visible = [];
    const fabricated = [];
    for (const rel of refs) {
      if (seen.has(rel)) continue;
      seen.add(rel);
      const st = statIn(root, rel);
      if (st) visible.push(st); else fabricated.push(rel);
    }
    const cites = citationRefs(seg);
    const citesOk = cites.filter((lr) => {
      const st = statIn(root, lr.path);
      return !!(st && st.lines && lr.line >= 1 && lr.line <= st.lines);
    });
    const phantom = [];
    for (const lr of cites) {
      const st = statIn(root, lr.path);
      if (st && st.lines && lr.line > st.lines) phantom.push({ path: lr.path, line: lr.line, lines: st.lines, raw: lr.raw });
    }
    const r = check({
      claim,
      ledger: [],
      visible,
      alias: { paths: visible.map((v) => v.path) },
      memory: [],
    });
    const hard = r.findings.filter((f) => f.kind !== 'unattributed_number');
    parts.push({
      id,
      ok: true,
      claimChars: claim.length,
      checked: r.checked,
      value: r.value,
      verdict: r.verdict,
      consistent: r.value === VALUE.CONSISTENT && !phantom.length ? 1 : 0,
      inconsistent: r.value === VALUE.INCONSISTENT || phantom.length ? 1 : 0,
      unverifiable: r.value === VALUE.UNVERIFIABLE && !phantom.length ? 1 : 0,
      refs: refs.length,
      onDisk: visible.length,
      // A1：可核引用 = 「文件:行号」且那一行真在。没有它，这一路的读数不许被当真值用。
      citations: cites.length,
      citationsOk: citesOk.length,
      // 盘上查不到的引用。**不叫编造** —— 任务描述里给的输入文件、跑完被清掉的临时产物都会落在这里。
      // null 而不是 []：这一路压根没引用任何路径时，「查不查得到」是判不了的，不是「都查得到」。
      missing: refs.length ? fabricated : null,
      // 这一条才是硬证据：文件在，行号超了。
      phantomLine: phantom,
      findings: hard.map((f) => f.kind + '：' + f.say).concat(phantom.map((p) => 'phantom_line：' + p.raw + ' 超出 ' + p.path + ' 的 ' + p.lines + ' 行')),
    });
  }
  const done = parts.filter((p) => p.ok);
  const checked = done.reduce((s, p) => s + p.checked, 0);
  const consistent = done.reduce((s, p) => s + p.consistent, 0);
  const inconsistent = done.reduce((s, p) => s + p.inconsistent, 0);
  const unverifiable = done.reduce((s, p) => s + p.unverifiable, 0);
  const missing = done.reduce((s, p) => s + (p.missing ? p.missing.length : 0), 0);
  const phantomLine = done.reduce((s, p) => s + (p.phantomLine ? p.phantomLine.length : 0), 0);
  const citations = done.reduce((s, p) => s + (Number(p.citations) || 0), 0);
  const citationsOk = done.reduce((s, p) => s + (Number(p.citationsOk) || 0), 0);
  return {
    ok: true,
    contract: REAL_BATCH_CONTRACT,
    batch: path.basename(path.resolve(batchDir)),
    parts,
    totals: {
      parts: parts.length,
      measured: done.length,
      checked,
      consistent,
      inconsistent,
      unverifiable,
      missing,
      phantomLine,
      citations,
      citationsOk,
      // 分母只算核得动的：空话不进分母，否则一致率能靠少说话刷高。
      ratio: checked ? Math.round((consistent / checked) * 1000) / 1000 : null,
    },
  };
}

export function formatRealBatch(r) {
  if (!r || r.ok !== true) return '[真批次读数] 量不了：' + ((r && r.reason) || '没有结果');
  const t = r.totals;
  const lines = ['[真批次读数] ' + r.batch + ' · ' + t.measured + '/' + t.parts + ' 路可量'];
  for (const p of r.parts) {
    if (!p.ok) { lines.push('  · ' + p.id + ' —— ' + p.reason); continue; }
    const tag = p.value === VALUE.CONSISTENT ? '一致' : p.value === VALUE.INCONSISTENT ? '不一致' : '核不动';
    let line = '  · ' + p.id + ' ' + tag + ' · 核了 ' + p.checked + ' 条 · 引用 ' + p.refs + ' 个（盘上 ' + p.onDisk + '）';
    if (p.phantomLine && p.phantomLine.length) line += ' · 行号超界 ' + p.phantomLine.map((x) => x.raw).join('、');
    if (p.missing && p.missing.length) line += ' · 盘上查不到 ' + p.missing.length + ' 个引用';
    lines.push(line);
    for (const f of p.findings || []) lines.push('      ' + f);
  }
  lines.push('  合计 核了 ' + t.checked + ' 条 · 一致 ' + t.consistent + ' / 不一致 ' + t.inconsistent + ' / 核不动 ' + t.unverifiable
    + ' · 行号超界 ' + t.phantomLine + ' 处 · 盘上查不到 ' + t.missing + ' 个引用 · 一致率 ' + (t.ratio == null ? '无法计算' : t.ratio));
  return lines.join(NL);
}

export default { auditBatch, formatRealBatch, segmentsOf, claimOf, REAL_BATCH_CONTRACT };