// test/public_api.test.mjs —— 可编程入口（m05118 ①）。
// 测四件：审计的三值真能分开「过了 / 不过 / 判不了」；读真产物不自己改票；置信度只报档位不冒充对错；
// 以及 API 与 checkCite 对同一句引用给同一个答案（两套判定漂移比判错更糟）。
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as API from '../lib/public-api.mjs';
import { checkCite } from '../lib/cite-check.mjs';

let n = 0;
const ok = (m) => { n++; console.log('  ok ' + n + ' · ' + m); };

function sandbox(files = {}) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-api-'));
  for (const [rel, body] of Object.entries(files)) {
    const abs = path.join(d, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, body, 'utf8');
  }
  return d;
}

// 一、auditText：五种情况各归哪一档
{
  const d = sandbox({ 'lib/a.mjs': 'x\ny\nz\n' });
  const pass = API.auditText({ text: '见 lib/a.mjs:2 那行', cwd: d });
  assert.equal(pass.grade, API.GRADE.pass);
  assert.equal(pass.ok, true);
  assert.deepEqual(pass.counts, { total: 1, landed: 1, missing: 0, outOfRange: 0, noLine: 0 });

  const over = API.auditText({ text: '见 lib/a.mjs:99 那行', cwd: d });
  assert.equal(over.grade, API.GRADE.fail);
  assert.equal(over.counts.outOfRange, 1);

  const ghost = API.auditText({ text: '见 lib/ghost.mjs:9 那句', cwd: d });
  assert.equal(ghost.grade, API.GRADE.fail);
  assert.equal(ghost.counts.missing, 1);

  const silent = API.auditText({ text: '这段说得挺对的', cwd: d });
  assert.equal(silent.grade, API.GRADE.unsure);
  assert.equal(silent.counts.total, 0);

  const bare = API.auditText({ text: '见 lib/a.mjs 里那条规则', cwd: d });
  assert.equal(bare.grade, API.GRADE.unsure);
  assert.equal(bare.counts.noLine, 1);

  ok('auditText 五种情况各归其档：落地→过 / 行号超长→不过 / 文件不在→不过 / 没引用→判不了 / 只给文件→判不了');
}

// 二、readCitations：反斜杠路径、去重、行号可有可无
{
  const c = API.readCitations('C:' + String.fromCharCode(92) + 'repo' + String.fromCharCode(92) + 'lib' + String.fromCharCode(92) + 'a.mjs:7 和 lib/a.mjs:7 还有 README.md');
  const files = c.map((x) => x.file);
  assert.ok(files.includes('repo/lib/a.mjs'), '反斜杠要归一成 / 并去掉盘符: ' + JSON.stringify(files));
  assert.equal(c.filter((x) => x.file === 'repo/lib/a.mjs' || x.file === 'lib/a.mjs').length, 2, '重复引用只留一条');
  const readme = c.find((x) => x.file === 'README.md');
  assert.equal(readme.line, 0);
  ok('readCitations 归一化盘符反斜杠、按「文件:行」去重、只给文件名时 line=0');
}

// 三、inspectVerdict：读真产物，不改票
{
  const d = sandbox({
    'VERDICT.json': JSON.stringify({
      contract: 'atwo-verdict/1',
      task: '读 lib/a.mjs 说清它负责什么',
      state: 'REVISE',
      at: '2026-12-03T00:00:00Z',
      counts: { PASS: 0, REVISE: 1, unreviewed: 1 },
      reviewLane: 'qoder',
      reproducible: true,
      units: [{ id: 'child-1', verdict: 'REVISE' }, { id: 'child-2', verdict: 'unreviewed' }],
    }),
  });
  const v = API.inspectVerdict(d);
  assert.equal(v.state, 'REVISE');
  assert.deepEqual(v.counts, { PASS: 0, REVISE: 1, unreviewed: 1 });
  assert.equal(v.votes, 1, '只有 PASS+REVISE 算票');
  assert.equal(v.tier, 'verifiable');
  assert.equal(v.reviewLane, 'qoder');
  assert.deepEqual(v.unjudged, ['child-2']);

  const none = sandbox({ 'VERDICT.json': JSON.stringify({ state: 'unreviewed', counts: { PASS: 0, REVISE: 0, unreviewed: 2 }, units: [] }) });
  const v2 = API.inspectVerdict(none);
  assert.equal(v2.votes, 0);
  assert.notEqual(v2.tier, 'verifiable', '一张票都没有的时候不许算 verifiable');
  ok('inspectVerdict 读真产物：票数只数 PASS+REVISE，unreviewed 记进 unjudged，零票不给 verifiable');
}

// 四、verdictOfConfidence：只报档位，不冒充对错；单源不能自证
{
  const hi = API.verdictOfConfidence([2.9, 3.1, 3.0], { expected: 3 });
  assert.equal(hi.verdictName, 'high');
  assert.ok(hi.confidence > 0.9);

  const lone = API.verdictOfConfidence([0.0], { expected: 3 });
  assert.equal(lone.agreement, 0, '一个来源不能自证');
  assert.equal(lone.verdictName, 'low', '档位名必须是 high/mid/low，不能叫 pass/fail —— 它判的是够不够下结论');

  const names = new Set([hi.verdictName, lone.verdictName]);
  assert.deepEqual([...names].sort(), ['high', 'low']);
  ok('verdictOfConfidence 档位名是 high/mid/low（不是 pass/fail），单源 agreement 归零');
}

// 五、两套判定不许漂移：API 与 checkCite 对同一句给同一个答案
{
  const d = sandbox({ 'lib/b.mjs': '1\n2\n' });
  const cases = ['lib/b.mjs:1', 'lib/b.mjs:2', 'lib/b.mjs:3', 'lib/b.mjs', 'lib/none.mjs:1'];
  for (const c of cases) {
    const viaApi = API.auditText({ text: c, cwd: d }).cites[0];
    const viaCite = checkCite(d, c, new Map(), { files: [] });
    assert.equal(!!viaApi.ok, !!viaCite.ok, 'API 与 checkCite 对 ' + c + ' 判定不一致：api=' + JSON.stringify(viaApi) + ' cite=' + JSON.stringify(viaCite));
  }
  ok('auditText 与 checkCite 对同一句「文件:行」给同一个答案（两套判定漂移比判错更糟）');
}

// 六、formatAudit：三档各自的抬头不许混
{
  const d = sandbox({ 'lib/c.mjs': 'a\n' });
  const pass = API.formatAudit(API.auditText({ text: 'lib/c.mjs:1', cwd: d }));
  const fail = API.formatAudit(API.auditText({ text: 'lib/zz.mjs:1', cwd: d }));
  const unsure = API.formatAudit(API.auditText({ text: '随便说说', cwd: d }));
  assert.ok(pass.includes('过') && !pass.includes('不过'));
  assert.ok(fail.includes('不过'));
  assert.ok(unsure.includes('判不了'));
  assert.ok(pass.includes('不判内容对不对'), '必须自己说清它不判语义');
  ok('formatAudit 三档抬头分明，并且末尾自己声明「不判内容对不对」');
}

console.log('');
console.log('public_api: ' + n + ' 组通过');
