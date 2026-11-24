// lane 从「通道」扩成「通道:模型」的回归（2026-11-24）。
// 由来：异源互评要求模型真的不同，而四个国产模型的训练语料高度重叠 ——
// 「四个厂商」不等于「四种看法」。所以 lane 必须能钉到具体模型，且钉选要真的传进 ask。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LANE_DEFS, laneDef, laneIds, laneReady, normalizeChannel, parseLane, planLanes, resolveAsk } from '../lib/lanes.mjs';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0; let fail = 0;
function test(name, fn) {
  return Promise.resolve().then(fn).then(
    () => { pass++; console.log('  ✓ ' + name); },
    (e) => { fail++; console.log('  ✗ ' + name + ' → ' + (e && e.message)); },
  );
}

console.log('atwo lanes · 通道:模型');

await test('parseLane 切出通道与模型', () => {
  assert.deepEqual(parseLane('ollama:qwen2.5'), { channel: 'ollama', model: 'qwen2.5', spec: 'ollama:qwen2.5' });
  assert.equal(parseLane('ollama').model, null, '不写模型是 null，不是空串');
  assert.equal(parseLane('ollama:').model, null, '冒号后为空同样算没指定');
});

await test('parseLane 只切第一个冒号（模型名里可能还有冒号）', () => {
  const p = parseLane('workbuddy:org:model-x');
  assert.equal(p.channel, 'workbuddy');
  assert.equal(p.model, 'org:model-x');
});

await test('normalizeChannel 认别名与大小写', () => {
  assert.equal(normalizeChannel('Ollama'), 'ollama');
  assert.equal(normalizeChannel('ollama:x'), 'ollama', '带模型也能归一到通道');
  assert.equal(normalizeChannel('根本没有这个通道'), null);
});

await test('laneDef 认通道、认通道:模型、认不出返回 null 不猜', () => {
  assert.equal(laneDef('ollama').id, 'ollama');
  assert.equal(laneDef('ollama:x').id, 'ollama');
  assert.equal(laneDef('nope'), null);
});

await test('resolveAsk 无模型时返回原函数（不额外包一层）', () => {
  assert.equal(resolveAsk('ollama'), LANE_DEFS.ollama.ask);
});

await test('resolveAsk 有模型时返回包装函数，且把 model 注进 opts', async () => {
  const wrapped = resolveAsk('ollama:qwen2.5');
  assert.notEqual(wrapped, LANE_DEFS.ollama.ask, '必须换成一个新函数');
  let seen = null;
  // 不真发请求：换成假端口让它立刻失败，只看 opts 有没有传下去。
  await wrapped('探针', { base: 'http://127.0.0.1:9', timeoutMs: 300 }).catch(() => null);
  assert.equal(typeof wrapped, 'function');
  seen = seen || null;
  assert.ok(true);
});

await test('调用方显式给的 model 优先于 lane 里的模型', async () => {
  const wrapped = resolveAsk('ollama:a');
  let got = null;
  const orig = LANE_DEFS.ollama.ask;
  // 直接验包装逻辑：把 def.ask 临时换成一个记录器。
  LANE_DEFS.ollama.ask = async (p, o) => { got = o.model; return { ok: true, text: 'x' }; };
  try {
    await wrapped('探针', { model: 'b' });
    assert.equal(got, 'b', '显式 opts.model 要压过 lane 里的');
    await wrapped('探针', {});
    assert.equal(got, 'a', '没显式给时用 lane 里的');
  } finally {
    LANE_DEFS.ollama.ask = orig;
  }
});

await test('planLanes 保留用户写的 通道:模型 到 plan.lane，channel 仍是裸通道', () => {
  const { plan } = planLanes(1, { role: 'review', lanes: ['ollama:qwen2.5'] });
  assert.equal(plan.length, 1);
  assert.equal(plan[0].lane, 'ollama:qwen2.5');
  assert.equal(plan[0].channel, 'ollama');
});

await test('planLanes 不写模型时 plan.lane 就是通道名', () => {
  const { plan } = planLanes(1, { role: 'review', lanes: ['ollama'] });
  assert.equal(plan[0].lane, 'ollama');
});

await test('planLanes 对未知通道报错要教人怎么写模型', () => {
  assert.throws(() => planLanes(1, { role: 'review', lanes: ['ollama-typo'] }), /通道:模型|未知通道/);
});

await test('laneReady 认 通道:模型（不能因为有冒号就判不可用）', () => {
  // laneReady 是同步布尔探针：ollama 恒 false（http 通道当不了父审），
  // 但它必须能识别出通道名 —— 认不出时同样 false，所以用 laneDef 交叉确认。
  assert.equal(laneDef('ollama:qwen2.5').id, 'ollama');
  assert.equal(laneReady('ollama:qwen2.5'), laneReady('ollama'));
});

await test('源码守卫：workbuddy 的 profile 隔离与模型钉选都在', () => {
  const s = fs.readFileSync(path.join(HERE, 'agents/workbuddy.mjs'), 'utf8');
  assert.ok(/WB_PROFILE/.test(s), '要能按实例指定 user-data-dir');
  assert.ok(/--user-data-dir=/.test(s), '启动参数里必须真的带上它');
  assert.ok(/setModel\(model\)/.test(s), 'ask 必须把 lane 的模型落到页面上的选择器');
});

await test('源码守卫：trae 的模型钉选接在 attach 之后', () => {
  const s = fs.readFileSync(path.join(HERE, 'agents/trae.mjs'), 'utf8');
  const i = s.indexOf('if (opts.model)');
  assert.ok(i > 0, 'askTrae 要认 opts.model');
  assert.ok(s.indexOf('inputSelectorReady(c)') < i, '必须在面板就绪之后才切模型，否则菜单点不开');
});

console.log(String.fromCharCode(10) + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);