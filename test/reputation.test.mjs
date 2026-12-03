// test/reputation.test.mjs —— 通道账本（欠账 G1/G2/G3）的判据。
// 这些用例只测「账本说的话和事实一致」，不测提示词质量。
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { recordFanout, readLedger, aggregate, tailStreak, penalizedLanes, pick, hasCitation, formatList, formatShow, formatPick } from '../lib/reputation.mjs';

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-rep-')); }
let n = 0;
const ok = (m) => { n++; console.log('  ok ' + n + ' · ' + m); };

// 一、写一行：lane / 判定 / 反例原文 / 有没有可核引用，全都要落下来
{
  const cwd = tmp();
  const r = recordFanout(cwd, {
    dir: path.join(cwd, '.atw/fanout/20260101-000001'),
    task: '说清 lib/gate.mjs 负责什么',
    children: [{ id: 'child-1', lane: 'ollama', evidence: '见 lib/gate.mjs:15', elapsedMs: 1200 }, { id: 'child-2', lane: 'codebuddy', evidence: '', elapsedMs: 900 }],
    reviews: [{ id: 'child-1', verdict: 'REVISE', reason: 'lib/gate.mjs:15 是注释，不是函数定义' }, { id: 'child-2', verdict: 'PASS', reason: '答得对' }],
    summary: { state: 'REVISE' },
    meta: { reviewLane: 'ollama' },
  });
  assert.equal(r.written, 2);
  const led = readLedger(cwd);
  assert.equal(led.rows.length, 2);
  const o = led.rows.find((x) => x.lane === 'ollama');
  assert.equal(o.verdict, 'REVISE');
  assert.match(o.why, /lib\/gate\.mjs:15/);
  assert.equal(o.cited, true, 'why 里有 文件:行 就该判 cited');
  assert.equal(o.adopted, false, '整批 state 不是 PASS 时，单路 PASS 也不算被采用');
  assert.equal(led.rows.find((x) => x.lane === 'codebuddy').adopted, false);
  ok('一票一条记录：反例原文、可核引用、采用与否都落盘');
}

// 二、没给票不等于判重做：unreviewed 不进重做率的分母
{
  const cwd = tmp();
  recordFanout(cwd, {
    dir: path.join(cwd, '.atw/fanout/20260101-000002'),
    task: 't',
    children: [{ id: 'a', lane: 'trae' }, { id: 'b', lane: 'trae' }, { id: 'c', lane: 'trae' }],
    reviews: [{ id: 'a', verdict: 'PASS', reason: 'x' }, { id: 'b', verdict: 'none', noVote: true, reason: '父会话没有对这条给票' }, { id: 'c', verdict: 'none', noVote: true }],
    summary: { state: 'PASS' },
  });
  const a = aggregate(readLedger(cwd).rows).find((x) => x.lane === 'trae');
  assert.equal(a.n, 3);
  assert.equal(a.unreviewed, 2);
  assert.equal(a.revise, 0);
  assert.equal(a.reviseRate, 0, '分母只该是 1 票（过了），重做率 0');
  assert.equal(a.adopted, 1, 'PASS 且整批 PASS = 被采用 1 次');
  ok('没给票单独一列，重做率分母只算有票的');
}

// 三、样本不够时 pick 必须认怂
{
  const cwd = tmp();
  recordFanout(cwd, { dir: path.join(cwd, '.atw/fanout/x'), task: 't', children: [{ id: 'a', lane: 'ollama' }], reviews: [{ id: 'a', verdict: 'PASS', reason: 'ok' }], summary: { state: 'PASS' } });
  const p = pick(readLedger(cwd).rows);
  assert.equal(p.lane, null);
  assert.match(p.why, /够 3 票|账本/);
  assert.match(formatPick(p), /没数据，别信我/);
  ok('1 票不足以推荐：明说「没数据，别信我」');
}

// 四、够 3 票才推荐，且推荐的是重做率最低的那条
{
  const cwd = tmp();
  for (let i = 0; i < 3; i++) {
    recordFanout(cwd, { dir: path.join(cwd, '.atw/fanout/y' + i), task: 't', children: [{ id: 'a', lane: 'ollama' }, { id: 'b', lane: 'codebuddy' }], reviews: [{ id: 'a', verdict: 'REVISE', reason: 'lib/x.mjs:' + i + ' 没有这一行' }, { id: 'b', verdict: 'PASS', reason: 'ok' }], summary: { state: 'REVISE' } });
  }
  const p = pick(readLedger(cwd).rows);
  assert.equal(p.lane, 'codebuddy');
  assert.match(p.why, /0%/, 'codebuddy 三票全过，重做率 0%');
  ok('3 票起才推荐，推重做率最低的那条');
}

// 五、连续三次重做 → 进削路名单；一次通过 → 解除
{
  const cwd = tmp();
  for (let i = 0; i < 3; i++) {
    recordFanout(cwd, { dir: path.join(cwd, '.atw/fanout/z' + i), task: 't', children: [{ id: 'a', lane: 'workbuddy' }], reviews: [{ id: 'a', verdict: 'REVISE', reason: 'r' + i }], summary: { state: 'REVISE' } });
  }
  let rows = readLedger(cwd).rows;
  assert.equal(tailStreak(rows, 'workbuddy'), 3);
  assert.ok(penalizedLanes(rows).has('workbuddy'), '3 连败该进削路名单');
  recordFanout(cwd, { dir: path.join(cwd, '.atw/fanout/z9'), task: 't', children: [{ id: 'a', lane: 'workbuddy' }], reviews: [{ id: 'a', verdict: 'PASS', reason: 'ok' }], summary: { state: 'PASS' } });
  rows = readLedger(cwd).rows;
  assert.equal(tailStreak(rows, 'workbuddy'), 0, '一次通过立刻解除');
  assert.equal(penalizedLanes(rows).has('workbuddy'), false);
  ok('三连败削路，一次通过解除');
}

// 六、没给票的那几次既不加也不解除连续计数
{
  const cwd = tmp();
  recordFanout(cwd, { dir: path.join(cwd, '.atw/fanout/w1'), task: 't', children: [{ id: 'a', lane: 'doubao' }], reviews: [{ id: 'a', verdict: 'REVISE', reason: 'r' }], summary: { state: 'REVISE' } });
  recordFanout(cwd, { dir: path.join(cwd, '.atw/fanout/w2'), task: 't', children: [{ id: 'a', lane: 'doubao' }], reviews: [{ id: 'a', verdict: 'none', noVote: true }], summary: { state: 'unreviewed' } });
  assert.equal(tailStreak(readLedger(cwd).rows, 'doubao'), 1, '没人判的那次不算通过，也不算再败');
  ok('没票的中间票不加也不解除');
}

// 七、坏行只计数，不假装读到；也不能把别的契约的行当自己的
{
  const cwd = tmp();
  const p = process.env.ATWO_REPUTATION_PATH || path.join(cwd, '.atw/reputation.jsonl'); // 全量跑会用环境变量把账本挪走
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, '{"contract":"other/1","lane":"x"}\nnot json\n' + JSON.stringify({ contract: 'atwo-reputation/1', lane: 'ok', verdict: 'PASS', at: '2026-01-01T00:00:00Z' }) + '\n');
  const led = readLedger(cwd);
  assert.equal(led.rows.length, 1);
  assert.equal(led.bad, 2);
  assert.match(formatList(aggregate(led.rows), { bad: led.bad }), /坏行 2/);
  ok('坏行计数不静默；别的契约的行不算自己的');
}

// 八、可核引用的判据不能太松：只写行号不算，「我觉得」不算
{
  assert.equal(hasCitation('lib/gate.mjs:15 是注释'), true);
  assert.equal(hasCitation('第 15 行是注释'), false, '只写「第 15 行」不足以复核，缺文件名');
  assert.equal(hasCitation('我觉得这段写得不好'), false);
  ok('引文判据：必须有 文件:行');
}

// 九、show 要给出能对上的犯错指纹，不能只说比率
{
  const cwd = tmp();
  recordFanout(cwd, { dir: path.join(cwd, '.atw/fanout/s1'), task: 't', children: [{ id: 'a', lane: 'trae', evidence: 'q' }], reviews: [{ id: 'a', verdict: 'REVISE', reason: 'lib/check.mjs:88 那行不存在' }], summary: { state: 'REVISE' } });
  const led = readLedger(cwd);
  const out = formatShow(aggregate(led.rows), led.rows, 'trae');
  assert.match(out, /lib\/check\.mjs:88/, 'show 必须带原文片段');
  assert.match(out, /无引用|有引用/);
  ok('show 带犯错指纹原文');
}

// 10) 削路只在「削完之后还剩至少一路」时生效：单通道被标黑时照派，但必须留话说清原因
//     （2026-11-29 实测的坑：第一版把削路写在 runFanout 外层，判 opts.jobs —— 那个变量永远
//     是 undefined，规则一次都没生效过；dry-run 也看不出来，因为路数是 CLI 自己算的。）
{
  const { runFanout } = await import('../lib/fanout-run.mjs');
  const ROOT = path.resolve(import.meta.dirname, '..');
  // 用独立账本：全量跑是 4 路并行，共享 .atw/reputation.jsonl 会被别的测试写花。
  const tmpRep = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rep-')), 'reputation.jsonl');
  process.env.ATWO_REPUTATION_PATH = tmpRep;
  const fake = async () => ({ text: 'child-1 PASS 好', lane: 'injected' });
  const ledgerPath = process.env.ATWO_REPUTATION_PATH || path.join(ROOT, '.atw', 'reputation.jsonl');
  const before = fs.existsSync(ledgerPath) ? fs.readFileSync(ledgerPath, 'utf8') : '';
  const res = await runFanout({ task: '说一句', parts: 2, lanes: 'ollama', ask: fake, reviewLane: 'injected', reviewAsk: fake, cwd: ROOT, noPreGate: true });
  assert.equal(res.children.length, 2, '单通道被标黑也必须照派两路（削掉就是 0 路）');
  // penalty 只在「账本确实要削」时才会带 dropped；共享账本被别的测试/真跑写过时它会是 null，
  // 判据要的是「没有东西被削掉」，不是「对象一定存在」。
  assert.deepEqual((res.penalty && res.penalty.dropped) || [], [], '没削就不许报「削了」');
  // 没真削就不许声称「减少路数」——2026-11-29 实测：旧写法在 dropped 为空时照样吐出
  //「按账本减少路数： 连续 3 次被判重做」，读起来像少派了一路，实际一路没少。
  assert.ok(!/按账本减少路数/.test(String(res.penalty && res.penalty.note)), '没削就不许说削了：' + JSON.stringify(res.penalty));
  fs.writeFileSync(ledgerPath, before);
  ok('没真削就不许说削了（单通道被标黑时照派）');
}

console.log('\nreputation 全部通过（' + n + ' 组）');
