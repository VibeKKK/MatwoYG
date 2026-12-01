// 快档闸门的性质测试：它要便宜到可以被随手跑，但便宜不能靠「少查关键的事」。
// 这里断言的是三件判据，而不是输出排版：
//   ① 新源码没进 git 会被点名（历史上抓到过 3 次，别人 clone 下来就 ERR_MODULE_NOT_FOUND）
//   ② 动过的文件语法错会让它变红（而且红在 syntax-touched 这一步）
//   ③ 它不偷偷跑测试与 e2e —— 那是全量闸门的职责，快档越权就等于每次写一行都花 500s
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { runQuick } from '../lib/gate.mjs';

const NL = String.fromCharCode(10);
let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + ' — ' + (e && e.message)); }
}
async function ta(name, fn) {
  try { await fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + ' — ' + (e && e.message)); }
}

function tmpRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-quick-'));
  const g = (args) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  g(['init', '-q']);
  g(['config', 'user.email', 'a@b.c']);
  g(['config', 'user.name', 't']);
  fs.writeFileSync(path.join(dir, 'a.mjs'), 'export const a = 1;' + NL);
  g(['add', '.']);
  g(['commit', '-qm', 'init']);
  return dir;
}

const clean = tmpRepo();
await ta('干净的仓库：三步全绿、ok 为真、带 quick 标记', async () => {
  const r = await runQuick(clean);
  assert.equal(r.ok, true, '干净仓库不该红：' + JSON.stringify(r.failed));
  assert.equal(r.quick, true);
  assert.equal(r.steps.length, 3);
  assert.deepEqual(r.steps.map((s) => s.name), ['untracked-src', 'syntax-touched', 'dirty']);
  assert.ok(r.elapsedMs >= 0);
});

await ta('新源码没进 git → 点名且判红，但快档照跑完（不是语法错，也不是能忽略的事）', async () => {
  const dir = tmpRepo();
  fs.writeFileSync(path.join(dir, 'fresh.mjs'), 'export const b = 2;' + NL);
  const r = await runQuick(dir);
  const u = r.steps.find((s) => s.name === 'untracked-src');
  assert.ok(/fresh\.mjs/.test(u.detail), '要点名 fresh.mjs，实际：' + u.detail);
  // 2026-11-30 改：原来这里断言 u.ok === true，理由是「未进 git 不算语法错」。
  // 但 ok 的语义是「这一步有没有发现问题」，不是「这是不是语法错」——
  // 屏幕上 ✓ 着报「2 个新源码还没进 git」，新人看见勾就以为没事
  // （ONBOARDING 实测：一个从没听过 MG 的 agent 五分钟就撞上了）。
  // 真正该保住的是「快档不因它停下」：下面两条断言守这一点。
  assert.equal(u.ok, false, '点名了就必须判红，不能绿着报问题');
  assert.equal(r.ok, false, '有红步时整体就不是 ok');
  assert.equal(r.steps.length, 3, '三步都要跑完，不许半路停');
  assert.ok(r.steps.find((s) => s.name === 'syntax-touched').ok, 'syntax-touched 照跑且通过');
});

await ta('动过的文件语法错 → 红在 syntax-touched，并且报出文件名', async () => {
  const dir = tmpRepo();
  fs.writeFileSync(path.join(dir, 'broken.mjs'), 'export function f( {' + NL);
  const r = await runQuick(dir);
  assert.equal(r.ok, false, '语法错必须红');
  assert.ok(r.failed.includes('syntax-touched'), '红点该落在 syntax-touched：' + JSON.stringify(r.failed));
  const s = r.steps.find((x) => x.name === 'syntax-touched');
  assert.ok(/broken\.mjs/.test(s.detail), '要点名 broken.mjs：' + s.detail);
});

await ta('已跟踪文件被改后语法错也抓得到（不是只看未跟踪）', async () => {
  const dir = tmpRepo();
  fs.writeFileSync(path.join(dir, 'a.mjs'), 'export const a = ;' + NL);
  const r = await runQuick(dir);
  assert.equal(r.ok, false);
  assert.ok(/a\.mjs/.test(r.steps.find((x) => x.name === 'syntax-touched').detail));
});

await ta('.atw/ 下的运行时脚本不算源码（否则快档会被探针拖慢）', async () => {
  const dir = tmpRepo();
  fs.mkdirSync(path.join(dir, '.atw'));
  fs.writeFileSync(path.join(dir, '.atw', 'probe.mjs'), 'export const p = ;' + NL);
  const r = await runQuick(dir);
  assert.equal(r.ok, true, '.atw 里的语法错不该让快档红');
  const u = r.steps.find((x) => x.name === 'untracked-src');
  assert.ok(!/probe\.mjs/.test(u.detail), '.atw 不该被列成新源码：' + u.detail);
});

t('源码守卫：快档不跑测试、不跑 e2e、不跑验收五层', () => {
  const src = fs.readFileSync(new URL('../lib/gate.mjs', import.meta.url), 'utf8');
  const i = src.indexOf('export async function runQuick');
  assert.ok(i > 0, '找不到 runQuick');
  const body = src.slice(i);
  assert.ok(!/runE2E/.test(body), '快档不许跑 e2e');
  assert.ok(!/testTimeoutMs|spawnSync\('node', \['test\/all/.test(body), '快档不许跑全量测试');
  assert.ok(/Promise\.all/.test(body), '语法检查必须并发，否则 Windows 上 40 个文件就 3s');
});

console.log('');
console.log('gate_quick: ' + pass + ' pass / ' + fail + ' fail');
if (fail) process.exit(1);
