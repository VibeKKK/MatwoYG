#!/usr/bin/env node
// 有债的世界：验证「死亡时先抵债、剩下的才给子代」在世界里的样子。
//
// 跑在世界副本里，不动真世界 o/：
//   node tools/debt-demo.mjs
//
// 做的事：
//   1. 把 o/ 整份拷到 .arena/debt-<时间戳>/world/o
//   2. 让 ag1 圈两块地（l1、l2）
//   3. 记两笔债：ag1 欠 ag2 100000（大头）、ag1 欠 ag0 500（小头）
//   4. 杀掉 ag1
//   5. 断言：l1 归 ag2（抵债）、l2 归 ag1 的子代（剩余继承）、债记 paid、墓碑记 debt
//
// 为什么要这个：lib/debt.mjs 有 39 条单元测试，killAgent 也有临时世界的端到端验证，
// 但「真实世界形状」的数据（28 个 agent、真实的父子关系、真实的 gate 文件）从没跑过。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OWTA = path.dirname(HERE);
const SRC = path.join(OWTA, 'o');

const imp = (rel) => import(pathToFileURL(path.join(OWTA, rel)).href);
const W = await imp('lib/world.mjs');
const LAND = await imp('lib/land.mjs');
const DEBT = await imp('lib/debt.mjs');

function cpDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const ent of fs.readdirSync(from, { withFileTypes: true })) {
    const s = path.join(from, ent.name);
    const d = path.join(to, ent.name);
    if (ent.isDirectory()) cpDir(s, d);
    else if (ent.isFile()) fs.copyFileSync(s, d);
  }
}

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const OUT = path.join(OWTA, '.arena', `debt-${stamp}`);
if (fs.existsSync(OUT)) {
  console.log('目录已存在，换一个时间戳重跑：' + OUT);
  process.exit(1);
}
cpDir(path.join(SRC, 'agents'), path.join(OUT, 'world', 'o', 'agents'));
cpDir(path.join(SRC, 'land'), path.join(OUT, 'world', 'o', 'land'));
for (const extra of ['.gate', '.meta.json', 'history.jsonl', 'steel.jsonl', 'agent-bets.json']) {
  const s = path.join(SRC, extra);
  if (fs.existsSync(s)) {
    const d = path.join(OUT, 'world', 'o', extra);
    if (fs.statSync(s).isDirectory()) cpDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

const ROOT = path.join(OUT, 'world');
const WORLD = path.join(ROOT, 'o');
const lines = [];
const say = (s) => { lines.push(s); console.log(s); };

// 地块目录补齐（真世界里 6 块地都在，但保险）
for (const s of ['l1', 'l2', 'l3', 'l4', 'l5', 'l6']) {
  fs.mkdirSync(path.join(WORLD, 'land', s), { recursive: true });
}

const DEBTOR = 'ag1';
const CREDITOR_BIG = 'ag2';
const CREDITOR_SMALL = 'ag0';
const HEIR = 'ag1-s10w8';

// 1) 不圈地：真世界已经有地主了，只用他名下已有的地
// 2) 记两笔债：大头 ag2、小头 ag0
let debts = DEBT.readDebts(ROOT);
debts = DEBT.addDebt(debts, DEBT.makeDebt({ from: DEBTOR, to: CREDITOR_BIG, amount: 100000, round: 24 }));
debts = DEBT.addDebt(debts, DEBT.makeDebt({ from: DEBTOR, to: CREDITOR_SMALL, amount: 500, round: 24 }));
DEBT.writeDebts(ROOT, debts);
say("债账：" + DEBT.formatDebts(DEBT.openDebts(debts, DEBTOR)).split(String.fromCharCode(10))[0]);

// 3) 拍照：死前的归属
const before = LAND.landState(ROOT);
say("死前归属：" + before.slots.map((s) => s.slot + "=" + (s.owner || "-")).join(" "));

// 4) 杀（他的地先抵债，剩下才给子代）
const res = LAND.killAgent(ROOT, DEBTOR, "债压死了（debt-demo）");
say("killAgent 返回 debt：" + JSON.stringify(res && res.debt));
say("killAgent 返回 inherited：" + JSON.stringify(res && res.inherited));

// 5) 拍照：死后的归属（注意参数是 ROOT 不是 WORLD）
const after = LAND.landState(ROOT);
const own = Object.fromEntries(after.slots.map((s) => [s.slot, s.owner || null]));
say("死后归属：" + after.slots.map((s) => s.slot + "=" + (s.owner || "-")).join(" "));

// 6) 断言：全部按「他死前真正拥有的地」动态判断
const ownedBefore = before.slots.filter((s) => s.owner === DEBTOR).map((s) => s.slot);
const othersBefore = Object.fromEntries(before.slots.filter((s) => s.owner && s.owner !== DEBTOR).map((s) => [s.slot, s.owner]));
const graveFile = path.join(WORLD, "agents", DEBTOR, "grave.json");
const grave = fs.existsSync(graveFile) ? JSON.parse(fs.readFileSync(graveFile, "utf8")) : null;
const open = DEBT.openDebts(DEBT.readDebts(ROOT), DEBTOR);
const paidTiles = (res && res.debt && res.debt.paid ? res.debt.paid : []).map((x) => x.tile);
const remainderTiles = (res && res.debt && res.debt.remainder ? res.debt.remainder : []);
const bigTiles = (res && res.debt && res.debt.paid ? res.debt.paid.filter((x) => x.to === CREDITOR_BIG) : []).map((x) => x.tile);
const smallTiles = (res && res.debt && res.debt.paid ? res.debt.paid.filter((x) => x.to === CREDITOR_SMALL) : []).map((x) => x.tile);

const checks = [
  ["死前他确实有地（否则这实验没意义）", ownedBefore.length > 0],
  ["大头债主 ag2 拿到了地，且是抵债的第一块", bigTiles.length >= 1 && bigTiles[0] === ownedBefore[0] && own[bigTiles[0]] === CREDITOR_BIG],
  ["小头债主 ag0 拿到的是第二块（债的先后 = 数组顺序）", smallTiles.length >= 1 && smallTiles[0] === ownedBefore[1] && own[smallTiles[0]] === CREDITOR_SMALL],
  ["剩下的地才给子代", remainderTiles.length === 0 || remainderTiles.every((t) => own[t] === HEIR)],
  ["抵债与继承的地数 = 他死前的全部地", paidTiles.length + remainderTiles.length === ownedBefore.length],
  ["债全部销账（open 为空）", open.length === 0],
  ["墓碑里记了 debt", !!(grave && grave.debt)],
  ["别人的地一块没动", Object.entries(othersBefore).every(([k, v]) => own[k] === v)],
];

let pass = 0;
say('');
say('—— 断言 ——');
for (const [name, ok] of checks) {
  say(`${ok ? '✔' : '✖'} ${name}`);
  if (ok) pass += 1;
}
say('');
say(`合计 ${pass} / ${checks.length}`);
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'result.md'), [
  '# 有债的世界：死亡抵债实测',
  '',
  `世界副本：\`${OUT}\``,
  '',
  '```',
  ...lines,
  '```',
  '',
].join('\n'), 'utf8');
say('产物：' + path.join(OUT, 'result.md'));

// 世界的真身没被动
say('');
say('真世界 o/ 未改动（本次只写了副本）。');
process.exit(pass === checks.length ? 0 : 1);
