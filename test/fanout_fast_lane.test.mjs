import assert from 'node:assert/strict';
import fs from 'node:fs';

let pass = 0;
let fail = 0;
const it = (name, fn) => {
  try { fn(); pass += 1; console.log('  ok  ' + name); }
  catch (e) { fail += 1; console.log('  FAIL ' + name + '\n       ' + e.message.split('\n')[0]); }
};

const lanes = await import('../lib/lanes.mjs');
const cli = fs.readFileSync(new URL('../lib/fanout-cli.mjs', import.meta.url), 'utf8');
const spec = fs.readFileSync(new URL('../lib/cli-spec.mjs', import.meta.url), 'utf8');

it('--fast 的写手是 deepseek：地板最低且真能用的那条', () => {
  const arr = Object.entries(lanes.FLOOR_MS).sort((a, b) => a[1] - b[1]);
  // 表里最小是 ollama(200ms)，但它 laneReady 恒 false（连不上 / 8B 编过引文）——
  // 「地板最低」必须乘以「真能用」，否则 --fast 会稳定选中一条死通道。
  assert.equal(arr[0][0], 'ollama');
  assert.equal(lanes.laneReady('ollama', 'writer'), false);
  const fast = lanes.fastestLane('writer');
  assert.ok(fast && fast.lane === 'deepseek', 'writer 应选 deepseek，实际 ' + JSON.stringify(fast && fast.lane));
  assert.equal(fast.measured, true);
});

it('没内联就不许 http 通道当父审：默认 review 选不到 deepseek', () => {
  const r = lanes.fastestLane('review', { exclude: ['deepseek'] });
  assert.ok(r && r.lane !== 'deepseek' && r.lane !== 'ollama', '实际 ' + JSON.stringify(r && r.lane));
});

it('allowHttp 只放行实测过的那个，不是一个真值放行整类', () => {
  const r = lanes.fastestLane('review', { exclude: ['codebuddy'], allowHttp: ['deepseek'] });
  assert.equal(r && r.lane, 'deepseek');
  // ollama 也是 http，但 2026-11-17 编过引文 + 此刻连不上 → 不该被放行
  const withTrue = lanes.fastestLane('review', { exclude: ['codebuddy'], allowHttp: true });
  assert.equal(withTrue && withTrue.lane, 'deepseek', 'allowHttp:true 也只该放 deepseek');
});

it('--fast 是开关位：必须在 join 成任务文本之前抠掉', () => {
  assert.match(cli, /const fastFlag = a\.includes\('--fast'\)/);
  const strip = cli.indexOf("x !== '--fast'");
  const join = cli.indexOf('let task = a.join');
  assert.ok(strip > 0 && join > 0 && strip < join, '抠掉 --fast 必须发生在拼任务文本之前');
});

it('--fast 放宽内联上限（默认 12000 装不下两个 300 行模块，实测会答「未读未答」）', () => {
  // 2026-12-04 起 --fast 不再是唯一入口：默认选路选中读不到仓库的通道时也要内联（autoPick.inline）
  assert.match(cli, /inlineCap: \(fastFlag \|\| \(autoPick && autoPick\.inline\)\) \? 60000/);
});

it('--fast 的 HTTP 父审有硬超时，不重演挂 5 分钟', () => {
  assert.match(cli, /reviewTimeoutMs: \(fastFlag \|\| \(autoPick && autoPick\.inline\)\)[^\n]*90000/);
});

it('cli-spec 认 --fast，否则 strict 护栏直接拒跑', () => {
  assert.match(spec, /'--fast'/);
  assert.match(spec, /--fast --no-fix/);
});

console.log('\n通过 ' + pass + ' / 失败 ' + fail);
if (fail) process.exitCode = 1;
