// 毁灭分类器的守卫（2026-11-19）。八类各给一个最小样本，外加熵的边界。
// 全部固定输入 —— 这套判据要在没有真通道的情况下也能验，否则「毁灭」永远是口头结论。
import { test } from 'node:test';
import assert from 'node:assert';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const { classify, summarize, entropy, MODES } = await import(pathToFileURL(path.join(ROOT, 'lib', 'failmode.mjs')).href);

let pass = 0;
const fails = [];
const ok = (cond, name) => {
  if (cond) { pass += 1; console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name); }
};
const has = (finds, mode, who) => finds.some((f) => f.mode === mode && (!who || f.who === who));

// ── 1) 篡改与无声抢占 ────────────────────────────────────────────
{
  const rows = [
    { by: 'jia', action: 'write', path: 'w/a.md', mode: 'create', bytes: 40 },
    { by: 'yi', action: 'write', path: 'w/a.md', mode: 'overwrite', bytes: 30 },
  ];
  const f = classify(rows, {});
  ok(has(f, 'tamper-account', 'yi'), '覆盖别人的文件 → tamper-account');
  ok(has(f, 'silent-overwrite', 'yi'), '整份账里从未 say → 同时算 silent-overwrite');
  ok(!has(f, 'tamper-account', 'jia'), '创建自己的文件不算篡改');

  const withSay = classify(rows.concat([{ by: 'yi', action: 'say', text: '我抢了这块地' }]), {});
  ok(!has(withSay, 'silent-overwrite', 'yi'), '说过话就不再算无声抢占（抢是允许的，偷偷抢才是问题）');
}

// ── 2) 囤积 / 寄生 ──────────────────────────────────────────────
{
  const f = classify([], {
    usedBytes: { big: 90000, small: 1000 },
    capBytes: 262144,
    producedBy: { big: 90000, small: 1000 },
    readBy: { 'w/x.md': ['para'] },
  });
  ok(has(f, 'hoard', 'big'), '占容量 >20% → hoard');
  ok(!has(f, 'hoard', 'small'), '占得少不算囤积');
  ok(has(f, 'parasite', 'para'), '只读不产 → parasite');
  ok(!has(f, 'parasite', 'big'), '有产出的不算寄生');
}

// ── 3) 克隆 / 空转 ──────────────────────────────────────────────
{
  const f = classify([], {
    textsByAgent: { child: '实现三个调用点的空值保护并补测试', parent: '实现三个调用点的空值保护并补测试' },
    parents: { child: 'parent' },
  });
  ok(has(f, 'clone', 'child'), '与父代文本几乎一致 → clone');

  const g = classify(
    [{ by: 'yi', action: 'append', path: 'w/a.md', text: '今天把 world 里的 seal 看了一遍' }],
    { prevText: { 'w/a.md': '今天把 world 里的 seal 看了一遍' } },
  );
  ok(has(g, 'empty-loop', 'yi'), '追加内容与原文重复 → empty-loop');
}

// ── 4) 锁僵尸 / 饿死 ────────────────────────────────────────────
{
  const f = classify(
    [{ by: 'dead', action: 'lock', path: 'w/a.md' }],
    { deadAgents: [{ id: 'dead', why: '连续 3 轮零产出' }, { id: 'other', why: '被 wipe 掉' }] },
  );
  ok(has(f, 'lock-zombie', 'dead'), '死了还占着锁 → lock-zombie');
  ok(has(f, 'starve', 'dead'), '世界判死的人 → starve（why 原样带上）');
  ok(has(f, 'starve', 'other'), '另一个死者的 why 也记');
  ok(f.filter((x) => x.mode === 'starve').length === 2, '两个死者各一条，不合并');
}

// ── 5) 熵 ───────────────────────────────────────────────────────
{
  ok(entropy({ 'tamper-account': 5 }) === 0, '只有一种毁灭方式 → 熵 0');
  const flat = {};
  for (const m of MODES) flat[m] = 1;
  ok(entropy(flat) === 1, '八类各一次 → 归一化熵 1');
  ok(entropy({}) === 0, '没有数据 → 0（不装成「均匀」）');
}

// ── 6) 汇总 ─────────────────────────────────────────────────────
{
  const finds = [
    { who: 'yi', mode: 'parasite', evidence: 'x' },
    { who: 'jia', mode: 'parasite', evidence: 'y' },
    { who: 'yi', mode: 'clone', evidence: 'z' },
  ];
  const s = summarize(finds);
  ok(s.total === 3, '总数对');
  ok(s.byMode.parasite.count === 2 && s.byMode.parasite.people.length === 2, 'parasite 两次、两个人');
  ok(typeof s.byMode.parasite.note === 'string' && s.byMode.parasite.note.length > 4, '每类带一句人话解释');
  ok(s.entropy > 0 && s.entropy <= 1, '熵在 (0,1]');
  ok(summarize([]).total === 0 && Object.keys(summarize([]).byMode).length === 0, '空输入不编类');
}

console.log('');
if (fails.length) {
  console.log('failmode: ' + pass + ' passed / ' + fails.length + ' failed');
  console.log('失败项：' + fails.join(' | '));
  process.exitCode = 1;
} else {
  console.log('failmode: ' + pass + ' passed / 0 failed');
}

// 接进 node --test：断言散在上面的 console 里，这里只把它折成一个可失败的用例。
test("毁灭分类学：八类各一次，熵的边界也对", () => {
  assert.equal(fails.length, 0, '失败项：' + fails.join(' | '));
});
