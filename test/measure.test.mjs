// measure.mjs 的判据：把「跑一次判官」变成可信的读数。
// 这里只测纯逻辑与失败路径 —— 真跑判官的那部分由 dispatch/spec-undici.json 手工验（要拉 173MB 的依赖）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseJudgeOut, measureOne, measureCandidates, formatMeasure, CANDIDATE_CONTRACT } from '../lib/measure.mjs';

let pass = 0;
let fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass += 1; return; }
  fail += 1;
  console.log('  ✗ ' + name + (extra ? '　' + extra : ''));
};

// 1) 尾部逐行解析：判官前面可以打一堆噪音，最后一行才是结果
ok('最后一行就是结果',
  JSON.stringify(parseJudgeOut('跑起来了\n{"passed":6,"total":14}')) === JSON.stringify({ passed: 6, total: 14, fail: [] }));

// 2) 关键回归：嵌套 JSON 必须能解析（扁平正则 /\{[^{}]*"passed"[^{}]*\}/ 在这里会静默失效）
ok('嵌套 fail/detail 也能解析',
  (() => {
    const j = parseJudgeOut('{"passed":6,"total":14,"fail":["a","b"],"detail":{"pass":6,"fail":8}}');
    return j && j.passed === 6 && j.total === 14 && j.fail.length === 2;
  })(),
  '这是曾经让「全部候选判 0」的那个 bug');

// 3) 取的是最后一条结果，不是第一条
ok('取最后一条而不是第一条',
  parseJudgeOut('{"passed":1,"total":2}\n中间噪音\n{"passed":9,"total":9}').passed === 9);

// 4) 没有结果就是 null，不许假装 0/0 通过
ok('没有 JSON 行返回 null', parseJudgeOut('boom: SyntaxError\nno json here') === null);
ok('空输出返回 null', parseJudgeOut('') === null);
ok('passed 不是数字也算没有', parseJudgeOut('{"passed":"a","total":14}') === null);

// 5) 文件读不到 → judgeError + test=false（绝不补成 true）
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'measure-'));
const missing = measureOne({ judgeCmd: 'node judge.mjs {file}', judgeDir: tmp }, { who: 'gone', file: path.join(tmp, 'nope.mjs') });
ok('缺文件记 judgeError', typeof missing.judgeError === 'string' && missing.judgeError.includes('读不到'));
ok('缺文件不许当通过', missing.mech.compile === false && missing.mech.test === false && missing.mech.ext === false);
ok('缺文件 bytes 为 0', missing.meter.bytes === 0);

// 6) judgeCmd 忘了占位符 → 明确的错，不是「0 分」
const noPh = measureOne({ judgeCmd: 'node judge.mjs', judgeDir: tmp }, { who: 'x', file: path.join(tmp, 'nope.mjs') });
ok('缺 {file} 有报错', String(noPh.judgeError || '').length > 0);

// 7) 四个扇区该填的都填了，且 meter 是数字
const good = path.join(tmp, 'good.mjs');
fs.writeFileSync(good, 'import fs from "node:fs";\nimport os from "node:os";\nexport const a = 1;\n');
const judge = path.join(tmp, 'judge.mjs');
fs.writeFileSync(judge, "import { pathToFileURL } from 'node:url';\nconst m = await import(pathToFileURL(process.argv[2]).href);\nconsole.log(JSON.stringify({ passed: m.a ? 1 : 0, total: 1 }));\n");
const m = measureOne({ judgeCmd: 'node judge.mjs {file}', judgeDir: tmp, timeoutMs: 60000 }, { who: 'good', file: good, wallMs: 1200, tokens: 34 });
ok('compile 过', m.mech.compile === true);
ok('test 过', m.mech.test === true);
ok('ext 满分才 true', m.mech.ext === true);
ok('tri 有值', m.tri.value === 1 && m.tri.confidence === 1);
ok('verified 记真值条数', m.meter.verified === 1);
ok('bytes 是真字节', m.meter.bytes === fs.statSync(good).size);
ok('deps 数出 2 条', m.meter.deps === 2, '实际 ' + m.meter.deps);
ok('attest 有 sha256', /^[0-9a-f]{64}$/.test(String(m.attest.hash)) && m.attest.ok === true);
ok('wallMs/tokens 从 artifact 抄', m.meter.wallMs === 1200 && m.meter.tokens === 34);

// 8) 不满分：test 过、ext 不过
const half = path.join(tmp, 'half.mjs');
fs.writeFileSync(half, 'export const a = 0;\n');
const h = measureOne({ judgeCmd: 'node judge.mjs {file}', judgeDir: tmp }, { who: 'half', file: half });
ok('不满分 ext=false 但 test=true', h.mech.ext === false && h.mech.test === true);
ok('不满分 tri=0', h.tri.value === 0);

// 9) 契约与装配
ok('契约名对', CANDIDATE_CONTRACT === 'atwo-candidates/1');
const spec = { task: 't', unit: 'u.js', judgeCmd: 'node judge.mjs {file}', judgeDir: tmp, judgeSelfcheck: { ref: 1, stub: 0.1 }, artifacts: [{ who: 'good', file: good }, { who: 'gone', file: path.join(tmp, 'nope.mjs') }] };
const r = measureCandidates(spec);
ok('候选数对', r.candidates.length === 2);
ok('task/unit 透传', r.task === 't' && r.unit === 'u.js');
ok('judgeSelfcheck 透传', r.judgeSelfcheck && r.judgeSelfcheck.ref === 1);
ok('混着坏文件也照常返回', r.candidates[1].judgeError && r.candidates[0].mech.ext === true);
ok('formatMeasure 每组一行', formatMeasure(r).split(String.fromCharCode(10)).length === 3);

// 10) spec 不合法要抛，不许静默产出空候选集
let threw = false;
try { measureCandidates({ judgeCmd: 'x', judgeDir: tmp, artifacts: [] }); } catch { threw = true; }
ok('空 artifacts 抛错', threw);
threw = false;
try { measureCandidates({ judgeDir: tmp, artifacts: [{ file: good }] }); } catch { threw = true; }
ok('缺 judgeCmd 抛错', threw);

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 临时目录删不掉不算失败 */ }
console.log(pass + ' 通过 / ' + fail + ' 失败');
if (fail) process.exit(1);
