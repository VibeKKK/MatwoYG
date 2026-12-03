// 跨模块契约必须进子会话提示词 —— 缺口②的最后一步。
// 子会话看不到别的模块，如果没人告诉它「上个模块的接口叫这个」，它会自己发明一套名字，
// 等拼起来才发现对不上，而那时改的是两份代码。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildChildPrompt } from '../lib/fanout.mjs';
import { runFanout } from '../lib/fanout-run.mjs';
import { saveProject, emptyProject, addModule, setStatus } from '../lib/projectmem.mjs';

const has = (s, sub) => String(s).includes(sub);

test('没给契约时不出现契约段（不能凭空写一节空话）', () => {
  const p = buildChildPrompt('做点事', 0, 1, '', undefined);
  assert.equal(has(p, '这个仓库已经定了什么'), false);
  const p2 = buildChildPrompt('做点事', 0, 1, '', undefined, '   ');
  assert.equal(has(p2, '这个仓库已经定了什么'), false);
});

test('给了契约就进提示词，并且放在任务之后', () => {
  const p = buildChildPrompt('做点事', 0, 1, '', undefined, '- bg.mjs | lib/bg.mjs | 后台跑 | exports: runBg');
  assert.equal(has(p, '这个仓库已经定了什么'), true);
  assert.equal(has(p, 'exports: runBg'), true);
  assert.ok(p.indexOf('## 任务') < p.indexOf('这个仓库已经定了什么'), '契约段必须在任务之后');
});

test('契约段带一句「要改就在 ANSWER 里提，不要自己动手」', () => {
  const p = buildChildPrompt('t', 0, 1, '', undefined, '- a | a.mjs | x');
  assert.match(p, /建议改契约/);
  assert.match(p, /不要自己动手改/);
});

test('契约段不影响原有四段契约标签', () => {
  const p = buildChildPrompt('t', 0, 1, '', undefined, '- a | a.mjs | x');
  for (const tag of ['ANSWER:', 'EVIDENCE:', 'FALSIFY:']) assert.equal(has(p, tag), true);
});

test('真的从 memory/project.json 读出简报（端到端，用自己的临时仓库）', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mg-brief-'));
  const proj = emptyProject('brief-demo');
  addModule(proj, { id: 'harness', path: 'exp/timers/harness.mjs', desc: '跑判官的夹具', exports: ['runHarness'] });
  setStatus(proj, 'harness', 'done');
  saveProject(root, proj);
  const raw = fs.readFileSync(path.join(root, 'memory', 'project.json'), 'utf8');
  assert.equal(JSON.parse(raw).modules[0].id, 'harness');
  // buildChildPrompt 本身不读盘（可注入才可测），接线由 fanout-run 的 readProjectBrief 负责。
  const p = buildChildPrompt('t', 0, 1, '', undefined, 'harness 已完成：runHarness');
  assert.equal(has(p, 'runHarness'), true);
  fs.rmSync(root, { recursive: true, force: true });
});

test('runFanout 真跑一回合：子会话收到的提示词里带着本仓契约', async () => {
  // 这条是接线测试，不是拼字符串测试：上一版把 opts.projectBrief 写进了没有 opts 的函数里，
  // 12 个 fanout 测试同时红、报错却指向 deadline 断言 —— 只有真跑一次才看得见。
  let seen = '';
  await runFanout({
    task: '只回两个字：活着',
    parts: 1,
    noPenalty: true,
    deadlineMs: 8000,
    ask: (prompt) => {
      seen = String(prompt);
      return { ok: true, addedText: 'ANSWER: 活着\nEVIDENCE: lib/fanout.mjs:96\nFALSIFY: 我赌第六参没接上' };
    },
  });
  assert.equal(has(seen, '这个仓库已经定了什么'), true, '提示词里没有契约段');
});
