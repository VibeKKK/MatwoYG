/**
 * lib/public-api.mjs —— 给别人 import 的稳定入口（2026-12-03）
 *
 * 为什么要有它：在这之前，想用 atwo 的判定能力，只能敲 CLI 或者去读 `lib/*.mjs` 猜哪个函数是入口。
 * 框架用户（CrewAI / LangGraph / 自己的脚本）要的不是命令行，是 `import { auditText } from 'atwo'`。
 *
 * 三条纪律（跟整个项目一致）：
 *   1. 这里的每个函数都**不调 LLM**、不发网络请求、不读环境变量里的密钥 —— 纯本地、可复算、可单测。
 *   2. 判不了就明说判不了：返回 `grade:'unsure'` 或 `verdict:0`，绝不用「通过」代替「不知道」。
 *   3. API_VERSION 只在**破坏性改动**时变；加字段不算破坏。
 *
 * 用法：
 *   import { auditText, inspectVerdict, verdictOfConfidence } from 'orchestra/api';
 *   const a = auditText({ text: 'README.md:12 那段的说法不对', cwd: process.cwd() });
 *   if (a.grade === 'fail') throw new Error(a.why);
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkCite } from './cite-check.mjs';
import { verdictVotes, tierOf } from './artifact-index.mjs';
import { computeConfidence, verdictOf, CUT } from '../vm/judge.mjs';

/** 接口契约版本。加字段不变，删字段/改语义才变。 */
export const API_VERSION = 'atwo-api/1';
/** 审计结论的三值。没有 'ok' —— 'ok' 会被读成「通过了」，而这里只回答「引用落不落地」。 */
export const GRADE = Object.freeze({ pass: 'pass', unsure: 'unsure', fail: 'fail' });
export { CUT, tierOf, verdictVotes, verdictOf, computeConfidence };

// 「文件:行」的全量抽取。firstCite 只取第一个（父审理由只需要一处），审计要全部。
const CITE_ALL = /([\w./-]+\.(?:mjs|js|cjs|ts|tsx|json|md|py|ya?ml|txt))(?!\.)(?::(\d+))?/g;

/**
 * 抽出文本里所有「文件:行」形状的引用。
 * @param {string} text
 * @returns {{file:string, line:number}[]} line=0 表示只给了文件、没给行
 */
export function readCitations(text) {
  const norm = String(text || '').split(String.fromCharCode(92)).join('/');
  const out = [];
  const seen = new Set();
  for (const m of norm.matchAll(CITE_ALL)) {
    // 引用一律按「仓库相对路径」解释：正则不吃冒号，C:\\repo\\lib\\a.mjs:7 只会剩 /repo/lib/a.mjs，
    // 所以开头的 / 也要剥掉，否则一条 Windows 风格引用会被误判成「文件不存在」。
    const file = m[1].replace(/^\/+/, '').replace(/^\.\//, '');
    const line = m[2] ? Number(m[2]) : 0;
    const key = file + ':' + line;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ file, line });
  }
  return out;
}

/**
 * 判一段现成的 AI 输出：它引用的那些行，到底存不存在。
 *
 * 这是整个仓库里**唯一一个不需要任何 AI 通道**的能力 —— 没有 key、没有客户端、没有 ollama 也能跑。
 * 它只回答机械问题（文件在不在、行号超没超），不回答语义问题（这段话对不对）。
 *
 * @param {{text:string, cwd?:string, files?:{path:string}[]}} input
 * @returns {{contract:string, cwd:string, grade:string, ok:boolean, why:string,
 *            counts:{total:number, landed:number, missing:number, outOfRange:number, noLine:number},
 *            cites:Array<{file:string, line:number, ok:boolean, why:string|null, lines:number|null}>}}
 */
export function auditText(input = {}) {
  const text = String(input.text || '');
  const cwd = path.resolve(input.cwd || process.cwd());
  const files = Array.isArray(input.files) ? input.files : [];
  const cache = new Map();
  const cites = readCitations(text).map((c) => {
    const probe = c.line ? c.file + ':' + c.line : c.file;
    let r;
    try { r = checkCite(cwd, probe, cache, { files }); } catch (e) { r = { ok: false, why: 'check-error' }; }
    return { file: c.file, line: c.line, ok: !!r.ok, why: r.ok ? null : (r.why || 'unknown'), lines: r.lines === undefined ? null : r.lines };
  });
  const counts = {
    total: cites.length,
    landed: cites.filter((c) => c.ok).length,
    missing: cites.filter((c) => c.why === 'file-missing' || c.why === 'check-error').length,
    outOfRange: cites.filter((c) => c.why === 'line-out-of-range').length,
    noLine: cites.filter((c) => !c.line).length,
  };
  let grade;
  let why;
  if (!counts.total) {
    grade = GRADE.unsure;
    why = '文本里没有任何「文件:行」引用 —— 没引用不等于错，只等于无从核实';
  } else if (counts.missing || counts.outOfRange) {
    grade = GRADE.fail;
    why = counts.missing + ' 处文件不存在、' + counts.outOfRange + ' 处行号超出文件长度';
  } else if (counts.noLine) {
    grade = GRADE.unsure;
    why = counts.noLine + ' 处只给了文件名没给行号 —— 能核到文件这一级，核不到行';
  } else {
    grade = GRADE.pass;
    why = counts.landed + ' 处引用全部落地（文件在、行号在范围内）';
  }
  return { contract: API_VERSION, cwd, grade, ok: grade === GRADE.pass, why, counts, cites };
}

/**
 * 读一份已经落盘的判定产物（`.atw/fanout/<id>/VERDICT.json`）。
 * 注意它只陈述产物里写了什么，**不重新判**：票是父审投的，这里不替它改。
 *
 * @param {string} dir 产物目录（含 VERDICT.json）
 * @returns {{contract:string, dir:string, task:string|null, state:string|null, at:string|null,
 *            counts:object, votes:number|null, tier:string, reviewLane:string|null,
 *            units:number, unjudged:string[]}}
 */
export function inspectVerdict(dir) {
  const abs = path.resolve(dir);
  const file = path.join(abs, 'VERDICT.json');
  const v = JSON.parse(fs.readFileSync(file, 'utf8'));
  const counts = v.counts && typeof v.counts === 'object' ? v.counts : {};
  // verdictVotes 吃的是 EngineResult 的 verdictCounts；VERDICT.json 里叫 counts。
  const votes = verdictVotes({ verdictCounts: counts });
  const tier = tierOf({ judged: !!v.state && v.state !== 'unreviewed', verdictCounts: counts, reproducible: v.reproducible });
  const units = Array.isArray(v.units) ? v.units : [];
  const unjudged = units.filter((u) => u && (u.verdict === 'unreviewed' || u.noVote === true)).map((u) => String(u.id));
  return {
    contract: String(v.contract || 'atwo-verdict/1'),
    dir: abs,
    task: v.task === undefined ? null : String(v.task).slice(0, 300),
    state: v.state === undefined ? null : v.state,
    at: v.at === undefined ? null : v.at,
    counts,
    votes,
    tier,
    reviewLane: v.reviewLane === undefined ? null : v.reviewLane,
    units: units.length,
    unjudged,
  };
}

/**
 * 置信度 → 三值裁决。给「自己算了一组 z 值、想知道该不该下结论」的调用方用。
 * n<2 个来源时 agreement 归零（一个来源不能自证），这条是它和普通平均的差别所在。
 *
 * @param {(number|{z?:number, value?:number, source?:string})[]} zValues
 * @param {{expected?:number, sources?:string[]}} [opts]
 * 注意 verdictName 是**置信度档位**，不是对错：high(+1) / mid(0) / low(-1)。
 * 叫 pass/fail 会让人以为它在判断事实，而这个函数只判断「这组读数够不够下结论」。
 *
 * @returns {{confidence:number, verdict:number, verdictName:'high'|'mid'|'low',
 *            strength:number, agreement:number, nValid:number, nSources:number, rawCount:number}}
 */
export function verdictOfConfidence(zValues, opts = {}) {
  const c = computeConfidence(zValues, opts);
  const v = verdictOf(c.confidence);
  return {
    confidence: c.confidence,
    verdict: v,
    verdictName: v === 1 ? 'high' : v === 0 ? 'mid' : 'low',
    strength: c.strength,
    agreement: c.agreement,
    nValid: c.nValid,
    nSources: c.nSources,
    rawCount: c.rawCount,
  };
}
/**
 * 把 auditText 的结果排成人能读的几行（CLI 与文档共用同一份排版，避免两处措辞漂移）。
 * @param {ReturnType<typeof auditText>} a
 * @returns {string}
 */
export function formatAudit(a) {
  const L = [];
  const head = a.grade === GRADE.pass ? '✓ 过' : a.grade === GRADE.fail ? '✗ 不过' : '? 判不了';
  L.push(head + ' · ' + a.why);
  if (a.cites.length) {
    L.push('');
    for (const c of a.cites) {
      const mark = c.ok
        ? '  ✓'
        : c.why === 'file-missing'
          ? '  ✗ 文件不存在'
          : c.why === 'line-out-of-range'
            ? '  ✗ 行号超出文件长度'
            : c.line
              ? '  ✗ ' + c.why
              : '  · 没给行号';
      L.push(mark + '  ' + c.file + (c.line ? ':' + c.line : ''));
    }
  }
  L.push('');
  L.push('说明：这里只核「文件在不在、行号超没超」这类机械事实，不判内容对不对。');
  return L.join(String.fromCharCode(10));
}
