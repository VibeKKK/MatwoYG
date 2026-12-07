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

function runJudge (judge, cand, baseScore, judgeArgs = []) {
  const r = spawnSync(process.execPath, [judge, cand, ...judgeArgs], { encoding: 'utf8', timeout: 120_000, cwd: ROOT });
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

// 目录形态候选（mock-utils / nanoid-core / readable / snapshot-recorder 四座矿的判官吃目录）：
// 逐文件找变异点，每个变异体都在「整目录副本」里落盘 —— 不能只写一个文件进临时目录，
// 因为候选的兄弟模块（彼此 require）也必须就位，否则死的不是判官而是 require。
function sourceFiles (dirAbs) {
  const out = [];
  const walk = (d, depth) => {
    if (depth > 4) return;
    let list = [];
    try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of list.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) {
        if (e.name === 'node_modules' || e.name === 'test' || e.name === '.git' || e.name === 'fixtures') continue;
        walk(full, depth + 1);
        continue;
      }
      if (!/\.(m?js|cjs)$/.test(e.name)) continue;
      if (/\.(test|spec)\.(m?js|cjs)$/.test(e.name)) continue;
      out.push(full);
    }
  };
  walk(dirAbs, 0);
  return out;
}

export function audit ({ impl, judge, maxMutants = 12, judgeArgs = [] }) {
  const implAbs = path.resolve(ROOT, impl);
  const judgeAbs = path.resolve(ROOT, judge);
  const isDir = fs.statSync(implAbs).isDirectory();
  const files = isDir ? sourceFiles(implAbs) : [implAbs];
  if (!files.length) {
    return { impl, judge, baseline: 'no-source', note: '目录里没找到候选源文件', total: 0, killed: 0, alive: 0, unknown: 0, killRate: null, survivors: [] };
  }
  // 基线分数：判官普遍「失败也退 0」，只能比分数不能比退出码
  const baseRun = runJudge(judgeAbs, implAbs, null, judgeArgs)
  const baseScore = parseScore(baseRun.out)

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mutate-'));

  const baseline = runJudge(judgeAbs, implAbs, null, judgeArgs);
  if (baseline.verdict !== 'alive') {
    return {
      impl, judge, baseline: baseline.verdict,
      note: '基线（未变异）没被判官判绿 —— 先修基线再谈杀死率',
      total: 0, killed: 0, alive: 0, unknown: 0, killRate: null, survivors: [],
    };
  }

  const rows = [];
  let n = 0;
  for (const fileAbs of files) {
    const src = fs.readFileSync(fileAbs, 'utf8');
    const rel = isDir ? path.relative(implAbs, fileAbs) : path.basename(fileAbs);
    for (const m of MUTATORS) {
      if (n >= maxMutants) break;
      const mutated = m.apply(src);
      if (!mutated || mutated.text === src) { rows.push({ mutator: m.id, file: rel, status: 'no-match' }); continue; }
      if (mutated.comment) { rows.push({ mutator: m.id, file: rel, status: 'equivalent', at: mutated.at, what: mutated.what }); continue; }
      let target = null;
      let candForJudge = null;
      if (isDir) {
        // 整目录副本：兄弟模块必须同样就位，否则 require 失败会被误当成「杀死」
        const copy = path.join(dir, 'm' + (n++));
        fs.cpSync(implAbs, copy, { recursive: true });
        target = path.join(copy, rel);
        fs.writeFileSync(target, mutated.text);
        candForJudge = copy;
      } else {
        target = path.join(dir, 'mutant-' + m.id + (path.extname(fileAbs) || '.js'));
        fs.writeFileSync(target, mutated.text);
        candForJudge = target;
      }
      if (!parses(target)) { rows.push({ mutator: m.id, file: rel, status: 'syntax-error' }); continue; }
      const v = runJudge(judgeAbs, candForJudge, baseScore, judgeArgs);
      rows.push({ mutator: m.id, file: rel, status: v.verdict, at: mutated.at, what: mutated.what, why: v.why });
    }
    if (n >= maxMutants) break;
  }

  // 判官 exit 4 = 「我给不出结论」。但变异体把驱动打崩时它也会这么退，
  // 两者必须分开：基线上一次还是绿的话，说明环境没坏，这个 4 是**变异体造成的**，算杀死。
  const reBaseline = rows.some((r) => r.status === 'unknown') ? runJudge(judgeAbs, implAbs, null, judgeArgs) : null
  if (reBaseline && reBaseline.verdict === 'alive') {
    for (const r of rows) if (r.status === 'unknown') { r.status = 'killed'; r.via = 'judge-unavailable-but-baseline-alive' }
  }

  const counted = rows.filter((r) => r.status === 'killed' || r.status === 'alive')
  const killed = counted.filter((r) => r.status === 'killed').length

  const tag = (r) => (isDir ? r.file + ':' : '') + r.mutator + '@L' + r.at + ' ' + r.what

  return {
    impl, judge, baseline: 'alive',
    total: counted.length,
    killed,
    alive: counted.length - killed,
    unknown: rows.filter((r) => r.status === 'unknown').length,
    skip: rows.filter((r) => r.status === 'no-match' || r.status === 'syntax-error').map((r) => r.file + ':' + r.mutator),
    equivalent: rows.filter((r) => r.status === 'equivalent').map(tag),
    killRate: counted.length ? Math.round((killed / counted.length) * 1000) / 1000 : null,
    survivors: counted.filter((r) => r.status === 'alive').map(tag),
    rows,
  };
}

if (process.argv[1] && process.argv[1].endsWith('mutate.mjs')) {
  const argv = process.argv.slice(2);
  // 旗标不参与配对 —— 早先 `--json` 被当成 judge 路径，path.resolve(undefined) 直接崩。
  const JSON_OUT = argv.includes('--json');
  const pos = argv.filter((a) => !a.startsWith('--'));
  const pairs = [];
  for (let i = 0; i + 1 < pos.length; i += 2) pairs.push([pos[i], pos[i + 1]]);
  if (!pairs.length || pos.length % 2) {
    console.error('用法：node exp/mutate.mjs <impl> <judge> [<impl2> <judge2> …] [--json]');
    process.exit(2);
  }
  const all = [];
  for (const [impl, judge] of pairs) {
    const a = audit({ impl, judge });
    all.push({ impl, ...a });
    if (!JSON_OUT) {
      console.log((a.killRate === null ? '—' : a.killRate) + '  ' + impl + '  ×' + a.judge.split('dispatch/mines/').pop());
      if (a.survivors && a.survivors.length) console.log('     存活变异（判官盲区）：' + a.survivors.join(', '));
      if (a.note) console.log('     ' + a.note);
    }
  }
  const tot = all.reduce((n, a) => n + (a.total || 0), 0);
  const kil = all.reduce((n, a) => n + (a.killed || 0), 0);
  if (JSON_OUT) {
    console.log(JSON.stringify({ pairs: all, total: tot, killed: kil, killRate: tot ? Math.round((kil / tot) * 1000) / 1000 : null }, null, 2));
  } else {
    console.log('');
    console.log('合计杀死 ' + kil + ' / ' + tot + (tot ? '（' + Math.round((kil / tot) * 100) + '%）' : ''));
  }
}
