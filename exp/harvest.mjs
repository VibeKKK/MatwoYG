#!/usr/bin/env node
// exp/harvest.mjs —— 缺口①：自动收割判官（2026-12-02）。
//
// 背景（实测）：MG 有 100,867 行源码、4,416 条断言，但**外部真值只有 1 条**。
// 「多写点测试」解决不了这个 —— 自己出的题自己判，规模一大必然失守。
// 真正的判官供给在别人的仓库里：undici 有 526 个测试文件，问题只是**哪些能在本机跑起来**。
//
// 这个工具就干一件事：把候选测试逐条真跑，分成四类，写成一份清单。
//   green      能跑且全绿 —— 这种才是可用的尺子（能判别人写得对不对）
//   red        能跑但本身红 —— 可当"待修判官"，不能直接当尺子
//   needs-env  缺服务/网络/模块 —— 不是判官坏，是本机没有那个环境
//   broken     自己崩/超时 —— 记为 broken，别假装它不存在
//
// 用法：
//   node exp/harvest.mjs --repo _external/undici --limit 30
//   node exp/harvest.mjs --repo _external/undici --glob "test/util*" --json
//   node exp/harvest.mjs --repo _external/undici --write exp/judges-undici.json
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const argv = process.argv.slice(2);
const arg = (n, d = '') => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const repo = path.resolve(arg('--repo', '_external/undici'));
const limit = Number(arg('--limit', '25')) || 25;
const timeout = Number(arg('--timeout', '25000')) || 25000;
const glob = arg('--glob', '');
const write = arg('--write', '');
const json = argv.includes('--json');

const REQ_DIR = /(^|\/)(fixtures?|fixture|helpers?)\//i;
const NEEDS_ENV_RE = /(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|listen EADDR|Cannot find module|ERR_MODULE_NOT_FOUND|requires? (a )?(server|network)|docker)/i;

function walk(dir, out = []) {
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'fixtures') walk(p, out); }
    // 只认「测试文件」本身：`.test.mjs` / `.test.js` / `.test.cjs`。
    // 早期版本这里多写了一个 `/\.js$/` 条件，把 MG 自己的 .test.mjs 全过滤掉了 ——
    // 于是「MG 有 234 个绿测试」被报成 "scanned 0"（工具骗了我一次）。
    else if (/\.(?:test|spec)\.[cm]?js$/.test(e.name)) out.push(p);
    // 外部仓（如 undici）的测试直接叫 test/timers.js，没有 .test 后缀 —— 只认后缀就永远只看到 7 个 jest 风格文件。
    else if (path.basename(dir) === 'test' && /\.(?:js|mjs|cjs)$/.test(e.name)) out.push(p);
  }
  return out;
}

const testRoot = path.join(repo, 'test');
let files = walk(testRoot)
  .filter((f) => !REQ_DIR.test(path.relative(repo, f).replace(/\\/g, '/')))
  .map((f) => path.relative(repo, f).replace(/\\/g, '/'))
  .filter((f) => (glob ? new RegExp(glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')).test(f) : true))
  .sort();
files = files.slice(0, limit);

const rows = [];
for (const rel of files) {
  const started = Date.now();
  const r = spawnSync(process.execPath, ['--test', rel], { cwd: repo, encoding: 'utf8', timeout });
  const out = String(r.stdout || '') + String(r.stderr || '');
  const num = (k) => { const m = out.match(new RegExp('\\b' + k + '\\s+(\\d+)')); return m ? Number(m[1]) : null; };
  const pass = num('pass'); const fail = num('fail');
  let verdict;
  if (r.error && /ETIMEDOUT|timeout/i.test(String(r.error))) verdict = 'broken';
  else if (r.signal) verdict = 'broken';
  else if (r.status === 0) verdict = 'green';
  else if (NEEDS_ENV_RE.test(out)) verdict = 'needs-env';
  else if (pass != null && fail != null && pass + fail > 0) verdict = 'red';
  else verdict = 'broken';
  const why = verdict === 'green' ? '' : (out.match(NEEDS_ENV_RE) || out.match(/(?:Error|AssertionError)[^\n]{0,120}/) || [''])[0].trim().slice(0, 120);
  rows.push({ file: rel, verdict, pass, fail, ms: Date.now() - started, why });
}

const by = (v) => rows.filter((r) => r.verdict === v);
const out = {
  ok: true,
  contract: 'atwo-judge-harvest/1',
  repo,
  scanned: rows.length,
  judged: { green: by('green').length, red: by('red').length, needsEnv: by('needs-env').length, broken: by('broken').length },
  // 能当尺子的只有 green：它们本身是绿的，判别人时红=候选错，不是判官错
  // 注意：这里数的是「用例数」，不是断言数 —— node --test 只报 pass/fail 计数，
  // 断言条数要从源码里数（见 lib/oracle-density.mjs 的 countAsserts）。别把两者混成一个数。
  usable: by('green').map((r) => ({ file: r.file, tests: r.pass })),
  unusable: rows.filter((r) => r.verdict !== 'green'),
  rows,
};

if (write) { fs.mkdirSync(path.dirname(path.resolve(write)), { recursive: true }); fs.writeFileSync(path.resolve(write), JSON.stringify(out, null, 2) + '\n'); }

if (json) {
  process.stdout.write(JSON.stringify({ ...out, rows: undefined }, null, 2) + '\n');
} else {
  console.log('判官收割 · ' + path.basename(repo) + '（扫 ' + out.scanned + ' 个测试文件）');
  console.log('  green ' + out.judged.green + ' · red ' + out.judged.red + ' · needs-env ' + out.judged.needsEnv + ' · broken ' + out.judged.broken);
  console.log('  可用尺子（green）：' + (out.usable.length ? '' : '一个都没有'));
  for (const u of out.usable.slice(0, 10)) console.log('    · ' + u.file + '（' + u.tests + ' 个用例）');
  const notGreen = out.unusable.slice(0, 8);
  if (notGreen.length) {
    console.log('  不能当尺子的：');
    for (const r of notGreen) console.log('    · ' + r.file + '　' + r.verdict + (r.why ? '　' + r.why : ''));
  }
  console.log('  口径：只有 green 能判别人（它自己红的话，候选红分不清是谁的错）');
}
process.exit(0);
