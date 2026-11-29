// test/external_truth.test.mjs —— A4/J1 P0：外部真值导线 + 每天提交配额。
// 测三件：配额算得对、满了要拒、套件红了要如实记成 FAIL（不许把「跑不动」记成「不过」）。
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as X from '../lib/external-truth.mjs';

let n = 0;
const ok = (m) => { n++; console.log('  ok ' + n + ' · ' + m); };

function sandbox(files = {}) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-ext-'));
  fs.mkdirSync(path.join(d, 'authority'), { recursive: true });
  fs.mkdirSync(path.join(d, 'test'), { recursive: true });
  fs.writeFileSync(path.join(d, 'authority/grants.json'), JSON.stringify({ contract: 'atwo-grants/1', owner: 'YG', external: { submitPerDay: 2 } }), 'utf8');
  for (const [rel, body] of Object.entries(files)) fs.writeFileSync(path.join(d, rel), body, 'utf8');
  return d;
}

// 一、配额：同一天两条算满，跨天重置
{
  const rows = [
    { day: '2026-11-29', verdict: 'PASS' },
    { day: '2026-11-29', verdict: 'FAIL' },
    { day: '2026-11-28', verdict: 'PASS' },
  ];
  const q = X.quotaOf(rows, { day: '2026-11-29', perDay: 2 });
  assert.deepEqual([q.used, q.left, q.perDay], [2, 0, 2]);
  const q2 = X.quotaOf(rows, { day: '2026-11-30', perDay: 2 });
  assert.deepEqual([q2.used, q2.left], [0, 2]);
  ok('配额按本地日期分桶，跨天重置');
}

// 二、配额读配置；配置坏了退回缺省 2（记账不能因为配置坏就停）
{
  const d = sandbox();
  assert.equal(X.perDay(d), 2);
  fs.writeFileSync(path.join(d, 'authority/grants.json'), '{ 坏的', 'utf8');
  assert.equal(X.perDay(d), X.PER_DAY_DEFAULT);
  fs.rmSync(d, { recursive: true, force: true });
  ok('perDay 从 grants 读，读不到用缺省');
}

// 三、配额用光 → 判不了（judgeable:false，exit 4），且不跑测试
{
  const d = sandbox({ 'test/a.test.mjs': 'process.exit(1);\n' });
  const led = path.join(d, X.LEDGER_REL);
  fs.mkdirSync(path.dirname(led), { recursive: true });
  fs.writeFileSync(led, JSON.stringify({ day: X.todayLocal(), verdict: 'PASS' }) + '\n' + JSON.stringify({ day: X.todayLocal(), verdict: 'PASS' }) + '\n', 'utf8');
  const r = X.runExternal(d, { suite: ['test/a.test.mjs'] });
  assert.equal(r.judgeable, false);
  assert.equal(r.exit, 4);
  assert.equal(r.files.length, 0, '配额没了不许还去跑测试');
  assert.match(r.why, /配额/);
  fs.rmSync(d, { recursive: true, force: true });
  ok('配额用光 → 判不了，不白跑测试');
}

// 四、套件缺文件 → 判不了（不能把「尺子没了」当成「判它不过」）
{
  const d = sandbox();
  const r = X.runExternal(d, { suite: ['test/nope.test.mjs'] });
  assert.equal(r.judgeable, false);
  assert.match(r.why, /缺文件/);
  fs.rmSync(d, { recursive: true, force: true });
  ok('尺子缺文件 → 判不了，不当成不过');
}

// 五、真跑：绿 → PASS 且记账；红 → FAIL 且记账（配额各占一次，第二次就满了）
{
  const d = sandbox({
    'test/green.test.mjs': 'console.log("ok");\n',
    'test/red.test.mjs': 'throw new Error("故意红");\n',
  });
  const r1 = X.runExternal(d, { suite: ['test/green.test.mjs'] });
  assert.equal(r1.judgeable, true);
  assert.equal(r1.verdict, 'PASS');
  assert.equal(r1.pass, 1);
  assert.equal(r1.quota.left, 1);
  const r2 = X.runExternal(d, { suite: ['test/red.test.mjs'] });
  assert.equal(r2.judgeable, true);
  assert.equal(r2.verdict, 'FAIL');
  assert.equal(r2.exit, 4);
  assert.equal(r2.quota.left, 0);
  const led = fs.readFileSync(path.join(d, X.LEDGER_REL), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(led.length, 2);
  assert.deepEqual(led.map((x) => x.verdict), ['PASS', 'FAIL']);
  assert.equal(led[1].contract, X.CONTRACT);
  const r3 = X.runExternal(d, { suite: ['test/green.test.mjs'] });
  assert.equal(r3.judgeable, false, '用满两轮后第三轮必须判不了');
  fs.rmSync(d, { recursive: true, force: true });
  ok('真跑两轮：绿记 PASS、红记 FAIL、第三轮被配额拒');
}

// 六、show 是判死仪表盘：8 天窗口 + 满额天数
{
  const d = sandbox();
  const led = path.join(d, X.LEDGER_REL);
  fs.mkdirSync(path.dirname(led), { recursive: true });
  const today = X.todayLocal();
  const yest = X.todayLocal(new Date(Date.now() - 86400000));
  fs.writeFileSync(led, [
    JSON.stringify({ day: today, verdict: 'PASS' }),
    JSON.stringify({ day: today, verdict: 'PASS' }),
    JSON.stringify({ day: yest, verdict: 'PASS' }),
  ].join('\n') + '\n', 'utf8');
  const s = X.formatShow(d);
  assert.equal(s.days.length, 8);
  assert.equal(s.full, 1, '只有今天算「用满」');
  assert.equal(s.anyUse, 2);
  assert.match(s.text, /判死标准/);
  fs.rmSync(d, { recursive: true, force: true });
  ok('show 给出 8 天窗口与被用满的天数');
}

console.log('external_truth 全部通过（' + n + ' 组）');
