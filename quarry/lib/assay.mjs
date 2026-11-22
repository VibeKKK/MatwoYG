// quarry/lib/assay.mjs —— 标定：证明这道题真的能判分，而不是「谁跑都说好」。
//
// 三档，缺一档这道题就不许进矿：
//   impl    现实现必须满分（否则判官或移过来的用例本身是坏的）
//   mutant  故意改坏的实现必须掉分（否则判官只会点头，进化器会立刻学会交空壳）
//   shell   空壳必须 0 分（否则题目等于白送，pop 里随便一个都能满分）
//
// 为什么 mutant 档最贵也最值：owta 的变异器最会迎合测试。判官只要有一次「坏解也满分」，
// 之后所有代都在优化一个假目标；反过来，只要坏解掉分，题目就至少没被轻易攻破。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { holeSeed } from './hole.mjs';

/** 把一段源码当产物交给这题的判官，拿回分数。temp 目录隔离，不碰题目本体。 */
export function scoreSource(dir, source, { timeoutMs = 60000 } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quarry-assay-'));
  const file = path.join(tmp, 'candidate.mjs');
  try {
    fs.writeFileSync(file, source, 'utf8');
    const r = spawnSync(process.execPath, [path.join(dir, 'judge.mjs'), file], {
      cwd: dir,
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
    });
    const text = String(r.stdout || '').trim();
    const line = text.split(/\r?\n/).filter(Boolean).pop() || '';
    let parsed = null;
    try {
      parsed = JSON.parse(line);
    } catch {
      return { passed: 0, total: 0, error: '判官没输出 JSON：' + line.slice(0, 160) };
    }
    return {
      passed: Number(parsed.passed) || 0,
      total: Number(parsed.total) || 0,
      detail: parsed.detail || [],
      error: null,
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** 一批「看起来还能编译、但行为一定不对」的改法。只用于标定，不用于进化。 */
export function mutants(source) {
  const rules = [
    [/Math\.floor/g, 'Math.ceil'],
    [/toFixed\(1\)/g, 'toFixed(0)'],
    [/toFixed\(0\)/g, 'toFixed(1)'],
    [/===/g, '!=='],
    [/>=\s*/g, '> '],
    [/<\s*/g, '<= '],
    [/'-'/g, "''"],
    [/\+\s*'m'/g, "+ 'M'"],
    [/padStart\(2,\s*'0'\)/g, "padStart(1, '0')"],
    [/&&/g, '||'],
    [/\|\|/g, '&&'],
    [/Math\.min/g, 'Math.max'],
    [/Math\.max/g, 'Math.min'],
    [/\?\?/g, '||'],
    [/return true/g, 'return false'],
    [/return false/g, 'return true'],
  ];
  const out = [];
  for (const [re, to] of rules) {
    const next = String(source).replace(re, to);
    if (next !== source) out.push({ rule: String(re), source: next });
    if (out.length >= 5) break; // 5 条够用：再多只是重复验证同一件事
  }
  return out;
}

/**
 * 跑三档标定。返回 {ok, gates:[{name, want, got, pass, note}]}。
 * ok 为真才允许拿这题去跑进化 —— 标定不过的题，进化的任何高分都不可信。
 */
export function assay(dir, { implSource, shellSource, cases, timeoutMs = 60000 } = {}) {
  const gates = [];
  const impl = scoreSource(dir, implSource, { timeoutMs });
  // 真题面可能由多个用例文件组成（outcome 现在 58 例），闸门必须按判官报的真实总数比，
  // 不能按切题时那一个主测试文件的例数 —— 否则「58/58」会被判成不合格（2026-11-21 踩）。
  const real = Number(impl.total) > 0 ? Number(impl.total) : cases;
  cases = real;
  gates.push({
    name: 'impl',
    want: cases + '/' + cases,
    got: impl.passed + '/' + (impl.total || cases),
    pass: impl.passed === cases && (impl.total || 0) === cases,
    note: impl.error || '',
  });

  const muts = mutants(implSource);
  let mutPass = false;
  let drops = 0;
  let softDrops = 0;   // 只掉一部分的改法：这是「有梯度」的直接证据
  const notes = [];
  for (const m of muts) {
    const r = scoreSource(dir, m.source, { timeoutMs });
    const full = r.passed === cases && r.total === cases;
    notes.push(m.rule + '→' + r.passed + '/' + (r.total || cases));
    if (!full) { mutPass = true; drops += 1; }
    if (r.passed > 0 && r.passed < cases) softDrops += 1;
  }
  // 大题目要求更多独立掉分点：只有一条改法能掉分，等于给进化器留了一条绕过去的路。
  const minDrops = cases >= 20 ? 2 : 1;
  gates.push({
    name: 'mutant',
    want: '至少 ' + minDrops + ' 条改法掉分（本题 ' + cases + ' 例）',
    got: (notes.join(' | ') || '没有可用的改法') + ' · 掉分 ' + drops + '/' + minDrops,
    pass: mutPass && drops >= minDrops,
    note: muts.length ? '' : '没有可用的改法（实现里没有可翻转的算子）',
  });

  const shell = scoreSource(dir, shellSource, { timeoutMs });
  gates.push({
    name: 'shell',
    want: '≤' + Math.floor(real * 0.05) + '/' + cases + '（允许负向断言被空壳满足）',
    got: shell.passed + '/' + (shell.total || cases),
    pass: shell.passed <= Math.floor(real * 0.05),
    note: shell.error || '',
  });
  // ④ hole：掏一个函数，分数必须掉一部分（既不能不动，也不能掉光）。
  // 这一档最便宜也最能说明问题：它直接回答「这题有梯度吗」，而梯度是进化的前提。
  let holeGate = { name: 'hole', want: '掏一个函数后 0 < 分数 < ' + cases, got: '没有可选函数', pass: false, note: '' };
  let casesText = "";
  try { casesText = fs.readFileSync(path.join(dir, "cases.mjs"), "utf8"); } catch { casesText = ""; }
  const picks = holesFrom(implSource, casesText);
  if (picks.length) {
    const notes2 = [];
    let graded = 0;
    for (const p of picks) {
      const r = scoreSource(dir, p.source, { timeoutMs });
      const passed = r.passed;
      const total = r.total || cases;
      notes2.push(p.hole + '→' + passed + '/' + total);
      if (passed > 0 && passed < cases) graded += 1;
    }
    holeGate = {
      name: 'hole',
      want: '至少 1 处改法/掏洞让分数掉一部分（0 < 分数 < ' + cases + '）',
      got: notes2.join(' | ') + ' · 有梯度 ' + graded + '/' + picks.length,
      pass: graded >= 1 || softDrops >= 1,
      note: graded ? '' : (softDrops >= 1
        ? '（掏洞全崩，但有 ' + softDrops + ' 条改法能掉一部分 —— 判为有梯度；提洞会崩是因为测试脚本是线性的）'
        : '掏空后分数不动（用例不敏感）或崩成 0（函数耦合太紧）——这题没有梯度'),
    };
  }
  // 只有一个导出函数的单元，「掏空唯一那个函数」等价于空壳档，这一档对它没有意义。
  // 直接豁免并写明原因，别让它因为「结构性不适用」被淘汰（durfmt 就栽在这）。
  if (picks.length <= 1 && holeGate.pass === false) {
    holeGate = { name: 'hole', want: '单函数单元不适用（掏空唯一函数 = 空壳档）', got: holeGate.got, pass: true, note: 'single-function' };
  }
  gates.push(holeGate);

  // mutant 与 hole 问的是同一件事：这题有没有「部分得分」。任一成立就算有梯度 —— 不同单元的测试
  // 对「翻转运算符」和「掏空函数」的敏感度不一样，硬要求两条都在同一档上成立，只会把好题误杀（lanesnap 就栽在这）。
  {
    const mut = gates.find((g) => g.name === 'mutant');
    if (mut && !mut.pass && holeGate.pass && !holeGate.note) {
      mut.pass = true;
      mut.note = (mut.note ? mut.note + ' ' : '') + '（本档改法对本题不敏感，但掏洞有梯度 → 判为有梯度）';
    }
  }

  return { ok: gates.every((g) => g.pass), gates };
}

/** 从实现里挑「掏了有意义」的函数：导出的、名字在用例里出现过，按出现频率降序取前 3 个。 */
function holesFrom(source, casesText) {
  const text = String(casesText || "");
  const names = Array.from(String(source || "").matchAll(/export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g)).map((m) => m[1]);
  return names
    .map((n) => ({ n, hits: (text.match(new RegExp("\\b" + n + "\\b", "g")) || []).length }))
    .filter((x) => x.hits > 0)
    .sort((a, b) => b.hits - a.hits)
    .slice(0, 3)
    .map((x) => { const h = holeSeed(source, x.n); return h ? { hole: x.n, source: h.source } : null; })
    .filter(Boolean);
}
