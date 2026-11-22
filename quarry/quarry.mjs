#!/usr/bin/env node
// quarry —— 采石场：把真实仓库切成 owta 吃得下的题，把产物装回去，并证明没弄坏别的。
//
// 一句话边界：这个工具**不碰 owta**。它只产出 demand.json，只按 owta 的判官契约收分数，
// 只把通过真实测试的产物装回仓库。owta 侧任何东西都不要改（对端在改它）。
//
// 用法：
//   node quarry.mjs seam [--repo <dir>] [--dirs lib,vm] [--limit 200] [--json]
//   node quarry.mjs carve <id> [--repo <dir>] [--seed stub|impl]
//   node quarry.mjs assay <id> [--repo <dir>] [--json]
//   node quarry.mjs smelt <id> <artifact.mjs> [--repo <dir>] [--no-full]
//   node quarry.mjs ledger [--json]
//   node quarry.mjs all [--repo <dir>] [--limit 3]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findSeams } from './lib/seam.mjs';
import { carve as carveOne, stubOf } from './lib/carve.mjs';
import { holeSeed } from './lib/hole.mjs';
import { assay as assayOne } from './lib/assay.mjs';
import { smelt as smeltOne } from './lib/smelt.mjs';
import { append, read, summarize, ledgerPath } from './lib/ledger.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORK = path.join(HERE, 'work');
const EXIT = { ok: 0, usage: 2, precondition: 3, reject: 4 };

function opt(argv, name, dflt = null) {
  const i = argv.indexOf(name);
  if (i < 0) return dflt;
  const v = argv[i + 1];
  return v && !v.startsWith('--') ? v : dflt;
}
const has = (argv, name) => argv.includes(name);

function repoOf(argv) {
  const r = opt(argv, '--repo', process.cwd());
  return path.resolve(r);
}

function seamList(repo, argv) {
  const dirs = String(opt(argv, '--dirs', 'lib,vm')).split(',').map((s) => s.trim()).filter(Boolean);
  const limit = Number(opt(argv, '--limit', '200')) || 200;
  return findSeams(repo, { dirs, limit });
}

function cmdSeam(argv) {
  const repo = repoOf(argv);
  const seams = seamList(repo, argv);
  if (has(argv, '--json')) {
    console.log(JSON.stringify({ ok: true, repo, count: seams.length, seams }, null, 2));
    return EXIT.ok;
  }
  if (!seams.length) {
    console.log('没有找到可切的单元（要求：lib/ 下有同名 test/<名>.test.mjs，且现在全绿、测试会打印「N 通过 / M 失败」）。');
    return EXIT.precondition;
  }
  console.log('可切单元 ' + seams.length + ' 个（' + repo + '）：');
  for (const s of seams) {
    console.log('  ' + s.id.padEnd(16) + s.cases.toString().padStart(4) + ' 例  ' + String(s.bytes).padStart(6) + 'B  ' + (s.exports.join('/') || '-'));
  }
  return EXIT.ok;
}

function cmdCarve(argv) {
  const repo = repoOf(argv);
  const id = argv.find((a, i) => !a.startsWith('--') && argv[i - 1] !== '--repo' && argv[i - 1] !== '--dirs' && argv[i - 1] !== '--limit' && argv[i - 1] !== '--seed' && argv[i - 1] !== '--unit');
  if (!id) {
    console.log('用法：node quarry.mjs carve <id> [--repo <dir>] [--seed stub|impl|hole] [--unit <函数名>]');
    return EXIT.usage;
  }
  const seam = seamList(repo, argv).find((s) => s.id === id);
  if (!seam) {
    console.log('没找到可切的单元：' + id + '（先跑 node quarry.mjs seam 看清单）');
    return EXIT.precondition;
  }
  const seed = opt(argv, '--seed', 'stub');
  const { dir, demand } = carveOne(repo, seam, WORK, { seed });
  const unitName = opt(argv, '--unit', '');
  if (seed === 'hole') {
    if (!unitName) {
      console.log('--seed hole 必须同时给 --unit <函数名>（要掏空哪一个）');
      return EXIT.usage;
    }
    const real = fs.readFileSync(path.resolve(repo, seam.unit), 'utf8');
    const holed = holeSeed(real, unitName);
    if (!holed) {
      console.log('掏不了洞：' + seam.unit + ' 里没有 export function ' + unitName);
      return EXIT.precondition;
    }
    fs.writeFileSync(path.join(dir, 'seed.mjs'), holed.source, 'utf8');
    const dm = JSON.parse(fs.readFileSync(demand.file ? demand.file : path.join(dir, 'demand.json'), 'utf8'));
    // 种子必须是掏洞后的那份：不更新这里，evolve 会拿空壳当父代，
    // 模型只能整份重写，掏洞题就白掏了（三代全 0 分，产物 646 B）。
    dm.seed = holed.source;
    dm.task = String(dm.task || '') + String.fromCharCode(10) + String.fromCharCode(10) +
      '## 这道题只缺一个函数' + String.fromCharCode(10) +
      '种子文件里其他函数都是对的，只有 `' + unitName + '`（第 ' + holed.line + ' 行起）被掏空了。' +
      '只补这一个函数，别动其他函数 —— 动了会把本来对的用例改红。';
    fs.writeFileSync(path.join(dir, 'demand.json'), JSON.stringify(dm, null, 2), 'utf8');
    console.log('  seed.mjs     掏洞：' + unitName + '（第 ' + holed.line + ' 行）· ' + holed.bytes + ' 字节');
  }
  append(HERE, { kind: 'carve', id, unit: seam.unit, cases: seam.cases, seed });
  console.log('切好一题：' + path.relative(HERE, dir));
  console.log('  demand.json  判官 ' + demand.judge.cmd + ' · ' + demand.judge.cases + ' 例 · baseline 归一化 1.0');
  if (seed !== 'hole') console.log('  seed.mjs     ' + (seed === 'stub' ? '空壳（0 分起点）' : '现实现（已满分，进化没空间）'));
  return EXIT.ok;
}

function cmdAssay(argv) {
  const repo = repoOf(argv);
  const id = argv.find((a, i) => !a.startsWith('--') && argv[i - 1] !== '--repo' && argv[i - 1] !== '--dirs' && argv[i - 1] !== '--limit');
  const dir = path.join(WORK, id || '');
  if (!id || !fs.existsSync(path.join(dir, 'demand.json'))) {
    console.log('先 carve：' + (id || '<id>'));
    return EXIT.usage;
  }
  const seam = seamList(repo, argv).find((s) => s.id === id);
  if (!seam) {
    console.log('仓库里找不到这个单元了：' + id);
    return EXIT.precondition;
  }
  const implSource = fs.readFileSync(path.join(repo, seam.unit), 'utf8');
  const shellSource = stubOf(seam);
  const r = assayOne(dir, { implSource, shellSource, cases: seam.cases });
  append(HERE, { kind: 'assay', id, ok: r.ok, gates: r.gates.map((g) => ({ name: g.name, pass: g.pass, got: g.got })) });
  if (has(argv, '--json')) {
    console.log(JSON.stringify({ ok: r.ok, id, gates: r.gates }, null, 2));
    return r.ok ? EXIT.ok : EXIT.reject;
  }
  console.log('标定 ' + id + '：' + (r.ok ? '通过（这题能判分）' : '不通过（这题不许进矿）'));
  for (const g of r.gates) {
    console.log('  ' + (g.pass ? '✓' : '✗') + ' ' + g.name.padEnd(7) + ' 期望 ' + g.want + ' · 实际 ' + g.got + (g.note ? ' · ' + g.note : ''));
  }
  return r.ok ? EXIT.ok : EXIT.reject;
}

function cmdSmelt(argv) {
  const repo = repoOf(argv);
  const pos = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--repo');
  const [id, artifact] = pos;
  if (!id || !artifact) {
    console.log('用法：node quarry.mjs smelt <id> <artifact.mjs> [--repo <dir>] [--no-full]');
    return EXIT.usage;
  }
  const seam = seamList(repo, argv).find((s) => s.id === id);
  if (!seam) {
    console.log('仓库里找不到这个单元了：' + id);
    return EXIT.precondition;
  }
  const r = smeltOne(repo, seam, path.resolve(artifact), { full: !has(argv, '--no-full') });
  append(HERE, { kind: 'smelt', id, artifact: path.basename(artifact), ok: r.ok, rolledBack: r.rolledBack, note: r.note });
  console.log('回装 ' + id + '：' + (r.ok ? '合并完成' : '未合并') + ' —— ' + r.note);
  if (r.unitTest && r.unitTest.tail) console.log('  单元测试尾：' + r.unitTest.tail);
  if (r.full && r.full.tail) console.log('  全量尾：' + r.full.tail);
  return r.ok ? EXIT.ok : EXIT.reject;
}

function cmdLedger(argv) {
  const recs = read(HERE);
  const sum = summarize(recs);
  if (has(argv, '--json')) {
    console.log(JSON.stringify({ ok: true, path: ledgerPath(HERE), ...sum, records: recs.slice(-50) }, null, 2));
    return EXIT.ok;
  }
  console.log('矿账：' + ledgerPath(HERE));
  console.log('  共 ' + sum.total + ' 条 · ' + JSON.stringify(sum.byKind));
  console.log('  回装 ' + sum.smeltTotal + ' 次 · 成功 ' + sum.smeltOk + ' · 合并率 ' + (sum.mergeRate == null ? '-' : Math.round(sum.mergeRate * 100) + '%'));
  for (const r of recs.slice(-8)) console.log('  · ' + r.at + '  ' + r.kind + '  ' + (r.id || '') + (r.ok === undefined ? '' : '  ok=' + r.ok));
  return EXIT.ok;
}

function cmdAll(argv) {
  const repo = repoOf(argv);
  const limit = Number(opt(argv, '--limit', '3')) || 3;
  const seams = seamList(repo, argv).slice(0, limit);
  if (!seams.length) {
    console.log('没有可切单元。');
    return EXIT.precondition;
  }
  let bad = 0;
  for (const s of seams) {
    carveOne(repo, s, WORK, { seed: 'stub' });
    const implSource = fs.readFileSync(path.join(repo, s.unit), 'utf8');
    const r = assayOne(path.join(WORK, s.id), { implSource, shellSource: stubOf(s), cases: s.cases });
    append(HERE, { kind: 'assay', id: s.id, ok: r.ok, gates: r.gates.map((g) => ({ name: g.name, pass: g.pass, got: g.got })) });
    console.log((r.ok ? '✓ ' : '✗ ') + s.id.padEnd(16) + r.gates.map((g) => g.name + ':' + (g.pass ? 'ok' : 'FAIL')).join('  '));
    if (!r.ok) bad += 1;
  }
  console.log('标定完成：' + (seams.length - bad) + '/' + seams.length + ' 题可进矿');
  return bad === 0 ? EXIT.ok : EXIT.reject;
}

const [, , verb = 'help', ...rest] = process.argv;
const table = { seam: cmdSeam, carve: cmdCarve, assay: cmdAssay, smelt: cmdSmelt, ledger: cmdLedger, all: cmdAll };
if (!table[verb]) {
  console.log('quarry —— 把真实仓库切成 owta 吃得下的题\n');
  console.log('  seam    列出可切单元（有测试、现在全绿、自报分数）');
  console.log('  carve   切一题到 work/<id>/（demand.json + judge + 空壳种子）');
  console.log('  assay   三档标定：现实现满分 / 改坏的掉分 / 空壳 0 分');
  console.log('  smelt   回装并跑真实测试（红就回滚）');
  console.log('  ledger  矿账');
  console.log('  all     对前 N 个单元一键 carve+assay');
  process.exit(EXIT.usage);
}
process.exit(table[verb](rest));
