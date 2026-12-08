// 契约冻结：这条测试的唯一职责是「增删动词必须有人签字」。
// 它不测功能对不对（那由各功能测试负责），只测「接口有没有偷偷变形」。
// 改这里之前先写一条 docs/decisions/ 文档——见 docs/ATWO-CONTRACT.md。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { VERBS } from '../lib/cli-spec.mjs';
import { readHealthFromLog } from '../lib/lane-health.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

let pass = 0;
let fail = 0;
const failures = [];
function ok(cond, name) {
  if (cond) { pass += 1; console.log('  ok ' + name); return; }
  fail += 1;
  failures.push(name);
  console.log('  FAIL ' + name);
}

// 2026-11-19 冻结的 37 个动词，2026-11-20 加 tourney（选拔，与 fanout 的分治并列）。
// 2026-11-21 加 spot（按概率抽查通道：点名的是不是真被派到、真回了话）。增一个减一个都会红
// ——这是「只修不增」的机械实现：加动词必须同时改这张表和这条注释，改动本身留下痕迹。
// 2026-11-21 补登 landed（判补丁落地率）：加它时只改了 cli-spec 没改这张表，
// 冻结测试因此红了一整个提交周期 —— 恰好证明这张表在起作用，补登而不是放宽。
// 2026-11-22 补登 signin（每日签到）。同一天同一个坑第二次：加动词忘了改这张表。
// 2026-11-25 补登 dev（工作台入口）：产品面只露七个动作，其余 44 个从 dev 进。
// 注意 dev 不是「新增能力」，是一道门 —— 它让默认视野收敛，同时一条调用路径都没删。
// 2026-11-28 补登 reconcile（三本账对账）：纯读、不写盘，但它把「花了多少 / 干了什么 /
// 真成了什么」摆到同一张表上 —— 没有它，配比用的是假 token、真值永远认不出在成本账里的哪一行。
// 2026-11-30/12-01 补登七个：proof（交付真跑证据）、impact（跨文件影响面）、map（仓库地图）、
// scope（增量视野）、dod（DoD 条款追溯）、lane（按任务挑通道）、external（外部真值导线）。
// 七个全是「判定链上的机械件」，不是新玩法入口 —— 但按这张表的规矩，加就得在这里留名。
const FROZEN = [
  'proof', 'impact', 'map', 'scope', 'dod', 'lane', 'external',
  // 2026-12-01 补登 jobs / job（另一个会话加的后台任务查看：列任务、查单个任务）。
  // 不是我这批改的，但这条守卫的规矩是「谁加谁登记」—— 没登就红，正好证明它在拦人。
  'jobs', 'job',
  // 2026-12-01 补登 regress（从 git 历史造判官）：不是新玩法，是把「这条测试到底盯没盯住那个 bug」
  // 变成三条机器判据（坏红 / 好绿 / 反变异再红）。它写盘（两棵临时 worktree），所以 cost 是 io。
  'army', 'ask', 'attest', 'batch', 'blind', 'board', 'check', 'cost', 'diff', 'doctor', 'done',
  // decide 与 offer 是 2026-11-25 加的：前者是决策层落盘，后者是任务投递入口。
  // 这张表冻结的是「动词集合」，加动词就必须在这里留一行 —— 它红了才是它在工作。
  'decide', 'dev', 'drain', 'edit', 'fanout', 'grant', 'truth', 'brief', 'inbox', 'gate', 'go', 'health', 'hooks', 'judge', 'landed', 'mode', 'models', 'offer',
  'regress', 'new', 'patch', 'pitfall', 'pool', 'queue', 'raw', 'reconcile', 'vow',
  'worktree',
  'commit',
  'session', 'redloop', 'review', 'score', 'selfcheck',
  'audit', 'build', 'merge', // 2026-12-05 补登：fc6478e 引入 audit/build/merge（对端提交，非我新增）
  'selftest', // 2026-12-05 补登：lib/cli-spec.mjs:538 已有定义（自查通道健康），对端加的
  'history', // 2026-12-05 补登：对端加的（列账本历史）—— 规矩仍是「谁加谁登记」
  'orphans', // 2026-12-05 补登：对端新增（找没人引用的模块），lib/cli-spec.mjs 已定义
  'tree', // 2026-12-07 补登：对端 14d64c8 feat(tree) 新增（树形态第二版），属契约变更
  'chain', // 2026-12-07 补登：d7c7eeb 新增（产物哈希链：验一份结论事后有没有被改）。它不改判定、不改流程，只加一条只读校验入口
  'manifest', // 2026-12-07 补登：机器清单（给 AI 读：每个动词收什么、写不写盘、阻塞不阻塞、幂等否、失败下一步）。只读，不改判定
  'lock', // 2026-12-08 补登：.atw 目录租约锁（看谁在写 / 拆锁救场）。它给会写盘的动词加了锁，但不改判定、不改产物形状
  'should', 'signin', 'realbatch', 'dispatch', 'snapshot', 'spot', 'stage', 'state', 'stop', 'tail', 'tourney', 'triage', 'try',
];

const actual = Object.keys(VERBS).sort();
ok(actual.length === FROZEN.length, '动词数量仍是 ' + FROZEN.length + ' 个（实际 ' + actual.length + '）');
const added = actual.filter((v) => !FROZEN.includes(v));
const removed = FROZEN.filter((v) => !actual.includes(v));
ok(added.length === 0, '没有偷偷新增动词' + (added.length ? '（多出：' + added.join(', ') + '）' : ''));
ok(removed.length === 0, '没有偷偷删掉动词' + (removed.length ? '（少了：' + removed.join(', ') + '）' : ''));

// cli-spec 的规格三件套：缺一个就会在别的地方以奇怪方式失败（已犯三次）。
const noSpec = actual.filter((v) => !VERBS[v] || typeof VERBS[v].summary !== 'string' || !VERBS[v].summary);
ok(noSpec.length === 0, '每个动词都有 summary' + (noSpec.length ? '（缺：' + noSpec.join(', ') + '）' : ''));
const noCost = actual.filter((v) => !VERBS[v] || !VERBS[v].cost);
ok(noCost.length === 0, '每个动词都有 cost' + (noCost.length ? '（缺：' + noCost.join(', ') + '）' : ''));
const noStrict = actual.filter((v) => !VERBS[v] || typeof VERBS[v].strict !== 'boolean');
ok(noStrict.length === 0, '每个动词显式声明 strict' + (noStrict.length ? '（缺：' + noStrict.join(', ') + '）' : ''));

// 契约文档必须在，且必须写明三处口子（别只在聊天里说过）。
const docPath = path.join(ROOT, 'docs', 'ATWO-CONTRACT.md');
ok(fs.existsSync(docPath), 'docs/ATWO-CONTRACT.md 存在');
const doc = fs.existsSync(docPath) ? fs.readFileSync(docPath, 'utf8') : '';
ok(doc.includes('派活入参'), '契约文档写了派活入参');
ok(doc.includes('产物回执'), '契约文档写了产物回执');
ok(doc.includes('账本字段'), '契约文档写了账本字段');
ok(doc.includes('ATWO_VERIFY_TESTS'), '契约文档写了验收吃测试的开关');

// 账本读取契约：lane-health 的行必须有这四个字段，否则 selfcheck / 选路会打印 undefined
// （2026-11-19 真实踩过：字段名写成 agent，结果 「可用 、、」）。
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atwo-contract-'));
const logDir = path.join(tmp, 'memory');
fs.mkdirSync(logDir, { recursive: true });
const logPath = path.join(logDir, 'log.jsonl');
fs.writeFileSync(
  logPath,
  [
    JSON.stringify({ kind: 'ask', agent: 'codebuddy', model: 'glm-5.3-flash', multiplier: 0.08, points: 8, ok: true, elapsedMs: 1000, ts: '2026-11-19T00:00:00.000Z' }),
    JSON.stringify({ kind: 'review', agent: 'codebuddy', ok: false, elapsedMs: 2000, ts: '2026-11-19T00:01:00.000Z' }),
    JSON.stringify({ kind: 'quota', agent: 'codebuddy', ok: false, elapsedMs: 0, ts: '2026-11-19T00:02:00.000Z' }),
  ].join('\n'),
  'utf8',
);
const rows = readHealthFromLog(tmp);
const row = rows.find((r) => r.lane === 'codebuddy');
ok(!!row, 'lane-health 能读出通道（字段名是 lane）');
ok(row && typeof row.calls === 'number', '行里有 calls');
ok(row && typeof row.ok === 'number', '行里有 ok');
ok(row && typeof row.rate === 'number', '行里有 rate');
ok(row && row.calls === 2, 'quota 记录不计入派活数（实际 ' + (row && row.calls) + '）');
fs.rmSync(tmp, { recursive: true, force: true });

console.log('');
console.log('contract_freeze: ' + pass + ' passed / ' + fail + ' failed');
if (fail) { console.log('失败项：' + failures.join(' | ')); process.exit(1); }
