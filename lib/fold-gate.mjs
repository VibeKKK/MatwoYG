// lib/fold-gate.mjs —— 把折叠核验接进子会话（G2）：交付前本地核对，核不过退回自改。
//
// 三层分工（这是 one-judgment tree 的良基序，别混）：
//   子会话：干活 + 给出可核对位置（不判自己对不对）
//   本模块：纯机械核（文件在不在、行号超没超、引文是否在那一行）—— 0 次模型调用
//   父审：只判语义（这条结论成不成立）
// 机械层能判的绝不交给父审，因为父审一次调用比核一百行贵几个数量级。

import { foldOne, foldGate, extractFolds } from './fold.mjs';

/** 把一批子会话的折叠结果压成一组数字 —— 这是「机械核过率」的唯一来源，
 * 也是 G3 门控（≥90% 才允许加深）唯一该看的信号。空折叠单独计数：
 * 它是「没交东西」，不是「交了但错了」，混进失败率会让门控误判整批。 */
export function foldStats(children) {
  const list = Array.isArray(children) ? children.filter(Boolean) : [];
  let rows = 0;
  let ok = 0;
  let failed = 0;
  let noFold = 0;
  for (const c of list) {
    const f = c.fold;
    if (!f) { noFold += 1; continue; }
    if (f.verdict === 'NOFOLD' || !f.items || !f.items.length) { noFold += 1; continue; }
    const total = Number(f.total) || (f.items ? f.items.length : 0);
    rows += total;
    ok += Number(f.passed) || 0;
    failed += Number.isFinite(Number(f.failed)) ? Number(f.failed) : (total - (Number(f.passed) || 0));
  }
  const judged = list.length;
  return {
    contract: 'atwo-foldstats/1',
    children: judged,
    noFold,
    rows,
    passed: ok,
    failed,
    // 空折叠也算「没核过」：0 条可核行不能当成 100% 通过。
    rate: rows ? Math.round((ok / rows) * 1000) / 1000 : 0,
    failRate: rows ? Math.round((failed / rows) * 1000) / 1000 : 1,
    pass: judged > 0 && noFold === 0 && failed === 0,
  };
}

export const FOLD_RULES = [
  '',
  '## 可核对位置（硬要求，缺了会被判重做）',
  '每条结论后面必须带位置，两种写法：',
  '- 文件:行 —— 例如 `lib/fanout-run.mjs:215`（推荐，永远有效）',
  '- 第 N 行 `原文片段` —— 只在本次任务只涉及一份文件时可用',
  '不许写「文件中段」「约第 40 行」「相关代码里」这类模糊位置：核不了就等于没给。',
  '位置指错（行号超界、原文对不上）比不写更糟 —— 机械闸门会当场退回。',
].join('\n');

/** 追加到子会话提示词末尾。singleFile 只影响「第 N 行」写法是否被允许。 */
export function foldInstruction(opts = {}) {
  const single = opts.singleFile ? String(opts.singleFile) : null;
  return single
    ? FOLD_RULES + '\n本次只涉及一份文件（' + single + '），所以「第 N 行 `片段`」也收。'
    : FOLD_RULES + '\n本次涉及多份文件，**只能**写 文件:行。';
}

function shortText(s, n = 120) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
}

/** 给子会话的退回改稿说明：逐条点出哪行核不过、为什么、原行是什么。 */
export function repairBlock(fold) {
  const L = [];
  L.push('');
  L.push('## 机械核验没通过，请改（只改位置，别重写结论）');
  if (fold.verdict === 'NOFOLD') {
    L.push('你这份回答里没有任何可核对位置。请给每条结论补上 文件:行。');
  }
  for (const it of fold.items || []) {
    if (it.ok) continue;
    const where = it.file + ':' + it.line;
    if (it.why === 'line-out-of-range') L.push('- `' + where + '` 越界：这个文件只有 ' + it.total + ' 行。');
    else if (it.why === 'file-missing') L.push('- `' + where + '` 这个文件不存在（路径要按仓库内相对路径写）。');
    else if (it.why === 'excerpt-elsewhere') L.push('- `' + where + '` 你引的片段' + (it.excerpt ? '`' + shortText(it.excerpt, 60) + '` ' : '') + '其实在第 ' + it.at + ' 行。');
    else if (it.why === 'excerpt-missing') L.push('- `' + where + '` 这个文件里找不到你引的片段' + (it.excerpt ? '（`' + shortText(it.excerpt, 60) + '`）' : '') + '。');
    else L.push('- `' + where + '` ' + it.why);
  }
  L.push('只输出改过的位置与对应结论，其它内容原样保留。');
  return L.join('\n');
}

/** 一次机械核验。text 用子会话原始输出（含 EVIDENCE 段）。 */
export function verifyAnswer(cwd, text, opts = {}) {
  return foldOne(cwd, opts.child || 'child', text, { file: opts.file || undefined, snapMap: opts.snapMap || null });
}

/**
 * 带退回的核验循环。ask 只会在核不过且还有额度时被调用。
 * 返回 {fold, attempts, log}，fold 是最好的一版（核过行数最多，同分取最后）。
 */
export async function verifyWithRepair(cwd, ctx) {
  const { ask, prompt, askOpts = {}, opts = {}, text } = ctx;
  const file = opts.file || undefined;
  let best = { fold: verifyAnswer(cwd, text, { ...opts, file }), text };
  let attempts = 1;
  const log = [];
  log.push({ attempt: attempts, passRate: best.fold.passRate, verdict: best.fold.verdict });
  // 旧写法 `Number(opts.foldRetry) === true` 恒假（Number(true)=1，1 !== true），
  // 于是 --fold-retry 形同不存在、退回改一次都没发生过。测试当场抓住。
  const maxAttempts = Math.max(1, Math.min(3, opts.foldRetry === true ? 3 : 1));
  while (attempts < maxAttempts && best.fold.verdict !== 'PASS') {
    const again = prompt + '\n\n' + repairBlock(best.fold);
    let r = null;
    try { r = await ask(again, askOpts); } catch (e) { log.push({ attempt: attempts + 1, err: String((e && e.message) || e) }); break; }
    attempts++;
    const t2 = String((r && (r.addedText || r.text)) || '');
    // 退回改稿也是一次真调用，账必须由调用方记 —— 不然核不率上去了、成本账少一截
    if (typeof ctx.onRetry === 'function') { try { ctx.onRetry(r, again.length); } catch { /* 记账失败不该中断 */ } }
    if (!r || r.ok === false || !t2.trim()) { log.push({ attempt: attempts, err: '通道没回可用内容' }); continue; }
    const f2 = verifyAnswer(cwd, t2, { ...opts, file });
    log.push({ attempt: attempts, passRate: f2.passRate, verdict: f2.verdict });
    if (f2.passed > best.fold.passed || (f2.passed === best.fold.passed && f2.failed < best.fold.failed)) best = { fold: f2, text: t2, askResult: r };
  }
  return { fold: best.fold, text: best.text, attempts, log, askResult: best.askResult || null };
}

/** 整个批次的机械门：给父审之前先看一眼，全挂就不用花父审的钱。 */
export function preGate(children, opts = {}) {
  const g = foldGate(children.map((c) => c.fold).filter(Boolean));
  const maxFailRate = Number(opts.maxFailRate) >= 0 ? Number(opts.maxFailRate) : 0.8;
  const failRate = g.total ? g.failed / g.total : 1;
  return { ...g, failRate: +failRate.toFixed(4), earlyStop: failRate >= maxFailRate, why: g.why + (failRate >= maxFailRate ? ' · 机械失败率 ' + (failRate * 100).toFixed(0) + '% ≥ ' + (maxFailRate * 100) + '%，早停不进语义审' : '') };
}
