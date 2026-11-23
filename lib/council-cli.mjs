/**
 * 议事层的 IO 侧：把盘上的批次摊成候选清单，派 N 路各自独立提配对主张，收回结算。
 *
 * 为什么是「提配对」而不是「表决配比」：见 lib/dispatch-council.mjs 文件头。
 * 一句话：空账本上表决配比只是让等权变贵；只有造出配对才能让 dispatch 第一次有东西可算。
 *
 * 每路拿到的是**同一份候选清单**，但彼此看不见对方的输出 —— 独立才算得上独立。
 * 采集不可靠的地方如实上报（读不出、没引用），不跳过也不补零。
 */
import fs from 'node:fs';
import path from 'node:path';

import { segmentsOf } from './real-batch.mjs';
import { parseAgent, consensus, formatCouncil, COUNCIL_CONTRACT } from './dispatch-council.mjs';
import { resolveAsk } from './lanes.mjs';

export { COUNCIL_CONTRACT, formatCouncil };

/** 按 mtime 降序取最近若干批（只取真有 child-N.md 的）。 */
export function listBatches(root, opts = {}) {
  const base = path.join(root, '.atw', 'fanout');
  const limit = Math.max(1, Number(opts.limit) || 6);
  let names = [];
  try { names = fs.readdirSync(base); } catch { return []; }
  const rows = [];
  for (const name of names) {
    const dir = path.join(base, name);
    let st = null;
    try { st = fs.statSync(dir); } catch { continue; }
    if (!st.isDirectory()) continue;
    let kids = [];
    try { kids = fs.readdirSync(dir).filter((f) => /^child-\d+\.md$/.test(f)); } catch { continue; }
    if (!kids.length) continue;
    rows.push({ name, dir, mtime: st.mtimeMs, kids: kids.sort() });
  }
  rows.sort((a, b) => b.mtime - a.mtime);
  return rows.slice(0, limit);
}

/** 一批的简报：谁跑了什么、说了什么、引了哪些文件。不判断对错，只摊开。 */
export function batchBrief(batch, opts = {}) {
  const per = Math.max(60, Number(opts.perChars) || 150);
  const lanes = [];
  for (const name of batch.kids) {
    let text = '';
    try { text = fs.readFileSync(path.join(batch.dir, name), 'utf8'); } catch { lanes.push({ id: name, answer: '（读不出来）', refs: [] }); continue; }
    const seg = segmentsOf(text);
    const answer = String(seg.answer || '').replace(/\s+/g, ' ').trim();
    const refs = [...new Set((String(seg.answer || '') + ' ' + String(seg.why || '')).match(/[\w./-]+\.(?:mjs|js|json|md|py)\b/g) || [])];
    // file 是拼出来给模型抄的真实相对路径；模型抄不出真路径，这条主张就该被判 unanchored。
    const rel = '.atw/fanout/' + batch.name + '/' + name;
    lanes.push({ id: name.replace(/\.md$/, ''), file: rel, answer: answer.slice(0, per), refs: refs.slice(0, 6) });
  }
  return { name: batch.name, dir: batch.name, lanes };
}

/** owta 世界清单。世界不落 task 描述（这是真缺口），能摊的只有轮次、动作分布和个体写的理由。 */
export function listWorlds(owtaRoot, opts = {}) {
  const limit = Math.max(1, Number(opts.worlds) || 4);
  if (!owtaRoot) return [];
  let names = [];
  try { names = fs.readdirSync(owtaRoot).filter((n) => /^owta-/.test(n)); } catch { return []; }
  const rows = [];
  for (const name of names) {
    const dir = path.join(owtaRoot, name);
    const ledger = path.join(dir, 'o', 'ledger', 'history.log');
    let text = '';
    try { text = fs.readFileSync(ledger, 'utf8'); } catch { continue; }
    const lines = text.split(String.fromCharCode(10)).filter(Boolean);
    if (!lines.length) continue;
    const actions = {};
    const whys = [];
    let rounds = 0;
    for (const ln of lines) {
      let r = null;
      try { r = JSON.parse(ln); } catch { continue; }
      actions[r.action] = (actions[r.action] || 0) + 1;
      rounds = Math.max(rounds, Number(r.round) || 0);
      if (r.why && whys.length < 2) whys.push(String(r.why).replace(/\s+/g, ' ').slice(0, 90));
    }
    rows.push({ name, dir: name, ledger: path.relative(process.cwd(), ledger).replace(/\\/g, '/'), rounds: rounds + 1, actions, whys });
  }
  rows.sort((a, b) => b.rounds - a.rounds);
  return rows.slice(0, limit);
}
/** 提示词。要短、要具体、要给出可抄的格式样板 —— 8B 模型只会照着样板写。 */
export function buildPrompt(briefs, worlds = []) {
  const lines = [];
  lines.push('下面有两组东西。A 组是多路并行派活的产物；B 组是若干个小世界模拟，每个世界里若干个体轮流动手。');
  lines.push('你的任务：找出哪一个 A 组批次与哪一个 B 组世界在验证**同一个问题**。');
  lines.push('只做跨组配对（A×B）。A 组内部、B 组内部互相像的不算。');
  lines.push('');
  if (worlds.length) {
    lines.push('## B 组：小世界模拟');
    for (const w of worlds) {
      const acts = Object.keys(w.actions).map((k) => k + '×' + w.actions[k]).join(' ');
      lines.push('- 世界 ' + w.name + '（文件 ' + w.ledger + '）：' + w.rounds + ' 轮，动作 ' + acts);
      for (const y of w.whys) lines.push('  · 个体理由：' + y);
    }
    lines.push('');
  }
  lines.push('## A 组：并行派活产物');
  for (const b of briefs) {
    lines.push('### 批次 ' + b.name);
    for (const l of b.lanes) {
        // 把**真实存在的文件路径**印在每一条后面 —— 没有它，模型只能编一个（实测它编了『路径:child-1』）。
    lines.push('- ' + l.id + '（文件 ' + l.file + '）：' + l.answer + (l.refs.length ? '（引用 ' + l.refs.join(', ') + '）' : '（无引用）'));
    }
    lines.push('');
  }
  lines.push('输出必须严格是这三段，标签各自独占一行：');
  lines.push('PAIRS:');
  lines.push('- left: 批次名 | right: 批次名 | why: 为什么这两批在验同一件事 | evidence: 能对上的一处，写成 路径:行号');
  lines.push('FALSIFY:');
  lines.push('如果你发现上面某一对其实不是同一件事，就在这里写出它的批次名并说为什么。没有就写「无」。');
  lines.push('WHY:');
  lines.push('一句话说明你的判断依据。');
  lines.push('');
  lines.push('evidence 只能从上文每个 child 后面那个「文件 …」里**逐字抄**，一个字都不许改、不许自己编。');
  lines.push('纪律：宁可只给一对，也不要凑数。抄不出真路径的那一对，直接不写。');
  return lines.join(String.fromCharCode(10));
}

/** 真实文件系统能力。行数用缓存，几批共享同一个文件时不重复读。 */
export function makeCtx(root) {
  const cache = new Map();
  const abs = (rel) => path.resolve(root, rel);
  return {
    exists(rel) {
      try { return fs.existsSync(abs(rel)); } catch { return false; }
    },
    isDir(rel) {
      try { return fs.statSync(abs(rel)).isDirectory(); } catch { return false; }
    },
    lineCount(rel) {
      if (cache.has(rel)) return cache.get(rel);
      let n = -1;
      try { n = fs.readFileSync(abs(rel), 'utf8').split(String.fromCharCode(10)).length; } catch { n = -1; }
      cache.set(rel, n);
      return n;
    },
  };
}

/** 派 N 路。任何一路失败都记进 agents 里，不假装它没跑过。 */
export async function run(root, opts = {}) {
  const parts = Math.max(2, Number(opts.parts) || 3);
  const lane = String(opts.lane || 'ollama');
  const briefs = listBatches(root, { limit: opts.limit }).map((b) => batchBrief(b, opts));
  const worlds = listWorlds(opts.owtaRoot, opts);
  if (briefs.length < 2) {
    return { contract: COUNCIL_CONTRACT, ok: false, reason: '盘上能读的批次不足 2 批，没有可配的对', briefs: briefs.length };
  }
  const prompt = buildPrompt(briefs, worlds);
  const ask = resolveAsk(lane);
  const jobs = [];
  for (let i = 0; i < parts; i += 1) {
    jobs.push((async () => {
      const who = lane + '-' + (i + 1);
      try {
        const r = await ask(prompt, { temperature: 0.2 });
        const text = typeof r === 'string' ? r : (r && (r.text || r.answer || '')) || '';
        return parseAgent(text, who);
      } catch (e) {
        return { who, claims: [], falsify: '', why: '', error: String((e && e.message) || e) };
      }
    })());
  }
  const agents = await Promise.all(jobs);
  const sideOf = (name) => {
    if (briefs.some((b) => b.name === name)) return 'A';
    if (worlds.some((w) => w.name === name)) return 'B';
    return null;
  };
  const verdict = consensus(agents, { quorum: opts.quorum, ctx: makeCtx(root), sideOf });
  return Object.assign({ ok: true, lane, promptChars: prompt.length }, verdict, { errors: agents.filter((a) => a.error).map((a) => a.who + ': ' + a.error) });
}
