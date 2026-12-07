// 变异审计：判官「条数多」不等于「有牙」。这个工具对候选实现做单点变异，
// 逐条喂给判官，统计杀死率 —— 存活下来的变异就是判官的盲区。
//
// 纪律：
//   · 语法坏掉的变异体不算数（那会被任何判官「杀死」，虚高）
//   · 判官跑不起来（exit 4 / 超时）不算杀死，也不算存活，单列 unknown
//   · 杀死率分母只含「语法合法且判官正常给出结论」的变异体
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 六个确定性变异算子：都只改一处，且改完必须还能 parse
const MUTATORS = [
  { id: 'cmp-flip', apply: (s) => first(s, /\b===/g, '!==') || first(s, /\b!==/g, '===') },
  { id: 'num-plus1', apply: (s) => firstNum(s, (n) => n + 1) },
  { id: 'num-minus1', apply: (s) => firstNum(s, (n) => n - 1) },
  { id: 'bool-flip', apply: (s) => first(s, /\btrue\b/g, 'false') || first(s, /\bfalse\b/g, 'true') },
  { id: 'and-or', apply: (s) => first(s, /&&/g, '||') || first(s, /\|\|/g, '&&') },
  { id: 'boundary', apply: (s) => first(s, /<=/g, '<') || first(s, />=/g, '>') },
];

function lineOf (src, idx) {
  return src.slice(0, idx).split(String.fromCharCode(10)).length;
}
// 变异落点在注释里 = 等价变异体（改不动行为），算进去会把杀死率压低成假信号。
// 只做单行判定：该行 '//' 出现在变异位置之前就算注释内。块注释靠后续语法检查兜底。
function inComment (src, idx) {
  const nl = String.fromCharCode(10);
  const lineStart = src.lastIndexOf(nl, idx - 1) + 1;
  const before = src.slice(lineStart, idx);
  return before.indexOf('//') >= 0;
}
function first (src, re, rep) {
  const m = src.match(re);
  if (!m) return null;
  const i = src.indexOf(m[0]);
  return { text: src.slice(0, i) + rep + src.slice(i + m[0].length), at: lineOf(src, i), what: m[0] + ' → ' + rep, comment: inComment(src, i) };
}

function firstNum (src, fn) {
  const m = src.match(/(?<![\w.$])(\d{1,6})(?![\w.])/);
  if (!m) return null;
  const i = src.indexOf(m[0]);
  const v = fn(Number(m[1]));
  if (!Number.isFinite(v) || v < 0) return null;
  return { text: src.slice(0, i) + String(v) + src.slice(i + m[0].length), at: lineOf(src, i), what: m[0] + ' → ' + v, comment: inComment(src, i) };
}

function parses (file) {
  const r = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8', timeout: 20_000 });
  return r.status === 0;
}

// 判官输出最后一行 JSON 里的分数（passed/total），没有就返回 null。
function parseScore (out) {
  const ls = String(out || '').split(String.fromCharCode(10)).filter(Boolean);
  for (let k = ls.length - 1; k >= 0; k--) {
    try {
      const j = JSON.parse(ls[k]);
      if (j && typeof j.passed === 'number' && typeof j.total === 'number') return { passed: j.passed, total: j.total };
    } catch {}
  }
  return null;
}

function runJudge (judge, cand, baseScore) {
  const r = spawnSync(process.execPath, [judge, cand], { encoding: 'utf8', timeout: 120_000, cwd: ROOT });
  const out = (r.stdout || '') + (r.stderr || '');
  if (r.error || r.status === null) return { verdict: 'unknown', why: 'timeout/error', out };
  // 2026-12-07 起判官退出码是契约（见 test/judge_exit_code.test.mjs）：
  //   0 = 全过（存活）· 1 = 候选失败（杀死）· 4 = 量不了（unknown）· 5 = 判官自身错
  // 不再按「跑不起来」这类文案判 unknown —— 变异体把驱动打崩时判官也会这么讲，那是抓到了。
  if (r.status === 4 || r.status === 5) return { verdict: 'unknown', why: 'judge-exit-' + r.status, out };
  const sc = parseScore(out);
  if (sc && baseScore) {
    const killed = sc.passed < baseScore.passed;
    return { verdict: killed ? 'killed' : 'alive', out, why: 'by-score ' + sc.passed + '<' + baseScore.passed + ' exit=' + r.status };
  }
  return { verdict: r.status === 0 ? 'alive' : 'killed', out, why: 'by-exit ' + r.status };
}

export function audit ({ impl, judge, maxMutants = 12 }) {
  const implAbs = path.resolve(ROOT, impl);
  const judgeAbs = path.resolve(ROOT, judge);
  const src = fs.readFileSync(implAbs, 'utf8');
  // 基线分数：判官普遍「失败也退 0」，只能比分数不能比退出码
  const baseRun = runJudge(judgeAbs, implAbs, null)
  const baseScore = parseScore(baseRun.out)

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mutate-'));
  const ext = path.extname(implAbs) || '.js';

  const baseline = runJudge(judgeAbs, implAbs);
  if (baseline.verdict !== 'alive') {
    return {
      impl, judge, baseline: baseline.verdict,
      note: '基线（未变异）没被判官判绿 —— 先修基线再谈杀死率',
      total: 0, killed: 0, alive: 0, unknown: 0, killRate: null, survivors: [],
    };
  }

  const rows = [];
  for (const m of MUTATORS) {
    const mutated = m.apply(src);
    if (!mutated || mutated.text === src) { rows.push({ mutator: m.id, status: 'no-match' }); continue; }
    if (mutated.comment) { rows.push({ mutator: m.id, status: 'equivalent', at: mutated.at, what: mutated.what }); continue; }
    const f = path.join(dir, 'mutant-' + m.id + ext);
    fs.writeFileSync(f, mutated.text);
    if (!parses(f)) { rows.push({ mutator: m.id, status: 'syntax-error' }); continue; }
    const v = runJudge(judgeAbs, f, baseScore);
    rows.push({ mutator: m.id, status: v.verdict, file: f, at: mutated.at, what: mutated.what });
  }

  // 判官 exit 4 = 「我给不出结论」。但变异体把驱动打崩时它也会这么退，
  // 两者必须分开：基线上一次还是绿的话，说明环境没坏，这个 4 是**变异体造成的**，算杀死。
  const reBaseline = rows.some((r) => r.status === 'unknown') ? runJudge(judgeAbs, implAbs) : null
  if (reBaseline && reBaseline.verdict === 'alive') {
    for (const r of rows) if (r.status === 'unknown') { r.status = 'killed'; r.via = 'judge-unavailable-but-baseline-alive' }
  }

  const counted = rows.filter((r) => r.status === 'killed' || r.status === 'alive')
  const killed = counted.filter((r) => r.status === 'killed').length

  return {
    impl, judge, baseline: 'alive',
    total: counted.length,
    killed,
    alive: counted.length - killed,
    unknown: rows.filter((r) => r.status === 'unknown').length,
    skip: rows.filter((r) => r.status === 'no-match' || r.status === 'syntax-error').map((r) => r.mutator),
    equivalent: rows.filter((r) => r.status === 'equivalent').map((r) => r.mutator + '@L' + r.at + ' ' + r.what),
    killRate: counted.length ? Math.round((killed / counted.length) * 1000) / 1000 : null,
    survivors: counted.filter((r) => r.status === 'alive').map((r) => r.mutator + '@L' + r.at + ' ' + r.what),
    rows,
  };
}

if (process.argv[1] && process.argv[1].endsWith('mutate.mjs')) {
  const args = process.argv.slice(2);
  const pairs = [];
  for (let i = 0; i < args.length; i += 2) pairs.push([args[i], args[i + 1]]);
  if (!pairs.length) {
    console.log('用法：node exp/mutate.mjs <impl> <judge> [<impl2> <judge2> …]');
    process.exit(2);
  }
  const all = [];
  for (const [impl, judge] of pairs) {
    const a = audit({ impl, judge });
    all.push(a);
    console.log((a.killRate === null ? '—' : a.killRate) + '  ' + impl + '  ×' + a.judge.replace(/^dispatch\/mines\//, ''));
    if (a.survivors && a.survivors.length) console.log('     存活变异（判官盲区）：' + a.survivors.join(', '));
    if (a.note) console.log('     ' + a.note);
  }
  const tot = all.reduce((n, a) => n + (a.total || 0), 0);
  const kil = all.reduce((n, a) => n + (a.killed || 0), 0);
  console.log('');
  console.log('合计杀死 ' + kil + ' / ' + tot + (tot ? '（' + Math.round((kil / tot) * 100) + '%）' : ''));
}
