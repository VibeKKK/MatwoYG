// lib/judge-agree.mjs —— 同一份证据交给两个判官，量它们一致还是打架。
//
// 为什么需要：MG 一直被指「判定质量 = 判官质量」，但这句话从来没有数字。
// 这里做的不是判定，是判官之间的对照实验：同一份 diff + 同一份测试，两条通道各判一次，
// 记下结论与「引文有没有落到文件:行」。一致的样本才谈得上可信；打架的样本要留原话。

import fs from 'node:fs';
import path from 'node:path';

export const AGREE_REL = path.join('.atw', 'judge-agree.jsonl');
export const AGREE_CONTRACT = 'atwo-judge-agree/1';
export const VERDICTS = ['ACCEPT', 'REVISE', 'UNJUDGEABLE'];

export function judgePrompt(diffText, codeText, sha, extra = {}) {
  const diff = String(diffText || '').split('\n').slice(0, 160).join('\n');
  // 判官必须看「那个 commit 的树」，不是它自己机器上的最新代码。
  // 实测踩过：判官拿 HEAD 判老 commit，会说出「修复后 appendLog 根本不接收 now」这种跨版本误判。
  const files = Array.isArray(extra.files) ? extra.files : [];
  const filesBlock = [];
  for (const f of files) {
    filesBlock.push('### ' + f.path + '（取自 commit ' + String(sha).slice(0, 8) + ' 的树）');
    filesBlock.push('```js');
    filesBlock.push(String(f.text || '').split('\n').slice(0, 140).join('\n'));
    filesBlock.push('```');
  }
  return [
    '你是一个判官。给你一个 bug 修复的 diff，和一份声称能盯住这个 bug 的测试。',
    '请判：这份测试是否「在修复前失败、修复后通过」——也就是它到底有没有量到这个 bug。',
    '',
    'commit: ' + String(sha).slice(0, 12),
    '## diff',
    '```diff',
    diff,
    '```',
    filesBlock.length ? '## 修复后的相关文件（判据的真相来源；不要用别处的代码推断）' : '## 修复后的相关文件（这次没给，只能按 diff 判）',
    ...filesBlock,
    ...machineBlock(extra.facts),
    '## 测试',
    '```js',
    String(codeText || '').slice(0, 6000),
    '```',
    '',
    '只回四行，不要散文：',
    'VERDICT: ACCEPT 或 REVISE 或 UNJUDGEABLE',
    'CITE: 文件:行（你依据的那一处；必须是上面出现过的真实位置）',
    'WHY: 一句话',
    'BROKE: 这份测试可能漏掉的那一类情况（一句话；没有就写 none）',
  ].join('\n');
}

// 外部实跑发现：判官会凭印象否认机器已经跑出来的事实
// （deepseek 断言「输入是已 resolve 的 promise，await 几乎立即完成」—— 而机器实测坏树红、好树绿）。
// 所以把机器三判据的真实输出摆到判官面前，把它的活压回「这条断言是不是只因偶然而成立」。
export function machineBlock(facts) {
  if (!Array.isArray(facts) || !facts.length) return [];
  const line = (f) => {
    if (f.step === 'bad') return '- 坏树（修复前）跑测试：' + (f.pass ? '绿（说明这份断言根本没量到 bug）' : '红（说明它确实被这个 bug 弄红了）');
    if (f.step === 'good') return '- 好树（修复后）跑测试：' + (f.pass ? '绿' : '红（说明它红的原因跟这个 bug 无关）');
    if (f.step === 'mutate') return '- 反向变异（把修复回退）：' + (f.ok ? '成功施加' : '施加失败');
    if (f.step === 'mutant') return '- 变异后（等于修复前）再跑：' + (f.pass ? '绿（说明这条断言盯不住回退）' : '红');
    return '- ' + String(f.step);
  };
  return ['## 机器三判据的实测结果（这是跑出来的，不是推断）', ...facts.map(line), ''];
}

export function parseJudgement(text) {
  const s = String(text || '');
  const v = /VERDICT\s*[:：]\s*(ACCEPT|REVISE|UNJUDGEABLE)/i.exec(s);
  const cite = /CITE\s*[:：]\s*(\S+?[:：]\d+|none)/i.exec(s);
  const why = /WHY\s*[:：]\s*(.+)/i.exec(s);
  const broke = /BROKE\s*[:：]\s*(.+)/i.exec(s);
  const verdict = v ? String(v[1]).toUpperCase() : '';
  const citeText = cite ? String(cite[1]).trim() : '';
  return {
    verdict: verdict || 'NO-VERDICT',
    cite: citeText,
    hasCite: !!citeText && citeText.toLowerCase() !== 'none' && /[:：]\d+$/.test(citeText),
    why: why ? String(why[1]).trim().slice(0, 160) : '',
    broke: broke ? String(broke[1]).trim().slice(0, 160) : '',
  };
}

export function agree(rows) {
  const bySha = new Map();
  for (const r of rows) {
    if (!bySha.has(r.sha)) bySha.set(r.sha, []);
    bySha.get(r.sha).push(r);
  }
  const out = [];
  for (const [sha, list] of bySha) {
    const votes = list.map((x) => ({ lane: x.lane, verdict: x.verdict, hasCite: !!x.hasCite, why: x.why }));
    const real = votes.filter((v) => VERDICTS.indexOf(v.verdict) >= 0);
    const same = real.length >= 2 && real.every((v) => v.verdict === real[0].verdict);
    out.push({
      sha,
      votes,
      state: real.length < 2 ? 'incomplete' : (same ? 'agree' : 'conflict'),
      agreeOn: same ? real[0].verdict : null,
      withCite: votes.filter((v) => v.hasCite).length,
    });
  }
  const tally = (s) => out.filter((x) => x.state === s).length;
  return {
    contract: AGREE_CONTRACT,
    samples: out.length,
    agree: tally('agree'),
    conflict: tally('conflict'),
    incomplete: tally('incomplete'),
    cites: out.reduce((n, x) => n + x.withCite, 0),
    rows: out,
  };
}

export function readLedgerRows(repo) {
  const file = path.join(repo, AGREE_REL);
  if (!fs.existsSync(file)) return [];
  const rows = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const s = line.trim();
    if (!s) continue;
    try {
      const j = JSON.parse(s);
      for (const v of j.votes || []) rows.push({ sha: j.sha, lane: v.lane, verdict: v.verdict, hasCite: !!v.hasCite, why: v.why || '', at: j.at });
    } catch { /* 坏行跳过：账本是 append 的，一行坏不该让整次报告失效 */ }
  }
  return rows;
}

export function appendLedger(repo, result) {
  const file = path.join(repo, AGREE_REL);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const at = new Date().toISOString();
  const lines = result.rows.map((row) => JSON.stringify({ contract: AGREE_CONTRACT, at, sha: row.sha, state: row.state, votes: row.votes }));
  // append-only：同一个 sha+通道重复判会留下两份票，readLedgerRows 合并时以最后一份为准。
  if (lines.length) fs.appendFileSync(file, lines.join('\n') + '\n', 'utf8');
  return file;
}

export function formatAgree(r) {
  if (!r || !r.rows) return '✗ 没有结果';
  const L = [];
  L.push('判官对照：' + r.samples + ' 个样本 · 一致 ' + r.agree + ' · 打架 ' + r.conflict + ' · 票不全 ' + r.incomplete + ' · 带引文 ' + r.cites + ' 张票');
  for (const row of r.rows) {
    const mark = row.state === 'agree' ? '=' : (row.state === 'conflict' ? '≠' : '?');
    L.push(mark + ' ' + row.sha.slice(0, 8) + '  ' + row.votes.map((v) => v.lane + ':' + v.verdict).join('  '));
    for (const v of row.votes) if (v.why) L.push('    ' + v.lane + ' · ' + v.why);
  }
  return L.join('\n');
}
