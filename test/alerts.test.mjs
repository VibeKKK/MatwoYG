import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

// alerts.mjs 的口径：只报要人动手的；探测失败也要报；退出码 9=error / 8=warn / 0=无事。
// 它存在的理由（别再删）：2026-11-23 CodeBuddy 凭据过期，五个计划任务天天跑，
// 失败只写进日志，直到 11-28 才被人偶然发现 —— 静默的报警等于没有报警。

const ALERTS = path.resolve(import.meta.dirname, '..', 'tools', 'alerts.mjs');
const NL = String.fromCharCode(10);

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alerts-'));
  fs.mkdirSync(path.join(dir, 'memory'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.atw'), { recursive: true });
  return dir;
}
function writeJsonl(dir, rel, rows) {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), rows.map((r) => JSON.stringify(r)).join(NL) + NL);
}
function run(dir, ascii = true, extra = []) {
  const argv = (ascii ? [ALERTS, dir, '--ascii'] : [ALERTS, dir]).concat(extra);
  try {
    const out = execFileSync(process.execPath, argv, { encoding: 'utf8' });
    return { code: 0, json: JSON.parse(out) };
  } catch (e) {
    const out = String(e.stdout || '');
    return { code: e.status, json: out.trim() ? JSON.parse(out) : null };
  }
}
const kinds = (j) => (j.alerts || []).map((a) => a.kind);

// 1) 干净：签到全绿 + 闸门绿 + 没有待拍板 → 不报警
{
  const d = fixture();
  writeJsonl(d, 'memory/signin.jsonl', [{ at: new Date().toISOString(), results: [{ provider: 'trae', state: 'ALREADY' }] }]);
  fs.writeFileSync(path.join(d, '.atw/gate.log'), '✓ syntax 3ms' + NL + '可以提交了（atwo gate 全绿）' + NL);
  const r = run(d);
  assert.equal(r.code, 0, '全绿必须静默');
  assert.equal(r.json.ok, true);
  assert.equal(r.json.alerts.length, 0);
}

// 2) 签到坏：NO_AUTH / BLOCKED / FAIL 都算签不了（NO_AUTH 是最容易漏的那一种）
{
  const d = fixture();
  writeJsonl(d, 'memory/signin.jsonl', [{ at: new Date().toISOString(), results: [
    { provider: 'trae', state: 'ALREADY' },
    { provider: 'workbuddy', state: 'NO_AUTH' },
    { provider: 'buddy', state: 'BLOCKED' },
    { provider: 'qoder', state: 'FAIL' },
    { provider: 'deepseek', state: 'NOT_APPLICABLE' },
  ] }]);
  fs.writeFileSync(path.join(d, '.atw/gate.log'), '可以提交了（atwo gate 全绿）' + NL);
  const r = run(d);
  assert.equal(r.code, 9);
  const a = r.json.alerts.find((x) => x.kind === 'signin');
  assert.ok(a, '签到必须报');
  assert.equal(a.level, 'error');
  assert.match(a.title, /3\/5/); // NOT_APPLICABLE 不算坏，分母也不该把它当正常
}

// 3) 闸门红：只有红、没有「可以提交了」才算红（半截日志不能误判成绿）
{
  const d = fixture();
  writeJsonl(d, 'memory/signin.jsonl', [{ at: new Date().toISOString(), results: [{ provider: 'trae', state: 'ALREADY' }] }]);
  fs.writeFileSync(path.join(d, '.atw/gate.log'), '✓ syntax 3ms' + NL + '✗ closure 4ms lib/x.mjs 没人 import' + NL);
  const r = run(d);
  assert.equal(r.code, 9);
  assert.ok(kinds(r.json).includes('gate'));
}

// 4) 拍板积压：同一 id 后来有 answer 事件就不该再报
{
  const d = fixture();
  writeJsonl(d, 'memory/signin.jsonl', [{ at: new Date().toISOString(), results: [{ provider: 'trae', state: 'ALREADY' }] }]);
  fs.writeFileSync(path.join(d, '.atw/gate.log'), '可以提交了（atwo gate 全绿）' + NL);
  const old = new Date(Date.now() - 3 * 864e5).toISOString();
  writeJsonl(d, 'memory/openq.jsonl', [
    { t: 'ask', id: 'Q1', at: old, q: '要不要强制引用' },
    { t: 'ask', id: 'Q2', at: old, q: '要不要提交' },
    { t: 'answer', id: 'Q2', at: new Date().toISOString(), picked: '提交' },
  ]);
  const r = run(d, false); // 这条要看中文原文：--ascii 会把它压成 "1 3"（PS5.1 解码安全，见下一条）
  assert.equal(r.code, 9);
  const a = r.json.alerts.find((x) => x.kind === 'inbox');
  assert.ok(a, '积压要报');
  assert.match(a.title, /1 条决定/); // Q2 已答，只剩 Q1
}

// 5) 探测自己失败要报，不许静默通过
{
  const d = fixture();
  // 签到账本是坏 JSON → checkSignin 抛错 → 该条降级成 warn 并留文字
  fs.writeFileSync(path.join(d, 'memory/signin.jsonl'), '{not json' + NL);
  fs.writeFileSync(path.join(d, '.atw/gate.log'), '可以提交了（atwo gate 全绿）' + NL);
  const r = run(d, false);
  assert.equal(r.code, 8, '只有 warn 时退出码是 8');
  assert.match(JSON.stringify(r.json.alerts), /从没跑过|读不出/);
}

// 6) --ascii 必须是纯 ASCII：PowerShell 5.1 按 ANSI/GBK 读子进程 stdout，
//    中文多字节会被切坏，连 JSON 的引号都能被吃掉（2026-11-28 实测 ConvertFrom-Json 直接抛）。
//    报警通道必须无条件可解析 —— 所以这个降级不是可选项。
{
  const d = fixture();
  writeJsonl(d, 'memory/signin.jsonl', [{ at: new Date().toISOString(), results: [{ provider: 'buddy', state: 'BLOCKED' }] }]);
  fs.writeFileSync(path.join(d, '.atw/gate.log'), '可以提交了（atwo gate 全绿）' + NL);
  let out = '';
  try { out = execFileSync(process.execPath, [ALERTS, d, '--ascii'], { encoding: 'utf8' }); }
  catch (e) { out = String(e.stdout || ''); } // 有 error 级就是 exit 9，抛是正常的
  assert.ok(out.trim(), '必须仍然打印 JSON');
  assert.match(out, /^[\x20-\x7E\n]*$/, '--ascii 的输出必须是纯 ASCII');
  assert.ok(JSON.parse(out).alerts.length >= 1);
}

console.log('alerts 全部通过');
// 7) 去重（欠账 E3）：同一条警报 12 小时内只喊一次；升级不受限制；--all 强喊。
{
  const d = fixture();
  writeJsonl(d, 'memory/signin.jsonl', [{ at: new Date().toISOString(), results: [{ provider: 'buddy', state: 'BLOCKED' }] }]);
  fs.writeFileSync(path.join(d, '.atw/gate.log'), '可以提交了（atwo gate 全绿）' + NL);
  const first = run(d, true);
  assert.equal(first.code, 9, '第一次必须喊（有 error 级）');
  assert.ok((first.json.alerts || []).length > 0, '第一次要有内容');
  const second = run(d, true);
  assert.equal(second.code, 0, '同一条 12 小时内第二次应当静默：' + JSON.stringify(second.json));
  assert.equal((second.json.alerts || []).length, 0, '第二次不该重复报同一条');
  assert.ok(second.json.suppressed > 0, '要说明压掉了几条（不能装作没有）');
  const forced = run(d, true, ['--all']);
  assert.equal(forced.code, 9, '--all 要能强喊');
}

// 8) 去重记录写不进去（.atw 是只读目录）时：宁可多喊一次，也不许因为记不下而变哑。
{
  const d = fixture();
  writeJsonl(d, 'memory/signin.jsonl', [{ at: new Date().toISOString(), results: [{ provider: 'buddy', state: 'BLOCKED' }] }]);
  fs.writeFileSync(path.join(d, '.atw/gate.log'), '可以提交了（atwo gate 全绿）' + NL);
  fs.rmSync(path.join(d, '.atw'), { recursive: true, force: true });
  fs.writeFileSync(path.join(d, '.atw'), 'i am a file, not a dir');
  const r = run(d, false);
  assert.ok(r.code === 8 || r.code === 9, '照样要喊人：' + r.code);
  assert.match(JSON.stringify(r.json.alerts), /去重记录写不进去|签不了|等你拍板|闸门/);
}
