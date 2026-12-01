// test/citation_mandatory.test.mjs —— A1「强制引用」（2026-11-29 用户拍板 Q1=强制）。
// 只测三件事实：①产物契约里写了硬要求 ②给了内联文件就要求锚点 ③无锚批次会被数出来。
// 不测「模型会不会听话」—— 那是实测的事（见 BACKLOG 与 docs/reports）。
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildChildPrompt } from '../lib/fanout.mjs';
import { collectTruth } from '../lib/dispatch-cli.mjs';

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-cite-')); }
let n = 0;
const ok = (m) => { n++; console.log('  ok ' + n + ' · ' + m); };
const SRC = path.resolve(import.meta.dirname, '..');

// 一、子会话契约：必须写出「硬要求：引用」与「路径 + 冒号 + 行号」的形状
{
  const p = buildChildPrompt('说清 lib/gate.mjs 负责什么', 0, 1, null, undefined);
  assert.match(p, /硬要求：引用/, '提示词里必须有硬要求段');
  // 2026-12-01 改：不再要求字面「路径:行号」—— 那串字可被 8B 原样照抄进答案，
  // test/inline_files.test.mjs 明文禁止它出现。改成要求「格式示范 + 说清形状」。
  assert.match(p, /冒号 \+ 行号|your-file\.mjs:\d+/, '必须给出「路径 + 冒号 + 行号」的形状示范');
  assert.match(p, /连父审都到不了|判重做/, '必须说清没有行号的后果');
  assert.match(p, /不要伪造引用/, '必须给「拿不到行号」的出路，否则只会换来编行号');
  ok('产物契约里写了硬要求，且留了「拿不到就说不确定」的出路');
}

// 二、判定侧：给了内联文件就一律要求锚点（放宽理由只对「看不见文件」成立）
{
  const s = fs.readFileSync(path.join(SRC, 'lib/fanout-run.mjs'), 'utf8');
  assert.match(s, /wantFileAnchor:\s*laneCanRead\(child\.lane\)\s*\|\|\s*!!inlinePack/, 'wantFileAnchor 必须把内联文件也算进强制范围');
  ok('判定侧：有内联文件 → 无锚点直接判重做');
}

// 三、无锚批次会被数出来（这就是 verified 恒 0 的量化根因）
{
  const root = tmp();
  const d = path.join(root, '.atw/fanout/20260101-010101');
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'child-1.md'), ['# child-1', '', 'ANSWER:', '随便写一句没有引用的话', '', 'EVIDENCE:', '没有', '', 'FALSIFY:', '可能有偏差', ''].join('\n'), 'utf8');
  const t = collectTruth(root);
  assert.equal(t.scanned, 1);
  assert.equal(t.noAnchor, 1, '零可核断言的批次必须被单独计数');
  assert.equal(t.truth.size, 0, '不能凭空给它真值');
  fs.rmSync(root, { recursive: true, force: true });
  ok('零可核批次数得出来，且不冒充真值');
}

// 四、带锚批次不该被误算成「无锚」
{
  const root = tmp();
  fs.mkdirSync(path.join(root, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(root, 'lib/x.mjs'), 'export const a = 1;\nexport const b = 2;\n', 'utf8');
  const d = path.join(root, '.atw/fanout/20260101-020202');
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'child-1.md'), ['# child-1', '', 'ANSWER:', 'x 里导出两个常量', '', 'EVIDENCE:', 'lib/x.mjs:1 是 export const a = 1;', '', 'FALSIFY:', '如果 lib/x.mjs:2 不是 b，我这条就错了', ''].join('\n'), 'utf8');
  const t = collectTruth(root);
  assert.equal(t.scanned, 1);
  assert.equal(t.noAnchor, 0, '带锚批次不能被算成无锚');
  const one = [...t.truth.values()][0];
  assert.equal(one.citations, 2, 'EVIDENCE 与 FALSIFY 里的引用都要数进来');
  assert.equal(one.citationsOk, 2, '两行都真在文件里');
  assert.equal(one.verifiedNow === undefined, true, 'collectTruth 不额外造字段');
  fs.rmSync(root, { recursive: true, force: true });
  ok('带锚批次不被误判为无锚');
}

// 五、没有 .atw/fanout 时字段是 0 而不是 undefined（不然调用方算出来是 NaN）
{
  const root = tmp();
  const t = collectTruth(root);
  assert.equal(t.noAnchor, 0);
  assert.equal(typeof t.noAnchor, 'number');
  fs.rmSync(root, { recursive: true, force: true });
  ok('缺目录时 noAnchor = 0，不是 undefined');
}

console.log('citation_mandatory 全部通过（' + n + ' 组）');
