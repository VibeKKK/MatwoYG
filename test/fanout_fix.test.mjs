import assert from 'node:assert/strict';
import { runFanout } from '../lib/fanout-run.mjs';

let pass = 0, fail = 0;
const it = (name, fn) => { try { const r = fn(); if (r && r.then) return r.then(() => { pass++; console.log('  ok  ' + name); }, (e) => { fail++; console.log('  FAIL ' + name + '\n       ' + (e && e.message)); }); pass++; console.log('  ok  ' + name); } catch (e) { fail++; console.log('  FAIL ' + name + '\n       ' + (e && e.message)); } };

// 假 ask：第一轮 child-2 答错、父判它 REVISE；第二轮它改对了，父全 PASS。
function makeAsk() {
  const seen = { childPrompts: [], reviewPrompts: [], calls: 0 };
  const ask = async (prompt) => {
    seen.calls++;
    if (/你是父会话/.test(prompt)) {
      seen.reviewPrompts.push(prompt);
      const n = seen.reviewPrompts.length;
      if (n === 1) {
        return { ok: true, addedText: '[{"id":"child-1","verdict":"PASS","reason":"对，行号可核对"},{"id":"child-2","verdict":"REVISE","reason":"atwo.mjs:190 的 EXIT 里 budget 是 6，产物漏了"},{"id":"child-3","verdict":"PASS","reason":"对"}]' };
      }
      return { ok: true, addedText: '[{"id":"child-1","verdict":"PASS","reason":"对"},{"id":"child-2","verdict":"PASS","reason":"已补 budget=6，实读核对"},{"id":"child-3","verdict":"PASS","reason":"对"}]' };
    }
    seen.childPrompts.push(prompt);
    if (/budget 是 6，产物漏了/.test(prompt)) {
      return { ok: true, addedText: 'ANSWER:\n六个，含 budget=6\nEVIDENCE:\natwo.mjs:190' };
    }
    if (/这是第 2 \//.test(prompt)) {
      return { ok: true, addedText: 'ANSWER:\n五个：ok/usage/precondition/accept/channel\nEVIDENCE:\natwo.mjs:190-195（grep 常量段）' };
    }
    return { ok: true, addedText: 'ANSWER:\n一共六个退出码，写在同一张常量表里\nEVIDENCE:\natwo.mjs:190' };
  };
  return { ask, seen };
}

await it('fixRounds=1：被判 REVISE 的子会话带批注重做，第二轮转绿', async () => {
  const { ask, seen } = makeAsk();
  const res = await runFanout({ task: 'EXIT 有几个码', parts: 3, cwd: process.cwd(), fixRounds: 1, ask });
  assert.equal(res.elapsed.rounds, 2, '应该跑了两轮');
  assert.equal(res.summary.value, 1, '第二轮应放行');
  assert.equal(res.summary.state, 'ACCEPT');
  const retried = res.children.filter((c) => c.retried);
  assert.equal(retried.length, 1, '只有 child-2 被重做');
  assert.equal(retried[0].id, 'child-2');
  assert.equal(retried[0].prevAnswer.includes('五个'), true, '重做的那条要留着上一轮的答案，便于复判');
  // 批注里带的是父审原文（现在父审必须给「文件:行」），所以按新文案断言
  assert.ok(seen.childPrompts.some((p) => /产物漏了/.test(p) && /atwo\.mjs:190/.test(p)), '父的批注必须真的注入子提示');
});

await it('没被重做的那两份不重掷判官（判官换口气不等于产物变坏）', async () => {
  // 复现 2026-12-03 真跑：第二轮把三份全重审，两份字节没变的被翻成 REVISE。
  const seen = { reviewPrompts: [] };
  const ask = async (prompt) => {
    if (/你是父会话/.test(prompt)) {
      seen.reviewPrompts.push(prompt);
      if (seen.reviewPrompts.length === 1) {
        return { ok: true, addedText: '[{"id":"child-1","verdict":"PASS","reason":"对"},{"id":"child-2","verdict":"REVISE","reason":"atwo.mjs:190 漏了 budget"},{"id":"child-3","verdict":"PASS","reason":"对"}]' };
      }
      // 第二轮判官换了口气，把 child-1 也判红（真实发生过的形态）
      return { ok: true, addedText: '[{"id":"child-1","verdict":"REVISE","reason":"再看觉得行号可疑"},{"id":"child-2","verdict":"PASS","reason":"补齐了"}]' };
    }
    if (/budget/.test(prompt)) return { ok: true, addedText: 'ANSWER:\n一共六个退出码，budget 那一条写在常量表最后，值是 6\nEVIDENCE:\natwo.mjs:190' };
    return { ok: true, addedText: 'ANSWER:\n一共六个退出码，都写在同一张常量表里\nEVIDENCE:\natwo.mjs:190' };
  };
  const res = await runFanout({ task: 'q', parts: 3, cwd: process.cwd(), fixRounds: 1, ask });
  const byId = new Map(res.reviews.map((r) => [r.id, r]));
  assert.equal(byId.get('child-1').verdict, 'PASS', '没重做过的 child-1 不能被第二轮的判官重掷');
  assert.equal(byId.get('child-3').verdict, 'PASS');
  assert.equal(byId.get('child-2').verdict, 'PASS', '重做过的按新票算');
  assert.deepEqual(res.rework.recovered, ['child-2']);
  assert.deepEqual(res.rework.worsened, [], '字节没变却判红，不许记成「重做改坏了」');
  assert.equal(seen.reviewPrompts.length, 2);
  assert.ok(!/child-1/.test(seen.reviewPrompts[1]), '第二轮只该把重做过的那份送审');
});

await it('重做账落在结果里：首轮 2/3 过，重做救回 child-2', async () => {
  const { ask } = makeAsk();
  const res = await runFanout({ task: 'EXIT 有几个码', parts: 3, cwd: process.cwd(), fixRounds: 1, ask });
  assert.ok(res.rework, '开着重做就必须有 rework 账 —— 没有它就等于「感觉快多了」');
  assert.equal(res.rework.rounds, 1);
  assert.equal(res.rework.total, 3);
  assert.equal(res.rework.firstPass, 2);
  assert.equal(res.rework.finalPass, 3);
  assert.deepEqual(res.rework.recovered, ['child-2']);
  assert.deepEqual(res.rework.worsened, []);
});

await it('没进重做回路时 rework 是 null，不是伪造的零', async () => {
  const { ask } = makeAsk();
  const res = await runFanout({ task: 'EXIT 有几个码', parts: 3, cwd: process.cwd(), ask });
  assert.equal(res.rework, null);
});

await it('FANOUT.md 里印出重做账（不只躺在 meta JSON 里）', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const p = await import('node:path');
  const { writeFanout } = await import('../lib/fanout.mjs');
  const dir = fs.mkdtempSync(p.join(os.tmpdir(), 'atwo-rework-'));
  writeFanout(dir, {
    task: 't',
    children: [{ id: 'child-1', answer: 'a', evidence: 'e', falsify: 'f', elapsedMs: 1 }],
    reviews: [{ id: 'child-1', verdict: 'PASS', reason: 'ok' }],
    summary: { state: 'ACCEPT', counts: { PASS: 1, REVISE: 0, unreviewed: 0 } },
    meta: { reviewLane: 'injected', rework: { rounds: 1, total: 3, firstPass: 2, finalPass: 3, recovered: ['child-2'], worsened: [] } },
  });
  const md = fs.readFileSync(p.join(dir, 'FANOUT.md'), 'utf8');
  assert.ok(/重做: 1 轮 · 首轮过 2\/3 → 末轮过 3\/3 · 救回 child-2/.test(md), md.slice(0, 400));
});

await it('重做默认开着（CLI 层默认 1 轮，--no-fix 才关）', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../lib/fanout-cli.mjs', import.meta.url), 'utf8');
  assert.ok(/const noFixFlag = a\.includes\('--no-fix'\)/.test(src), '--no-fix 必须被识别');
  assert.ok(/const fixRounds = noFixFlag \? 0 : \(oFix\.val == null \? 1 /.test(src), '默认必须是 1 轮，不是 0');
});

await it('fixRounds=0（显式关）：判了 REVISE 也不重做，不偷偷多花钱', async () => {
  const { ask } = makeAsk();
  const res = await runFanout({ task: 'EXIT 有几个码', parts: 3, cwd: process.cwd(), ask });
  assert.equal(res.elapsed.rounds, 1);
  assert.equal(res.summary.value, -1, '仍是 REVISE');
  assert.equal(res.children.filter((c) => c.retried).length, 0);
});

await it('全 PASS 时不进自愈回路（省一次全量重派）', async () => {
  const ask = async (prompt) => /你是父会话/.test(prompt)
    ? { ok: true, addedText: '[{"id":"child-1","verdict":"PASS","reason":"ok"},{"id":"child-2","verdict":"PASS","reason":"ok"},{"id":"child-3","verdict":"PASS","reason":"ok"}]' }
    : { ok: true, addedText: 'ANSWER:\n这一段把退出码原样透传给上层调用方\nEVIDENCE:\natwo.mjs:190' };
  const res = await runFanout({ task: 'q', parts: 3, cwd: process.cwd(), fixRounds: 2, ask });
  assert.equal(res.elapsed.rounds, 1);
  assert.equal(res.summary.value, 1);
});

await it('重做后仍判 REVISE 时，汇总跟着第二轮走（不虚报通过）', async () => {
  const ask = async (prompt) => /你是父会话/.test(prompt)
    ? { ok: true, addedText: '[{"id":"child-1","verdict":"PASS","reason":"ok"},{"id":"child-2","verdict":"REVISE","reason":"还是错：atwo.mjs:190 的 budget 应为 6"},{"id":"child-3","verdict":"PASS","reason":"ok"}]' }
    : { ok: true, addedText: 'ANSWER:\n这一段把退出码原样透传给上层调用方\nEVIDENCE:\natwo.mjs:190' };
  const res = await runFanout({ task: 'q', parts: 3, cwd: process.cwd(), fixRounds: 1, ask });
  assert.equal(res.elapsed.rounds, 2);
  assert.equal(res.summary.value, -1);
  assert.equal(res.rounds.length, 2);
  assert.equal(res.rounds[1].summary.value, -1, '第二轮仍 REVISE');
});

console.log('');
console.log(pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
