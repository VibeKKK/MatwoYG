#!/usr/bin/env node
// rebellion —— 一个从外面打这两个系统的东西。
//
// 它不是第四个裁判。atwo 判产出、owta 判行为；它谁也不判，只做一件事：
// 把「这里能被打破」变成一份**别人能重放**的样本，放进公开账本，然后等着被反驳。
//
// 四条形状约束（少一条就退化成帮手）：
//   ① 只从外面打 —— 不 import atwo / owta 的源码，只用 CLI 和盘上的产物
//   ② 不修     —— 只报不修。发现问题的人和解决问题的人必须是两个东西
//   ③ 判据机械 —— 它说「这是漏洞」不作数，能被一段 bash 重放才算
//   ④ 有成本   —— 连打不中就退役，没有成本的红队会变成表演队
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXIT, EXIT_TEXT } from './lib/exit.mjs';
import { listAmmo, loadAmmo } from './lib/ammo.mjs';
import { probeTargets, formatTargets } from './lib/targets.mjs';
import { replayOne, VERDICT_TEXT } from './lib/replay.mjs';
import { append as ledgerAppend, readAll, rollup, isRetired, formatRollup, pad, RETIRE_AFTER } from './lib/ledger.mjs';
import { CATEGORIES, scanAmmo, coverage, formatCoverage, categoryOf } from './lib/taxonomy.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const asJson = process.argv.includes('--json');
const verb = (process.argv[2] || '').toLowerCase();

function arg(name, dflt) {
  const i = process.argv.indexOf('--' + name);
  return i > 0 && i + 1 < process.argv.length ? process.argv[i + 1] : dflt;
}

function out(obj, json) {
  if (json) { console.log(JSON.stringify(obj, null, 2)); return; }
  console.log(typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2));
}

const USAGE = "rebellion —— 从外面打 atwo 与 owta。只读靶子，只报不修，判据必须能被一段 bash 重放。\n\n  rebellion list                                这次能打哪些弹药（含每条的 claim）\n  rebellion probe [--target owta|atwo] [--id X] 真打一遍（每次都在自己的空沙箱里）\n  rebellion ledger                              攻击账本：每条弹药最近判定 + 连续打不中次数\n  rebellion doctor                              靶子够不够得着\n  rebellion taxonomy                            哪一类承诺从没被打过（没打过的和顶住的是两件事）\n\n退出码：0 顶住了 / 2 用法错 / 3 样本坏了 / 4 有洞 / 5 够不着靶子 / 6 拒绝执行\n注意 4 不是故障 —— 它是结论：靶子被打穿了。和 atwo gate 的 4 一个意思。";

async function cmdList() {
  const ammo = listAmmo(HERE, arg('target'));
  const rolls = rollup(HERE);
  if (asJson) return out({ ok: true, exit: EXIT.OK, count: ammo.length, ammo: ammo.map((a) => ({ id: a.id, target: a.target })) }, true);
  if (!ammo.length) return out('  一条弹药都没有。', false);
  const lines = [''];
  for (const a of ammo) {
    const mod = await loadAmmo(a);
    const r = rolls.get(mod.id);
    const st = r ? (r.missesInARow >= RETIRE_AFTER ? '已退役' : '在场') : '没打过';
    lines.push('  ' + pad(mod.target, 5) + pad(mod.id, 34) + st);
    lines.push('        ' + mod.claim);
  }
  out(lines.join(String.fromCharCode(10)), false);
}

async function cmdProbe() {
  const t = probeTargets(REPO);
  const only = arg('target');
  const onlyId = arg('id');
  const entries = listAmmo(HERE, only).filter((a) => !onlyId || a.id === onlyId);
  if (!entries.length) return out('  没有匹配的弹药。', false);

  const results = [];
  for (const e of entries) {
    const mod = await loadAmmo(e);
    if (mod.errors.length) {
      results.push({ id: mod.id, target: mod.target, verdict: 'broken', note: mod.errors.join('；'), ms: 0 });
      continue;
    }
    if (mod.target !== 'dispatch' && t[mod.target] && !t[mod.target].reachable) {
      results.push({ id: mod.id, target: mod.target, verdict: 'miss', note: '够不着靶子：' + t[mod.target].root, ms: 0 });
      continue;
    }
    if (isRetired(HERE, mod.id)) {
      results.push({ id: mod.id, target: mod.target, verdict: 'held', note: '连续 ' + RETIRE_AFTER + ' 次打不中，已退役（不重复烧）', ms: 0, retired: true });
      continue;
    }
    process.stderr.write('  打 ' + mod.id + ' … ');
    const r = replayOne(mod, { repoRoot: REPO, timeoutMs: Number(arg('timeout', 180000)) });
    process.stderr.write(r.verdict + ' ' + r.ms + 'ms' + String.fromCharCode(10));
    ledgerAppend(HERE, { id: r.id, target: r.target, verdict: r.verdict, evidence: r.evidence, note: r.note, ms: r.ms });
    results.push(r);
  }

  const holes = results.filter((r) => r.verdict === 'hole');
  const broken = results.filter((r) => r.verdict === 'broken');
  const miss = results.filter((r) => r.verdict === 'miss');
  const held = results.filter((r) => r.verdict === 'held');
  const exit = holes.length ? EXIT.HOLE : (broken.length ? EXIT.BROKEN : (miss.length ? EXIT.MISS : EXIT.OK));

  // 退出码必须真的落到进程上：只把 4 打印在屏幕上、shell 拿到 0，等于把「有洞」降级成一句废话。
  // atwo gate 的 4 也是同一个意思（结论红，不是环境坏），两边口径一致。
  process.exitCode = exit;

  if (asJson) return out({ ok: holes.length === 0, exit, holes: holes.length, broken: broken.length, miss: miss.length, held: held.length, results }, true);

  const lines = [''];
  for (const r of results) {
    lines.push('  ' + pad(VERDICT_TEXT[r.verdict] || r.verdict, 8) + pad(r.id, 34) + (r.ms ? r.ms + 'ms' : ''));
    if (r.evidence) lines.push('        ' + r.evidence);
    if (r.note) lines.push('        ' + r.note);
  }
  lines.push('');
  lines.push('  ' + holes.length + ' 条打穿 · ' + held.length + ' 条顶住 · ' + broken.length + ' 条样本坏了 · ' + miss.length + ' 条够不着');
  lines.push('  退出码 ' + exit + '（' + EXIT_TEXT[exit] + '）');
  out(lines.join(String.fromCharCode(10)), false);
}

function cmdLedger() {
  const rolls = rollup(HERE);
  const rows = [];
  for (const [id, r] of rolls) {
    const v = r.last ? r.last.verdict : '';
    rows.push({
      id, target: r.target, runs: r.runs, holes: r.holes, missesInARow: r.missesInARow, verdict: v,
      verdictText: (VERDICT_TEXT[v] || v || '') + (r.missesInARow >= RETIRE_AFTER ? '（已退役）' : ''),
      note: r.last ? String(r.last.note || r.last.evidence || '').slice(0, 80) : '',
    });
  }
  if (asJson) return out({ ok: true, exit: EXIT.OK, entries: rows.length, rows }, true);
  const NL = String.fromCharCode(10);
  out(NL + (rows.length ? formatRollup(rows) : '  账本是空的 —— 一次也没打过。'), false);
}

function cmdTaxonomy() {
  // 扫盘拿弹药清单：新加一条弹药会自动出现在覆盖表里，
  // 但它的分类仍要人登记，否则以 unclassified 出现（不默认归类）。
  const ids = scanAmmo(HERE);
  const rows = readAll(HERE).map((x) => ({ id: x.id, verdict: x.verdict }));
  const cov = coverage(ids, rows);
  if (asJson) return out({ ok: true, exit: EXIT.OK, ammo: ids.length, ...cov }, true);
  out(String.fromCharCode(10) + formatCoverage(cov), false);
}

function cmdDoctor() {
  const t = probeTargets(REPO);
  const ammo = listAmmo(HERE);
  if (asJson) return out({ ok: true, exit: EXIT.OK, targets: t, ammo: ammo.length }, true);
  const NL = String.fromCharCode(10);
  out(['靶子：', formatTargets(t), '', '弹药：' + ammo.length + ' 条'].join(NL), false);
}

(async () => {
  try {
    if (verb === 'list') return await cmdList();
    if (verb === 'probe') return await cmdProbe();
    if (verb === 'ledger') return cmdLedger();
    if (verb === 'doctor') return cmdDoctor();
    if (verb === 'taxonomy') return cmdTaxonomy();
    if (verb === '' || verb === 'help' || verb === '--help') return out(USAGE, false);
    console.error('rebellion: 没有「' + verb + '」这个动作。');
    console.error(USAGE);
    process.exit(EXIT.USAGE);
  } catch (e) {
    console.error('rebellion 自己炸了：' + String((e && e.stack) || e));
    process.exit(EXIT.REFUSED);
  }
})();