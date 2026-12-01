// 「跑一代」和「进化」不是同一件事（2026-11-30）。
// 单代的 ascend 恒为 0，因为它压根没繁殖；历史上那批「0.0% → 0.0% · 1/1」的编年史
// 就是这么读出来的 —— 记录写着「没进步」，真相是「没开始」。
// 这一组锁三件事：mode 要如实标、单代不许判塌缩、单代不许多报轮次。
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const E = await import(pathToFileURL(path.join(ROOT, 'lib', 'evolve.mjs')).href);

let pass = 0;
const fails = [];
const ok = (cond, name, extra) => {
  if (cond) { pass += 1; console.log('  ✓ ' + name); }
  else { fails.push(name + (extra ? '（' + extra + '）' : '')); console.log('  ✗ ' + name + (extra ? ' — ' + extra : '')); }
};

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owta-mode-'));
  fs.writeFileSync(path.join(dir, 'judge.mjs'), [
    "import fs from 'node:fs';",
    'const src = fs.readFileSync(process.argv[2], "utf8");',
    'const good = /GOOD/.test(src);',
    'process.stdout.write(JSON.stringify({ passed: good ? 1 : 0, total: 1, fail: good ? [] : ["产物里没有 GOOD"] }) + "\\n");',
  ].join(String.fromCharCode(10)), 'utf8');
  const demand = {
    task: '让产物里出现 GOOD',
    __dir: dir,
    judge: { cmd: 'node judge.mjs {file}', file: 'artifact.mjs', cases: 1, timeoutMs: 20000 },
    baseline: 1,
    factory: false,
    seed: 'const v = "BAD";',
  };
  return { dir, demand };
}

// 变异算子：把 BAD 换成 GOOD。不调模型，只验编排逻辑。
const mutate = async (text) => String(text).replace('BAD', 'GOOD');

// ── 1) 单代 = 评估 ────────────────────────────────────────────
{
  const { dir, demand } = fixture();
  const r = await E.evolve({ root: dir, demand, gens: 1, pop: 2, mutate, useBank: false, chronicle: false });
  ok(r.mode === 'evaluate', 'gens=1 标成 evaluate（实测 ' + r.mode + '）');
  ok(r.rounds.length === 1, '单代只产 1 轮（实测 ' + r.rounds.length + '）');
  ok(r.ascend === 0, '单代 ascend 是 0 —— 但调用方要看 mode 才知道这是「没测」不是「没进步」');
  ok(r.collapsed === false, '单代不许判塌缩：那点分化是种子自己跟自己比');
  ok(r.bestEver.score === 0, '种子没变异 → 0 分（没繁殖就不该有更好的东西出现）');
}

// ── 2) 两代 = 真的进化 ────────────────────────────────────────
{
  const { dir, demand } = fixture();
  const r = await E.evolve({ root: dir, demand, gens: 2, pop: 2, mutate, useBank: false, chronicle: false });
  ok(r.mode === 'evolve', 'gens=2 标成 evolve（实测 ' + r.mode + '）');
  ok(r.rounds.length === 2, '两代产 2 轮（实测 ' + r.rounds.length + '）');
  ok(r.ascend === 1, '从 0 到满分 → ascend 1（实测 ' + r.ascend + '）');
  ok(r.beatDemand === true, '达标（实测 ' + r.beatDemand + '）');
  ok(r.collapsed === false, '达标时的低分化是收敛，不是塌缩');
  ok(r.bestEver.score === 1, '最好产物是满分（实测 ' + r.bestEver.score + '）');
}

// ── 3) mode 是必填字段，不是可选装饰 ──────────────────────────
{
  const { dir, demand } = fixture();
  const r = await E.evolve({ root: dir, demand, gens: 3, pop: 2, mutate, useBank: false, chronicle: false });
  ok(r.mode === 'evolve', 'gens=3 也是 evolve');
  ok(typeof r.mode === 'string' && r.mode.length > 0, 'mode 一直有值（调用方不许靠猜）');
  // 达标且两代不涨就收敛停 —— 3 代不一定真跑满 3 轮，这是设计，不是丢步。
  ok(r.rounds.length >= 2 && r.rounds.length <= 3, '收敛提前停也算正常（实测 ' + r.rounds.length + ' 轮）');
}

console.log('');
if (fails.length) {
  console.log('evolve_mode: ' + pass + ' 通过 / ' + fails.length + ' 失败');
  console.log('失败项：' + fails.join(' | '));
  process.exitCode = 1;
} else {
  console.log('evolve_mode: ' + pass + ' 通过 / 0 失败');
}

test('进化模式：单代是评估，多代才是进化', () => {
  assert.equal(fails.length, 0, '失败项：' + fails.join(' | '));
});
