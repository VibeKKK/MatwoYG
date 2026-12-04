// test/fanout_formation.test.mjs —— 默认编队（2026-12-04 用户令「你用的通道太少了，给我使劲使用」）
// 断言的是「N 路活该摊到几条通道上」这条策略，不是某次输出。
// 台账（memory/cost.jsonl 9954 条）：codebuddy 73.9% · qoder 2.1% · deepseek 1.4% · doubao 0。
// 这里钉死四件事：
//   1) 审计类按路数异源摊开，不把八条接好的通道用成一条；
//   2) 改代码类不许拆路（多路改同一个文件是撞车，不是并行）；
//   3) ollama 只有调用方探活通过才占一路（死通道占一路 = 把那路的活白扔）；
//   4) 父审优先取实测重做率最低的 qoder，且必须异源（同一条通道审自己抓不了「三份一致地错」）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const HERE = path.resolve(import.meta.dirname, '..');
let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + ' — ' + (e && e.message)); }
};

const { planFormation, planLanes } = await import('../lib/lanes.mjs');
const cliSrc = fs.readFileSync(path.join(HERE, 'lib', 'fanout-cli.mjs'), 'utf8');
const specSrc = fs.readFileSync(path.join(HERE, 'lib', 'cli-spec.mjs'), 'utf8');

console.log('fanout_formation');

t('1 路不给多条通道：多派的那条只会空转', () => {
  const f = planFormation(1, { policy: 'cheap', ollamaAlive: true });
  assert.deepEqual(f.lanes, ['deepseek'], '实际 ' + JSON.stringify(f.lanes));
});

t('2 路 → deepseek + ollama（活着时），父审 qoder 异源', () => {
  const f = planFormation(2, { policy: 'cheap', ollamaAlive: true });
  assert.deepEqual(f.lanes, ['deepseek', 'ollama'], '实际 ' + JSON.stringify(f.lanes));
  assert.equal(f.reviewLane, 'qoder');
  assert.ok(!f.lanes.includes(f.reviewLane), '父审必须异源');
});

t('ollama 探活不过就不占那一路，改由 qoder 补位', () => {
  const f = planFormation(2, { policy: 'cheap', ollamaAlive: false });
  assert.deepEqual(f.lanes, ['deepseek', 'qoder'], '实际 ' + JSON.stringify(f.lanes));
  assert.ok(!f.lanes.includes(f.reviewLane), '父审必须异源');
});

t('3 路 → 三条不同通道（deepseek + ollama + qoder），父审 codebuddy', () => {
  const f = planFormation(3, { policy: 'cheap', ollamaAlive: true });
  assert.deepEqual(f.lanes, ['deepseek', 'ollama', 'qoder'], '实际 ' + JSON.stringify(f.lanes));
  assert.equal(f.reviewLane, 'codebuddy');
});

t('6 路才动用 codebuddy，父审退到 GUI 的 trae（仍异源）', () => {
  const f = planFormation(6, { policy: 'cheap', ollamaAlive: true });
  assert.ok(f.lanes.includes('codebuddy'), '6 路时该轮到 codebuddy，实际 ' + JSON.stringify(f.lanes));
  assert.ok(!f.lanes.includes(f.reviewLane), '父审必须异源');
});

t('改文件的活不拆路：只给一条能读能写的通道', () => {
  const f = planFormation(6, { policy: 'write', ollamaAlive: true });
  assert.equal(f.lanes.length, 1, '实际 ' + JSON.stringify(f.lanes));
  assert.ok(['codebuddy', 'qoder'].includes(f.lanes[0]));
  assert.match(f.why, /撞车/);
});

t('编队结果能直接喂给 planLanes，且每条通道都真分到活', () => {
  const f = planFormation(3, { policy: 'cheap', ollamaAlive: true });
  const plan = planLanes(3, { lanes: f.lanes, reviewLane: f.reviewLane });
  const used = plan.plan.map((p) => p.channel);
  for (const lane of f.lanes) assert.ok(used.includes(lane), lane + ' 没分到活，实际 ' + JSON.stringify(used));
  assert.equal(plan.unassigned, 0);
});

t('fanout-cli 真的接上了 planFormation 与 ollama 探活', () => {
  assert.match(cliSrc, /import \{[^}]*planFormation[^}]*\} from '\.\/lanes\.mjs'/);
  assert.match(cliSrc, /async function ollamaUp\(\)/, '缺 ollama 探活');
  assert.match(cliSrc, /127\.0\.0\.1:11434\/api\/version/);
  assert.match(cliSrc, /ollamaCache\.at < 60000/, '探活结果要有缓存，不能每次都等 300ms');
  assert.match(cliSrc, /planFormation\(n, \{/, '编队要接在路数算出来之后');
  assert.match(cliSrc, /laneSpec = formation\.lanes/, '编队结果必须真的传给派活');
});

t('--no-auto 回到老规矩，且不会被当成任务文本的一部分', () => {
  assert.match(cliSrc, /const noAutoFlag = a\.includes\('--no-auto'\)/);
  assert.match(cliSrc, /x !== '--no-auto'/, '必须从任务参数里抠掉，否则会被 join 进任务文本');
  assert.match(cliSrc, /!noAutoFlag/);
});

t('cli-spec 认识 --no-auto（否则 strict 护栏会报不认识）', () => {
  assert.match(specSrc, /--no-auto/);
});
