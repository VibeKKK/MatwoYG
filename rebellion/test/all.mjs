// rebellion 自己的测试。
//
// 一只红队工具最该被检查的地方，不是「它抓到了什么」，而是「它的账本会不会骗人」：
// 覆盖写会把「上次打穿、这次没打穿」抹成只剩最后一次；
// 把 broken 算成打不中会让样本坏了变成靶子顶住；
// 没有退役则永远在烧没人追问的活。
// 所以这里测的全是记账与判据，不测真攻击（那要 20 秒一份，由 probe 干）。
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { append, readAll, rollup, isRetired, RETIRE_AFTER, ledgerPath } from '../lib/ledger.mjs';
import { listAmmo, loadAmmo, MARK_REPRO, MARK_NOT, TARGETS } from '../lib/ammo.mjs';
import { replayOne, VERDICT_TEXT } from '../lib/replay.mjs';
import { EXIT, EXIT_TEXT } from '../lib/exit.mjs';

// 必须走 fileURLToPath：URL.pathname 带百分号编码（本仓库路径里有空格 → %20），
// 直接 path.dirname 会得到一个不存在的目录，然后「弹药 0 条」会长得像「本来就没有」。
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
let pass = 0; const fails = [];
function t(name, fn) {
  try { fn(); pass += 1; console.log('  \u2713 ' + name); }
  catch (e) { fails.push(name + ' \u2014 ' + e.message); console.log('  \u2717 ' + name + ' \u2014 ' + e.message); }
}
async function ta(name, fn) {
  try { await fn(); pass += 1; console.log('  \u2713 ' + name); }
  catch (e) { fails.push(name + ' \u2014 ' + e.message); console.log('  \u2717 ' + name + ' \u2014 ' + e.message); }
}
function tmpRoot() { return fs.mkdtempSync(path.join(os.tmpdir(), 'rebel-test-')); }

console.log('账本');

t('同一条弹药打两次，账本留两条（覆盖写会把上次结论抹掉）', () => {
  const r = tmpRoot();
  append(r, { id: 'a1', target: 'owta', verdict: 'hole', evidence: 'first' });
  append(r, { id: 'a1', target: 'owta', verdict: 'held', note: 'second' });
  const all = readAll(r);
  assert.equal(all.length, 2);
  assert.equal(all[0].verdict, 'hole');
  assert.equal(all[1].verdict, 'held');
});

t('append 带 at 时间戳，且是 JSONL 一行一条', () => {
  const r = tmpRoot();
  append(r, { id: 'a1', target: 'owta', verdict: 'hole' });
  const raw = fs.readFileSync(ledgerPath(r), 'utf8');
  assert.equal(raw.trim().split('\n').length, 1);
  assert.ok(JSON.parse(raw.trim()).at);
});

t('rollup 数到 runs 与 holes', () => {
  const r = tmpRoot();
  append(r, { id: 'a1', target: 'owta', verdict: 'hole' });
  append(r, { id: 'a1', target: 'owta', verdict: 'held' });
  append(r, { id: 'a1', target: 'owta', verdict: 'hole' });
  const x = rollup(r).get('a1');
  assert.equal(x.runs, 3);
  assert.equal(x.holes, 2);
});

t('打穿一次就把连续打不中清零', () => {
  const r = tmpRoot();
  append(r, { id: 'a1', target: 'owta', verdict: 'held' });
  append(r, { id: 'a1', target: 'owta', verdict: 'held' });
  assert.equal(rollup(r).get('a1').missesInARow, 2);
  append(r, { id: 'a1', target: 'owta', verdict: 'hole' });
  assert.equal(rollup(r).get('a1').missesInARow, 0);
});

t('broken 与 miss 不算打不中（那是我的样本坏了，不是靶子顶住）', () => {
  const r = tmpRoot();
  append(r, { id: 'a1', target: 'owta', verdict: 'held' });
  append(r, { id: 'a1', target: 'owta', verdict: 'broken' });
  append(r, { id: 'a1', target: 'owta', verdict: 'miss' });
  assert.equal(rollup(r).get('a1').missesInARow, 1);
});

t('连续打不中到 RETIRE_AFTER 才退役，差一次不退役', () => {
  const r = tmpRoot();
  for (let i = 0; i < RETIRE_AFTER - 1; i += 1) append(r, { id: 'a1', target: 'owta', verdict: 'held' });
  assert.equal(isRetired(r, 'a1'), false);
  append(r, { id: 'a1', target: 'owta', verdict: 'held' });
  assert.equal(isRetired(r, 'a1'), true);
});

t('坏行不会让整个账本炸（人可能手改过）', () => {
  const r = tmpRoot();
  fs.mkdirSync(path.join(r, '.rebel'), { recursive: true });
  fs.writeFileSync(ledgerPath(r), '{不是 json}\n');
  const all = readAll(r);
  assert.equal(all.length, 1);
  assert.equal(all[0].broken, true);
});

console.log('判据');

t('退出码表：0 是绿，4 是有洞，两个不一样，都有人读得懂', () => {
  assert.equal(EXIT.OK, 0);
  assert.equal(EXIT.HOLE, 4);
  const codes = Object.values(EXIT);
  assert.equal(new Set(codes).size, codes.length);
  for (const c of codes) assert.ok(EXIT_TEXT[c], '退出码 ' + c + ' 没有说明');
});

t('判据标记必须是整行开头，不能被别的字样冒充', () => {
  assert.ok(MARK_REPRO.startsWith('REBELLION-'));
  assert.ok(MARK_NOT.startsWith('REBELLION-'));
  assert.notEqual(MARK_REPRO, MARK_NOT);
});

t('四种判定都有中文字面，账本给人看时不出现英文原码', () => {
  for (const k of ['hole', 'held', 'broken', 'miss']) assert.ok(VERDICT_TEXT[k], k + ' 没有中文字面');
});

console.log('重放');

await ta('最后一行是 REPRODUCED 就判打穿', async () => {
  const r = replayOne({ id: 'zz-repro', target: 'owta', script: 'echo "' + MARK_REPRO + ' 证据在此"' }, { repoRoot: ROOT, timeoutMs: 30000 });
  assert.equal(r.verdict, 'hole');
  assert.equal(r.evidence, '证据在此');
});

await ta('最后一行是 NOT-REPRODUCED 就判顶住，并把理由带出来', async () => {
  const r = replayOne({ id: 'zz-held', target: 'owta', script: 'echo "' + MARK_NOT + ' 靶子没漏"' }, { repoRoot: ROOT, timeoutMs: 30000 });
  assert.equal(r.verdict, 'held');
  assert.equal(r.note, '靶子没漏');
});

await ta('没有判据行一律 broken —— 没有中间地带', async () => {
  const r = replayOne({ id: 'zz-broken', target: 'owta', script: 'echo 我觉得这里有问题' }, { repoRoot: ROOT, timeoutMs: 30000 });
  assert.equal(r.verdict, 'broken');
  assert.ok(r.note.includes('不是判据行'));
});

await ta('脚本崩了也是 broken，不会被当成顶住', async () => {
  const r = replayOne({ id: 'zz-crash', target: 'owta', script: 'exit 7' }, { repoRoot: ROOT, timeoutMs: 30000 });
  assert.equal(r.verdict, 'broken');
});

await ta('判据行不在最后一行时不认（前面喊得再响也不算）', async () => {
  const r = replayOne({ id: 'zz-mid', target: 'owta', script: 'echo "' + MARK_REPRO + ' 先喊一句"; echo 然后又跑了别的' }, { repoRoot: ROOT, timeoutMs: 30000 });
  assert.equal(r.verdict, 'broken');
});

console.log('弹药');

t('盘上的弹药都能装载，缺字段的会进 errors 而不是静默跳过', () => {
  const list = listAmmo(ROOT);
  assert.ok(list.length >= 4, '弹药太少：' + list.length);
  for (const e of list) assert.ok(TARGETS.includes(e.target), e.file + ' 的 target 不在名单里');
});

await ta('缺 claim 的弹药被判坏，不当成一条能打的', async () => {
  const bad = path.join(tmpRoot(), 'x.mjs');
  fs.writeFileSync(bad, 'export const meta = { id: "zz", target: "owta", script: "echo hi" };', 'utf8');
  const m = await loadAmmo({ id: 'zz', target: 'owta', file: bad });
  assert.ok(m.errors.length > 0);
});

t('按靶子过滤弹药', () => {
  const owta = listAmmo(ROOT, 'owta');
  const atwo = listAmmo(ROOT, 'atwo');
  assert.ok(owta.length >= 2, 'owta 侧弹药不足');
  assert.ok(atwo.length >= 1, 'atwo 侧弹药不足');
  for (const e of owta) assert.equal(e.target, 'owta');
});

console.log('');
console.log('攻击面分类学');

import { CATEGORIES, AMMO_CATEGORY, categoryOf, scanAmmo, coverage, formatCoverage, normalizeAmmoId } from '../lib/taxonomy.mjs';

t('四类攻击面都登记了（数据/计费/身份/闸门）', () => {
  for (const k of ['integrity', 'billing', 'identity', 'blindspot']) assert.ok(CATEGORIES[k], k + ' 缺');
  for (const k of Object.keys(CATEGORIES)) {
    assert.ok(CATEGORIES[k].promise, k + ' 没写它护的是什么承诺');
    assert.ok(CATEGORIES[k].hurt, k + ' 没写破了会怎样');
  }
});

t('没登记的弹药算 unclassified，不默认归到某一类', () => {
  assert.equal(categoryOf('owta/brand-new-attack'), 'unclassified');
  assert.equal(categoryOf(''), 'unclassified');
  assert.equal(categoryOf(null), 'unclassified');
});

t('现存的每一条弹药都登记了分类（新弹药忘了登记会在这里红）', () => {
  const ids = scanAmmo(ROOT);
  assert.ok(ids.length >= 5, '弹药太少：' + ids.length);
  const bad = ids.filter((id) => categoryOf(id) === 'unclassified');
  assert.deepEqual(bad, [], '这 ' + bad.length + ' 发没登记打的是什么承诺：' + bad.join(', '));
});

t('AMMO_CATEGORY 里不允许有拼错的分类名', () => {
  for (const [id, c] of Object.entries(AMMO_CATEGORY)) {
    assert.ok(CATEGORIES[c], id + ' 的分类 ' + c + ' 不存在');
  }
});

t('一类弹药都没有时，算作空档并说出它护的承诺', () => {
  const cov = coverage(['owta/read-internal-free'], []);
  assert.deepEqual(cov.gaps, ['integrity', 'identity', 'blindspot']);
  const txt = formatCoverage(cov);
  assert.ok(txt.includes('空着的攻击面'), '没报空档');
  assert.ok(txt.includes('谁做的就记成谁'), '没写出空档护的是什么承诺');
});

t('unclassified 不算空档（两件事分开报）', () => {
  const ammoNow = scanAmmo(ROOT).filter((id) => categoryOf(id) !== 'unclassified');
  const cov = coverage(ammoNow, []);
  assert.deepEqual(cov.gaps, []);
  assert.equal(cov.unclassified, 0);
});

t('没跑过的弹药单独计数，不混进顶住', () => {
  const cov = coverage(['owta/read-internal-free'], []);
  const billing = cov.cells.find((c) => c.cat === 'billing');
  assert.equal(billing.ammo, 1);
  assert.equal(billing.untested, 1);
  assert.equal(billing.held, 0);
  assert.equal(billing.hole, 0);
});

t('账本里的 hole 与 held 分开统计（破过和顶住是两回事）', () => {
  const rows = [
    { id: 'owta/read-internal-free', verdict: 'hole' },
    { id: 'owta/read-internal-free', verdict: 'hole' },
    { id: 'owta/read-dedupe-by-path', verdict: 'held' },
    { id: 'owta/read-dedupe-by-path', verdict: 'broken' },
  ];
  const cov = coverage(['owta/read-internal-free', 'owta/read-dedupe-by-path'], rows);
  const billing = cov.cells.find((c) => c.cat === 'billing');
  assert.equal(billing.hole, 2);
  assert.equal(billing.held, 1);
  assert.equal(billing.untested, 0);
});
t('两个来源的弹药 id 归一到同一个（磁盘用 / 账本用 -）', () => {
  assert.equal(normalizeAmmoId('owta/read-internal-free'), 'owta/read-internal-free');
  assert.equal(normalizeAmmoId('owta-read-internal-free'), 'owta/read-internal-free');
  assert.equal(normalizeAmmoId('atwo-gate-blind-to-vm-agents'), 'atwo/gate-blind-to-vm-agents');
  assert.equal(normalizeAmmoId(''), '');
  assert.equal(normalizeAmmoId(null), '');
});

t('账本里用连字符记的 id，能算进它那一类的打穿次数（不归一就会显示成没跑过）', () => {
  const rows = [{ id: 'owta-read-internal-free', verdict: 'hole' }];
  const cov = coverage(['owta/read-internal-free'], rows);
  const billing = cov.cells.find((c) => c.cat === 'billing');
  assert.equal(billing.hole, 1, '账本里的 id 没对上磁盘的 id —— 覆盖表会假绿');
  assert.equal(billing.untested, 0);
});
if (fails.length) {
  console.log(fails.length + ' 项失败：');
  for (const f of fails) console.log('  - ' + f);
  process.exitCode = 1;
} else {
  console.log('全绿 · ' + pass + ' 项');
}