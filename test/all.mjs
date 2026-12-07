#!/usr/bin/env node
/**
 * 一条命令跑完 test/ 下所有测试。
 *
 * 为什么要有这个：package.json 的 test 脚本只列了 6 个老文件，
 * 而 test/ 现在有 50+ 个。谁加测试都得手工改脚本，少改一次就「以为全绿」。
 * 这个跑测器是**发现式**的 —— 目录里有什么就跑什么。
 *
 * 用法：
 *   node test/all.mjs                     # 全跑（默认 4 路并行 + 红的串行复跑一次）
 *   node test/all.mjs --only ledger       # 只跑文件名含 ledger 的
 *   node test/all.mjs --dir <目录>        # 跑另一个目录（自测用）
 *   node test/all.mjs --quiet             # 只打失败的
 *   node test/all.mjs --serial            # 强制串行（排查并行互踩时用）
 *   TEST_PARALLEL=8 node test/all.mjs     # 改并发路数
 *   TEST_TIMEOUT_MS=30000 node test/all.mjs # 改单测上限（默认 90s）
 *   TEST_NO_RETRY=1 node test/all.mjs     # 关掉复跑（CI 想严格时用）
 *   node test/all.mjs --strict            # 跑测期间往真实仓库写文件也算失败（收工/CI 用）
 *
 * 三态而不是两态（2026-11-16 改）：
 *   - ✓ 通过
 *   - ⟳ 首次红 / 单跑绿 —— **假红**。这台机器上每条测试都会 spawn 真 AI 子进程，
 *     负载一高就撞 agents/*.mjs 的内部超时，报出来的红跟代码无关。
 *     以前这种红直接算失败，一天里能出现两三次；结果是「真失败」被淹在噪音里，
 *     人开始习惯性无视红色 —— 比测试少更危险。
 *   - ✗ 两次都红 —— 才算真失败，退出码 1。
 * 复跑是**单独**跑的（不与其它测试并发），所以它复现的就是「同一份代码、更小的负载」；
 * 复跑绿说明红来自环境抖动，不是断言。
 *
 * 并行（2026-11-30 改）：
 *   原来全串行 + 单测 600 秒上限，实测跑不完 —— 一个通道掉线就逐个干等到超时，
 *   21 个有界文件就吃掉两分钟，全量直接被人 kill 掉。现在：
 *   - 默认 4 路并发（TEST_PARALLEL 可调）。抢 GUI/窗口/鼠标的测试走**独占队列**串行跑，
 *     不和别人抢窗口。
 *   - 单测上限默认 90 秒（TEST_TIMEOUT_MS 可调）。把「等死」从 600s 压到 90s。
 *   - 红的仍然串行复跑一次 —— 并行带来的假红由这层兜住，三态语义不变。
 *
 * 其它取舍：
 *   - **独立子进程 + 超时**。某个测试挂死不能拖垮整批。
 *   - 红的时候要能分清**超时**与**断言失败**：超时是 ETIMEDOUT 或输出里出现超时字样。
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SELF = path.basename(fileURLToPath(import.meta.url));
const TIMEOUT_MS = Number(process.env.TEST_TIMEOUT_MS || 90000) || 90000;
// 单测上限是「防挂死」的墙，不是「性能评分」。有些测试天生慢（要跑整条闸门、或含一次
// 90s 的静态墙），用一把 90s 的尺子量它们只会制造假红 —— 2026-12-01 实测：
// score_rubric 单跑 72s，4 路并行下越过 90s 被打死，复跑又绿。
const SLOW_MS = {
  'fixedqueue_judge.test.mjs': 240000,
  'mockutils_judge.test.mjs': 300000,
  'snapshot_judge.test.mjs': 300000,
  'readable_judge.test.mjs': 300000,
  'errors_judge.test.mjs': 300000,
  'decorator_judge.test.mjs': 300000,
  'nanoid_judge.test.mjs': 300000,
  'date_judge.test.mjs': 300000,
  'socks5_judge.test.mjs': 240000, 'dlv_judge.test.mjs': 120000,
  'decompress_judge.test.mjs': 240000,
  'response_judge.test.mjs': 240000,
  'regress_auto.test.mjs': 400000, 'score_rubric.test.mjs': 240000, 'fanout_hetero.test.mjs': 300000, 'go_outcome.test.mjs': 150000, 'timers_harness.test.mjs': 240000, 'regress_live.test.mjs': 300000 };

const argv = process.argv.slice(2);
const pick = (flag, dflt) => {
  const i = argv.indexOf(flag);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const only = pick('--only', '');
const dirArg = pick('--dir', '');
const DIR = dirArg ? path.resolve(dirArg) : HERE;
const quiet = argv.includes('--quiet');
// --strict：CI / 收工用。缺语料的测试不再跳过，直接算失败。
const strict = argv.includes('--strict') || process.env.ATWO_TEST_STRICT === '1';
const forceSerial = argv.includes('--serial');
const PARALLEL = forceSerial ? 1 : Math.max(1, Number(process.env.TEST_PARALLEL || 4) || 4);
// 抢 GUI 窗口 / 鼠标 / 单例锁的测试：必须独占跑，否则并行会互相把对方点掉。
const EXCLUSIVE_RE = /regress_seamhint|regress_todo|regress_auto|trae|workbuddy|doubao|gui|browser|desktop|ocr|e2e|screenshot|timers_harness|regress_live|date_judge|nanoid_judge|decorator_judge|errors_judge|readable_judge|snapshot_judge|mockutils_judge|fixedqueue_judge|socks5_judge|dlv_judge|decompress_judge|response_judge/i;

// 复跑只允许在最外两层发生（最外层跑测器 + 它 spawn 的直接子进程），再深就直接算红，
// 防止「测试里再跑一次全量」这种结构无限套下去。
const DEPTH = Number(process.env.TEST_ALL_DEPTH || 0) || 0;
const noRetry = process.env.TEST_NO_RETRY === '1' || DEPTH >= 2;

const files = fs
  .readdirSync(DIR)
  .filter((f) => f.endsWith('.mjs'))
  .filter((f) => (DIR === HERE ? f !== SELF : true))
  .filter((f) => (only ? f.includes(only) : true))
  .sort();

if (!files.length) {
  console.log('没有匹配的测试文件' + (only ? '（--only ' + only + '）' : '') + '：' + DIR);
  process.exit(2);
}

// 干净 clone（GitHub / CI）里不存在的东西：部分测试要拿真实第三方源码当反例语料。
// 缺语料只能报「没验」—— 报「通过」是撒谎，报「失败」会让三十条红常驻，
// 人就开始习惯性无视红色（和 2026-11-16 引入「假红」三态是同一个理由）。
// 想在 CI 里严格：--strict 或 ATWO_TEST_STRICT=1，同时把语料带进 _external/。
const hasExternal = fs.existsSync(path.join(ROOT, '_external'));
// 有没有「正在做的任务」：go 在没有任务记录的机器上拒绝派活（exit 3），
// 这不是 bug，是 2026-11 定的「没有任务记录就不派活」。干净 clone 上就是没任务。
const hasActiveTask = () => {
  const dir = path.join(ROOT, '.atw', 'tasks');
  let list = [];
  try { list = fs.readdirSync(dir); } catch { return false; }
  return list.some((d) => {
    const p = path.join(dir, d, 'task.json');
    if (!fs.existsSync(p)) return false;
    try { return !/^(done|closed|archiv)/i.test(String(JSON.parse(fs.readFileSync(p, 'utf8')).status || '')); } catch { return false; }
  });
};
const EXT_WHY = '缺外部语料 _external/（要真第三方源码当反例）';
const PREREQ = [
  // 引用了第三方源码语料的，一律算「没验」（语料在 .gitignore 里，clone 下来没有）
  { why: EXT_WHY, missing: (f, src) => !hasExternal && src.includes('_external') },
  // 名字就说明它整条链都在量第三方源码的（反例语料 + 判官尺子），即便补丁里没出现字面量
  { why: EXT_WHY, missing: (f) => !hasExternal && /(_drive|_judge|_harness)\.test\.mjs$/.test(f) },
  // 外壳调 exp/ 里那两个筛矿/判官闸的：它们自己会去 _external 读第三方源码
  { why: EXT_WHY, missing: (f, src) => !hasExternal && (src.includes('judge-lint') || src.includes('mine-screen')) },
  // go 的产物优先回归：要有一个进行中的任务才跑得起来
  { why: '缺进行中的任务（没有任务记录时 atwo go 拒绝派活，这是故意的）', missing: (f) => f === 'go_outcome.test.mjs' && !hasActiveTask() },
  // 2026-12-07：exp/gaps-check 与 exp/h1-drive-value 读的是运行时账本（memory/*.jsonl 全在 .gitignore），
  // 干净 clone 里一条都没有 → 它们会拿缺省值断言「五大缺口全成立」，红得没有意义。
  // 这不是「测错了」，是「前提不在」——按三态报没验，不冒充通过也不冒充失败。
  { why: '缺运行时账本 memory/*.jsonl（干净 clone 里不入库）', missing: (f) => (f === 'gaps_check.test.mjs' || f === 'h1_drive_value.test.mjs') && !fs.existsSync(path.join(ROOT, 'memory', 'cost.jsonl')) },
];
const unverified = [];
for (const f of files) {
  if (strict) break;
  const src = fs.readFileSync(path.join(DIR, f), 'utf8');
  const hit = PREREQ.find((p) => p.missing(f, src));
  if (hit) unverified.push({ f, why: hit.why });
}
const unvSet = new Set(unverified.map((u) => u.f));
const runnable = files.filter((f) => !unvSet.has(f));

const exclusive = runnable.filter((f) => EXCLUSIVE_RE.test(f));
const pool = runnable.filter((f) => !EXCLUSIVE_RE.test(f));

console.log('跑 ' + files.length + ' 个测试文件'
  + (only ? '（--only ' + only + '）' : '')
  + (noRetry ? '（不复跑）' : '')
  + ' · ' + PARALLEL + ' 路并行'
  + (exclusive.length ? ' · ' + exclusive.length + ' 个独占串行' : '')
  + ' · 单测上限 ' + (TIMEOUT_MS / 1000) + 's'
  + (() => { const n = files.filter((f) => SLOW_MS[f]).length; return n ? '（' + n + ' 条放宽到 150–300s）' : ''; })());

// 真超时信号（子进程被打死 或 自己打出来的 ETIMEDOUT / timed out）
const HARD_TIMEOUT = /ETIMEDOUT|timed out|timed-out/i;
// 只是「提到超时」——测试正文里出现这两个字很正常，不能据此判它超时（曾被自己的断言带偏）
const SOFT_TIMEOUT = /超时|timeout/i;

const timeoutFor = (f) => SLOW_MS[f] || TIMEOUT_MS;

function runOnce(f) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let out = '';
    let killed = false;
    let settled = false;
    const child = spawn(process.execPath, [path.join(DIR, f)], {
      cwd: ROOT,
      // 子测试里有的会 spawn 自己的子进程（GUI/agent），继承环境但不要 stdin
      stdio: ['ignore', 'pipe', 'pipe'],
      // ATWO_COST=0：测试里的注入 ask 是假通道，跑一次全量就会往真账本写几百条假调用。
      // 记账是给主路径用的，测试不该动钱账（2026-11-21 实测污染 204 条）。
      // ATWO_REPUTATION_PATH：同一个道理，通道信誉账本也不能被测试写。
      // 2026-12-03 查到 .atw/reputation.jsonl 里 273 行有 178 行是 test/fanout_review_lane.test.mjs
      // 写的（它造临时产物目录，但 fanout 内部调 recordFanout 用的是 process.cwd()），
      // 结果把真实通道 codebuddy 的 streak 刷到 3+，fanout 按账本把它削路。
      // 每个测试给一个独立临时文件，怎么写都碰不到仓库根的那份。
      env: {
        ...process.env,
        TEST_ALL_DEPTH: String(DEPTH + 1),
        ATWO_COST: '0',
        // 每个测试文件一个账本：只带 pid+DEPTH 时，同一层的多个文件会共用一个文件，
        // 并行时互相把计数写花（2026-12-03 实测 reputation.test.mjs 期望 2 读到 6）。
        ATWO_REPUTATION_PATH: path.join(os.tmpdir(), 'atwo-rep-test-' + process.pid + '-' + DEPTH + '-' + f.replace(/[^A-Za-z0-9]/g, '_') + '.jsonl'),
      },
      windowsHide: true,
    });
    const timer = setTimeout(() => {
      killed = true;
      try { child.kill('SIGKILL'); } catch { /* 已经退出 */ }
    }, timeoutFor(f));
    const done = (code, err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const ms = Date.now() - t0;
      const ok = !killed && !err && code === 0;
      const kind = ok ? 'ok'
        : (killed || (err && err.code === 'ETIMEDOUT') || HARD_TIMEOUT.test(out) ? 'timeout'
          : (SOFT_TIMEOUT.test(out) ? 'timeout-suspect' : 'assert'));
      resolve({ f, ok, ms, timedOut: killed, code, out, kind });
    };
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('error', (e) => done(null, e));
    child.on('close', (code) => done(code, null));
  });
}

// 跑测前后的工作区快照：测试写到真实仓库里 = 污染。
// 判据是**新增**（跑完多出来的路径），不是差异总量 —— 别人同时在改工作区不会冤枉测试。
function gitSnapshot() {
  const r = spawnSync('git', ['status', '--porcelain', '-z'], { cwd: ROOT, encoding: 'utf8' });
  if (r.status !== 0) return null;
  const map = new Map();
  for (const item of String(r.stdout || '').split('\0')) {
    if (item.length > 3) map.set(item.slice(3), item.slice(0, 2));
  }
  return map;
}

const snapBefore = gitSnapshot();
const t = (ms) => (ms / 1000).toFixed(1) + 's';
const startedAll = Date.now();
const passed = [];
const flaky = [];
const failed = [];
const results = new Map();

// 并行池：PARALLEL 个 worker 抢同一条队列
let cursor = 0;
const workers = Array.from({ length: Math.min(PARALLEL, pool.length) }, async () => {
  while (cursor < pool.length) {
    const f = pool[cursor++];
    const r = await runOnce(f);
    results.set(f, r);
    // 一行一条，带上文件名：并行时只打时间的话，读者根本不知道哪个测完了、哪个在拖。
    if (!quiet) process.stdout.write((r.ok ? '✓ ' : (r.kind === 'timeout' ? '⌛ ' : '✗ ')) + f + '  ' + t(r.ms) + '\n');
  }
});
await Promise.all(workers);

// 独占队列：串行，跑完一个再下一个
for (const f of exclusive) {
  const r = await runOnce(f);
  results.set(f, r);
  if (!quiet) process.stdout.write((r.ok ? '✓ ' : '✗ ') + f + '  ' + t(r.ms) + '（独占）\n');
}

// 结算：按文件名顺序，保三态语义 + 红的串行复跑
for (const f of files) {
  const first = results.get(f);
  if (!first) continue;
  if (first.ok) { passed.push(first); continue; }
  let verdict = first;
  let retried = false;
  if (!noRetry) {
    verdict = await runOnce(f);
    retried = true;
  }
  if (verdict.ok) {
    flaky.push({ ...first, retryMs: verdict.ms });
    console.log('  ⟳ ' + f + '  ' + t(first.ms) + ' 首红 → 单跑 ' + t(verdict.ms) + ' 绿（假红：' + first.kind + '）');
  } else {
    failed.push({ ...verdict, firstKind: first.kind, firstMs: first.ms, retried });
    console.log('  ✗ ' + f + '  ' + t(verdict.ms)
      + (verdict.timedOut ? '（超时 ' + TIMEOUT_MS + 'ms）' : '（退出码 ' + verdict.code + '）')
      + (retried ? ' · 复跑仍红' : ''));
  }
}

const totalS = ((Date.now() - startedAll) / 1000).toFixed(1);
const slow = [...results.values()].filter((r) => r.ms > TIMEOUT_MS * 0.8).sort((a, b) => b.ms - a.ms);

if (slow.length && !quiet) {
  console.log('\n──── 接近单测上限（下次别再往上顶，先看它是不是在等一个掉线的通道）────');
  for (const x of slow) console.log('  ⏱ ' + x.f + '  ' + t(x.ms) + ' / 上限 ' + t(TIMEOUT_MS));
}

if (flaky.length) {
  console.log('\n──── 假红（首跑红、单跑绿；不算失败，但要看见）────');
  for (const x of flaky) {
    const tail = x.out.trim().split(/\r?\n/).slice(-3).join(' / ');
    console.log('  ⟳ ' + x.f + ' —— ' + x.kind + (tail ? '：' + tail.slice(0, 200) : ''));
  }
}

if (failed.length) {
  console.log('\n──── 失败明细 ────');
  for (const x of failed) {
    console.log('\n✗ ' + x.f + '（' + x.kind + (x.firstKind && x.firstKind !== x.kind ? '，首跑 ' + x.firstKind : '') + '）');
    // 只打尾巴：测试的失败原因通常在最后几行，前面全是 ✓ 噪音
    const tail = x.out.trim().split(/\r?\n/).slice(-12).join('\n');
    console.log(tail || '（没有输出）');
  }
}

const snapAfter = gitSnapshot();
const polluted = [];
const touched = [];
if (snapBefore && snapAfter) {
  for (const [file, st] of snapAfter) {
    if (!snapBefore.has(file)) polluted.push(file);
    else if (snapBefore.get(file) !== st) touched.push(file);
  }
}
if (polluted.length) {
  console.log('\n──── 工作区污染（跑测期间新出现；测试该写到临时目录/被忽略路径）────');
  for (const x of polluted.slice(0, 20)) console.log('  + ' + x);
  if (polluted.length > 20) console.log('  … 另有 ' + (polluted.length - 20) + ' 条');
  if (strict) console.log('  （--strict：算失败）');
}
if (touched.length) {
  console.log('\n──── 跑测期间被改动的已跟踪文件（不判失败，请 git diff 确认是谁改的）────');
  for (const x of touched.slice(0, 20)) console.log('  ~ ' + x);
}
if (unverified.length) {
  console.log('\n──── 没验（缺前提，不算通过也不算失败）────');
  console.log('  ' + unverified[0].why);
  for (const x of unverified.slice(0, 12)) console.log('  – ' + x.f);
  if (unverified.length > 12) console.log('  … 另有 ' + (unverified.length - 12) + ' 条');
  console.log('  想跑它们：把语料放进 _external/（.gitignore 里刻意不入库）');
}
const head = failed.length || (strict && polluted.length) ? '✗ ' : '✓ ';
const flakyNote = flaky.length ? ' · 假红 ' + flaky.length + '（复跑已绿）' : '';
const dirtyNote = polluted.length ? ' · 污染 ' + polluted.length + (strict ? '（算失败）' : '（仅报告）') : '';
const unvNote = unverified.length ? ' · 没验 ' + unverified.length + '（缺语料）' : '';
console.log('\n' + head + '通过 ' + (passed.length + flaky.length) + ' / ' + runnable.length + unvNote + flakyNote + dirtyNote + ' · 用时 ' + totalS + 's');
process.exit(failed.length || (strict && polluted.length) ? 1 : 0);
