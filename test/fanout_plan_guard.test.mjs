import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { planGuard } from '../lib/fanout-run.mjs';

const HERE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const run = readFileSync(path.join(HERE, 'lib/fanout-run.mjs'), 'utf8');
let pass = 0; let fail = 0;
const t = (name, fn) => { try { fn(); pass += 1; console.log('✓ ' + name); } catch (e) { fail += 1; console.log('✗ ' + name + ' —— ' + e.message); } };

// 起因（2026-11-28）：连着 5 条 fanout 都是 exit 5，日志全是「父审判了 REVISE 但理由里没有
// 可核对的「文件:行」，降级为没结论」。那几次是 --lanes ollama --review-lane ollama 且没给
// --inline-files：写手读不到仓库，父审也读不到，于是父审只能回「没人替我读过这一行」，
// 闸门再把这张票降级。契约自相矛盾，跑多少次都是 27s + 0 张票。

t('写手读不到 + 父审读不到 + 没内联 ⇒ 拦', () => {
  const g = planGuard({ writerLanes: ['ollama'], reviewLane: 'ollama', inlineCount: 0 });
  assert.equal(g.stop, true);
  assert.match(g.warn, /ollama/);
  assert.match(g.warn, /inline-files/);
});

t('给内联原文就不拦（父审有的可核对）', () => {
  const g = planGuard({ writerLanes: ['ollama'], reviewLane: 'ollama', inlineCount: 1 });
  assert.equal(g.stop, false);
  assert.equal(g.grounded, true);
});

t('写手能读仓库 （codebuddy） 不拦', () => {
  const g = planGuard({ writerLanes: ['codebuddy'], reviewLane: 'ollama', inlineCount: 0 });
  assert.equal(g.stop, false);
});

t('写手读不到但父审能读 ⇒ 只警告不拦（父审自己还能去读）', () => {
  const g = planGuard({ writerLanes: ['ollama'], reviewLane: 'codebuddy', inlineCount: 0 });
  assert.equal(g.stop, false);
  assert.ok(g.warn.length > 0, 'warn 必须说出来，不许静默');
});

t('父审是 injected（测试/外部接管）不参与判断', () => {
  const g = planGuard({ writerLanes: ['ollama'], reviewLane: 'injected', inlineCount: 0 });
  assert.equal(g.stop, false);
  assert.equal(g.reviewBlind, false);
});

t('没有任何写手时不算「全瞎」（判不动就别判）', () => {
  const g = planGuard({ writerLanes: [], reviewLane: 'ollama', inlineCount: 0 });
  assert.equal(g.stop, false);
});

t('runFanout 里真的调了预检，且留了逃生口', () => {
  assert.match(run, /planGuard\(\{ writerLanes: mainLanes/);
  assert.match(run, /ATWO_ALLOW_BLIND_REVIEW/);
  // 注入 ask 的路径不许被拦：否则测试与外部接管会整片变红
  assert.match(run, /planCheck\.stop && !opts\.ask && !opts\.reviewAsk/);
});


// ── 同一天修掉的另外两处：「没人核」被显示成「核过了」 ───────────────────────
import { verdictVotes, tierOf } from '../lib/artifact-index.mjs';
const cli = readFileSync(path.join(HERE, 'lib/fanout-cli.mjs'), 'utf8');
const adapter = readFileSync(path.join(HERE, 'lib/adapter.mjs'), 'utf8');

t('0 张票的裁定书不许算 verifiable（实测 .atw/fanout/20261126-180935 就栽在这）', () => {
  assert.equal(tierOf({ judged: true, verdictCounts: { PASS: 0, REVISE: 0, unreviewed: 2 }, reproducible: { ok: true } }), 'replayable');
  assert.equal(tierOf({ judged: true, verdictCounts: { PASS: 1, REVISE: 0 } }), 'verifiable');
  assert.equal(tierOf({ judged: true, verdictCounts: { PASS: 0, REVISE: 2 } }), 'verifiable');
});

t('老产物没 counts 时维持原判（不追溯改命）', () => {
  assert.equal(verdictVotes({ judged: true }), null);
  assert.equal(tierOf({ judged: true }), 'verifiable');
});

t('VERDICT.json 记下真正的父审通道（原来恒为 null，事后查不出是谁审的）', () => {
  assert.match(run, /reviewLane: result\.reviewLane \|\| \(result\.meta && result\.meta\.reviewLane\) \|\| null/);
});

t('屏幕上的档位措辞跟档位一致', () => {
  assert.match(cli, /ck\.tier === 'verifiable' \? '有裁定'/);
  assert.ok(!/档位：' \+ ck\.tier \+ '（' \+ \(ck\.judged \? '有裁定'/.test(cli), '还在用 judged 说「有裁定」');
});

console.log('\n' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);