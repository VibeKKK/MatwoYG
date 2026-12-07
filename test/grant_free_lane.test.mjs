import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as G from '../lib/grants.mjs';
import { guard, formatGuard } from '../lib/grant-guard.mjs';

let pass = 0;
let fail = 0;
const it = async (name, fn) => {
  try { await fn(); pass += 1; console.log('  ok  ' + name); }
  catch (e) { fail += 1; console.log('  FAIL ' + name + '\n       ' + e.message.split('\n').slice(0, 6).join('\n       ')); }
};

const signed = (over) => ({ contract: G.GRANTS_CONTRACT, version: 1, owner: 'YG', defaults: { partsMax: 4, costUsdPerDay: 5, allowWrite: true, allowRun: false, lanes: ['ollama', 'codebuddy'] }, grants: over || {} });

await it('钱花超了：本地的 ollama 照跑（$0 的调用不该被钱包挡住）', () => {
  const v = G.resolve({ verb: 'patch', lane: 'ollama', parts: 2, write: true, costToday: 99 }, signed());
  assert.equal(v.verdict, G.VERDICT.allow, v.reason);
  assert.ok(v.reason.includes('不花钱'), '理由要说清为什么不拦：' + v.reason);
});

await it('钱花超了：要花钱的 codebuddy 仍然停下问人', () => {
  const v = G.resolve({ verb: 'patch', lane: 'codebuddy', parts: 2, write: true, costToday: 99 }, signed());
  assert.equal(v.verdict, G.VERDICT.ask, v.reason);
  assert.ok(v.reason.includes('超过上限'), v.reason);
});

await it('钱没花超：花钱的通道也放行（闸门没有变成一律拦）', () => {
  const v = G.resolve({ verb: 'patch', lane: 'codebuddy', parts: 2, write: true, costToday: 1 }, signed());
  assert.equal(v.verdict, G.VERDICT.allow, v.reason);
  assert.ok(!v.reason.includes('不花钱'), '它不花钱这句话不能乱说：' + v.reason);
});

await it('pass 了 laneFree=false 就以调用方为准（不静默改成免费）', () => {
  const v = G.resolve({ verb: 'x', lane: 'ollama', costToday: 99, laneFree: false }, signed());
  assert.equal(v.verdict, G.VERDICT.ask, v.reason);
});

await it('免费名单与真实通道表不许漂（真源是 lanes.mjs 的 cost 字段）', async () => {
  const { LANE_DEFS } = await import('../lib/lanes.mjs');
  const free = Object.values(LANE_DEFS).filter((d) => d && d.cost === 'free').map((d) => d.id).sort();
  const listed = [...G.FREE_COST_LANES].sort();
  assert.deepEqual(listed, free, 'grants.mjs 的 FREE_COST_LANES 与 lanes.mjs 的 cost:free 不一致');
});

await it('守卫层实测：今天超了，ollama 不再被拦（这就是那次 $0.0000 被拦的现场）', () => {
  const cwd = process.cwd();
  const before = process.env.ATWO_GRANT;
  const beforeGrants = process.env.ATWO_GRANTS_PATH;
  // 2026-12-07：这条以前用真授权书。真授权书里 ollama 的写权限 2026-12-05 就过期了，
  // 于是守卫走的是「超授权 → fallback」那条路，测的其实不是「免费通道不被钱拦住」。
  // 改成自己造一张：defaults.allowWrite=true、lanes 含 ollama、不设通道级 until。
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grants-free-'));
  const gp = path.join(tmp, 'grants.json');
  fs.writeFileSync(gp, JSON.stringify({
    contract: G.GRANTS_CONTRACT, version: 1, owner: 'YG',
    defaults: { partsMax: 4, costUsdPerDay: 5, allowWrite: true, allowRun: false, lanes: ['ollama'] },
    grants: {},
  }), 'utf8');
  process.env.ATWO_GRANT = '1';
  process.env.ATWO_GRANTS_PATH = gp;
  try {
    const r = guard(cwd, { verb: 'patch', lane: 'ollama', parts: 2, write: true });
    if (r.unsigned) return; // 没签授权书的机器上这条无从判，跳过而不是假绿
    assert.equal(r.ok, true, '反例：' + formatGuard(r));
  } finally {
    if (before === undefined) delete process.env.ATWO_GRANT; else process.env.ATWO_GRANT = before;
    if (beforeGrants === undefined) delete process.env.ATWO_GRANTS_PATH; else process.env.ATWO_GRANTS_PATH = beforeGrants;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

console.log('\n通过 ' + pass + ' / 失败 ' + fail);
if (fail > 0) process.exitCode = 1;
