// 产物收割的守卫（2026-11-19）。要点：产出必须有门槛，否则「产出率」永远好看、永远没意义。
import { test } from 'node:test';
import assert from 'node:assert';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const H = await import(pathToFileURL(path.join(ROOT, 'lib', 'harvest.mjs')).href);

let pass = 0;
const fails = [];
const ok = (cond, name) => {
  if (cond) { pass += 1; console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name); }
};

// ── 1) 引用抽取 ─────────────────────────────────────────────────
{
  const refs = H.refsIn('见 lib/world.mjs:164 与 ./agents/trae.mjs，还有 https://x.com/a.mjs 和 /abs/b.md');
  ok(refs.includes('lib/world.mjs'), '抓到带行号的引用（去掉 :164）');
  ok(refs.includes('agents/trae.mjs'), '去掉了开头的 ./');
  ok(!refs.some((r) => r.startsWith('https://')), 'URL 不算引用');
  ok(!refs.some((r) => r.startsWith('/')), '绝对路径不算引用');
  const dup = H.refsIn('a.mjs a.mjs a.mjs');
  ok(dup.length === 1, '同一引用去重');
}

// ── 2) 候选筛选：公告板/账本/锁/题面都不是产物 ────────────────────
{
  const rows = [
    { by: 'jia', action: 'write', path: 'world/board/x.md', bytes: 100 },
    { by: 'jia', action: 'write', path: 'ledger/history.log', bytes: 100 },
    { by: 'jia', action: 'write', path: 'world/a.md.lock', bytes: 100 },
    { by: 'jia', action: 'write', path: 'land/.task.json', bytes: 100 },
    { by: 'jia', action: 'write', path: 'world/tiny.md', bytes: 3 },
    { by: 'jia', action: 'write', path: 'world/real.md', bytes: 80 },
    { by: 'jia', action: 'read', path: 'world/real.md', bytes: 80 },
  ];
  const c = H.pickCandidates(rows);
  ok(c.length === 1 && c[0].path === 'world/real.md', '只剩真产物（公告板/账本/锁/题面/过小/读 全被筛掉）');
  ok(H.pickCandidates(rows, { minBytes: 200 }).length === 0, 'minBytes 可调，且真的生效');
}

// ── 3) 引用核验：exists 注入 ────────────────────────────────────
{
  const v = H.verifyRefs(['a.md', 'b.md'], (r) => r === 'a.md');
  ok(v.length === 2 && v[0].ok === true && v[1].ok === false, '按注入的 exists 判定');
  const boom = H.verifyRefs(['a.md'], () => { throw new Error('读盘炸了'); });
  ok(boom[0].ok === false, 'exists 抛错当「不存在」，不把异常当通过');
}

// ── 4) 清单：有用的定义 ─────────────────────────────────────────
{
  const rows = [
    { by: 'jia', action: 'write', path: 'world/good.md', bytes: 120 },
    { by: 'jia', action: 'write', path: 'world/bad.md', bytes: 120 },
    { by: 'jia', action: 'write', path: 'world/none.md', bytes: 120 },
  ];
  const texts = {
    'world/good.md': '参考 lib/world.mjs:164 的做法，够长够真。',
    'world/bad.md': '参考 lib/does-not-exist.mjs:9 的鬼话，够长但引用不存在。',
    'world/none.md': '这段没有任何文件引用，也够长，但没人读过它。',
  };
  const m = H.buildManifest({
    round: 3,
    rows,
    readText: (p) => texts[p] || '',
    exists: (r) => r === 'lib/world.mjs',
    readBy: { 'world/good.md': ['yi'], 'world/bad.md': ['yi'] },
    at: '2026-11-19T00:00:00.000Z',
  });
  const get = (p) => m.entries.find((e) => e.path === p);
  ok(get('world/good.md').useful === true, '引用全过 + 有人读 → 有用');
  ok(get('world/bad.md').useful === false, '引用有一条不过 → 不算有用');
  ok(get('world/bad.md').refsBad.includes('lib/does-not-exist.mjs'), '把坏的引用点名出来');
  ok(get('world/none.md').useful === false, '没人读 → 不算有用');
  ok(m.totals.refs === 2 && m.totals.refsOk === 1, '引用总数/通过数对得上');
  ok(m.totals.products === 3 && m.totals.useful === 1, '产物数与有用数分开报');
  ok(m.v === H.HARVEST_CONTRACT && m.round === 3 && m.at === '2026-11-19T00:00:00.000Z', '清单带契约版本、轮次、时间（时间只来自入参）');
}

// ── 5) 产出率 ───────────────────────────────────────────────────
{
  ok(H.yieldOf({ totals: { useful: 2 } }, 0) === null, '没人动手 → null（不伪装成 0）');
  ok(H.yieldOf({ totals: { useful: 2 } }, 4) === 0.5, '2 份有用 / 4 个人 = 0.5');
  ok(H.yieldOf({ totals: { useful: 0 } }, 4) === 0, '零产出是真的 0');
}

console.log('');
if (fails.length) {
  console.log('harvest: ' + pass + ' passed / ' + fails.length + ' failed');
  console.log('失败项：' + fails.join(' | '));
  process.exitCode = 1;
} else {
  console.log('harvest: ' + pass + ' passed / 0 failed');
}

// 接进 node --test：断言散在上面的 console 里，这里只把它折成一个可失败的用例。
test("产物收割：有门槛才算产出", () => {
  assert.equal(fails.length, 0, '失败项：' + fails.join(' | '));
});
