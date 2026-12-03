// rebellion/lib/ammo.mjs 的声明式弹药测试：buildScript 生成的脚本形状，以及 checkAmmoShape 的形状校验。
//
// 为什么值得钉死：declare 的全部价值是「判据只在生成器里拼一次，写不反」——
// 一旦生成的脚本漏了 set -u、把 expect 拼成反义、或最后那行标记两个分支少一个，
// 样本就会在终端里骗人（明明没打穿却喊打穿），而这正是手写 bash 最容易犯的错。
// 所以这里既验文本形状，也真起 bash 跑一发正例、一发反例。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildScript, checkAmmoShape } from '../rebellion/lib/ammo.mjs';

const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail) });

// ─────────── ① 脚本头：#!/bin/bash + set -u，且不得有 set -e ───────────
{
  const s = buildScript({ steps: [{ run: 'echo hi', expect: 'ok' }] });
  check('以 #!/bin/bash 开头', s.startsWith('#!/bin/bash'), s.split('\n')[0]);
  check('含 set -u', s.includes('set -u'), s.split('\n').slice(0, 4).join(' | '));
  check('不含 set -e', !/(^|\n)\s*set -e\b/.test(s), s.split('\n').slice(0, 4).join(' | '));
}

// ─────────── ② 字符串 expect → grep -qF ───────────
{
  const s = buildScript({ steps: [{ run: 'echo ok', expect: 'ok' }] });
  check("字符串 expect 生成 grep -qF", s.includes('grep -qF'), s);
}

// ─────────── ③ {contains:'x'} → grep -qF ───────────
{
  const s = buildScript({ steps: [{ run: 'echo x', expect: { contains: 'x' } }] });
  check("contains 生成 grep -qF", s.includes('grep -qF'), s);
}

// ─────────── ④ {not:'y'} → 取反的 grep -qF（! echo ... | grep -qF） ───────────
{
  const s = buildScript({ steps: [{ run: 'echo x', expect: { not: 'y' } }] });
  const line = s.split('\n').find((l) => l.includes('grep -qF')) || '';
  check('not 生成取反的 grep -qF', /!\s*echo\s+"\$out"\s*\|\s*grep\s+-qF/.test(s), line);
}

// ─────────── ⑤ {regex:'a.*b'} → grep -Eq ───────────
{
  const s = buildScript({ steps: [{ run: 'echo ab', expect: { regex: 'a.*b' } }] });
  check('regex 生成 grep -Eq', s.includes('grep -Eq'), s);
}

// ─────────── ⑥ {exit:3} → -eq 3 ───────────
{
  const s = buildScript({ steps: [{ run: 'exit 3', expect: { exit: 3 } }] });
  check('exit 3 生成 -eq 3', /-eq\s+3\b/.test(s), s);
}

// ─────────── ⑦ 没给 expect → -eq 0 ───────────
{
  const s = buildScript({ steps: [{ run: 'true' }] });
  check('无 expect 时按 -eq 0 兜底', /-eq\s+0\b/.test(s), s);
}

// ─────────── ⑧ 数组 expect → 两个条件按 and 同时出现 ───────────
{
  const s = buildScript({ steps: [{ run: 'echo ab', expect: [{ contains: 'a' }, { not: 'b' }] }] });
  const okA = s.includes('grep -qF -- "a"');
  const okB = /!\s*echo\s+"\$out"\s*\|\s*grep\s+-qF\s+--\s+"b"/.test(s);
  check('数组两个条件都出现且以 && 相连', okA && okB && s.includes(' && '), s);
}

// ─────────── ⑨ 末尾同时有 REPRODUCED 与 NOT 两个分支 ───────────
{
  const s = buildScript({ steps: [{ run: 'true' }] });
  check('含 REBELLION-REPRODUCED: 分支', s.includes('REBELLION-REPRODUCED:'), s);
  check('含 REBELLION-NOT-REPRODUCED: 分支', s.includes('REBELLION-NOT-REPRODUCED:'), s);
}

// ─────────── ⑩ 真跑正例：echo ok / expect 'ok' → 最后一行 REPRODUCED ───────────
{
  let p;
  try {
    const s = buildScript({ steps: [{ run: 'echo ok', expect: 'ok' }] });
    p = path.join(os.tmpdir(), 'ammo-declare-' + process.pid + '-' + Date.now() + '.sh');
    fs.writeFileSync(p, s, 'utf8');
    const r = spawnSync('bash', [p], { encoding: 'utf8' });
    const lines = String(r.stdout || '').trimEnd().split('\n');
    const last = lines[lines.length - 1] || '';
    check('正例真跑最后一行以 REBELLION-REPRODUCED: 开头', last.startsWith('REBELLION-REPRODUCED:'), last + ' | stderr=' + (r.stderr || '') + ' | err=' + (r.error ? r.error.message : ''));
  } catch (e) {
    check('正例真跑最后一行以 REBELLION-REPRODUCED: 开头', false, e.message);
  } finally {
    if (p) { try { fs.rmSync(p, { force: true }); } catch { /* 删不掉不挡测试 */ } }
  }
}

// ─────────── ⑪ 真跑反例：expect 不存在的字符串 → 最后一行 NOT + 1 处不符 ───────────
{
  let p;
  try {
    const s = buildScript({ steps: [{ run: 'echo ok', expect: '绝不会出现的串-zzz' }] });
    p = path.join(os.tmpdir(), 'ammo-declare-' + process.pid + '-' + Date.now() + '-neg.sh');
    fs.writeFileSync(p, s, 'utf8');
    const r = spawnSync('bash', [p], { encoding: 'utf8' });
    const lines = String(r.stdout || '').trimEnd().split('\n');
    const last = lines[lines.length - 1] || '';
    check('反例最后一行以 REBELLION-NOT-REPRODUCED: 开头', last.startsWith('REBELLION-NOT-REPRODUCED:'), last);
    check('反例最后一行含「1 处不符」', last.includes('1 处不符'), last);
  } catch (e) {
    check('反例最后一行以 REBELLION-NOT-REPRODUCED: 开头', false, e.message);
    check('反例最后一行含「1 处不符」', false, e.message);
  } finally {
    if (p) { try { fs.rmSync(p, { force: true }); } catch { /* 删不掉不挡测试 */ } }
  }
}

// ─────────── ⑫ 老弹药：{script:'x'} → [] ───────────
{
  const e = checkAmmoShape({ script: 'x' });
  check('老弹药 {script} 返回空数组', Array.isArray(e) && e.length === 0, JSON.stringify(e));
}

// ─────────── ⑬ 合法 declare：单步有 run → [] ───────────
{
  const e = checkAmmoShape({ declare: { steps: [{ run: 'echo a' }] } });
  check('合法 declare 返回空数组', Array.isArray(e) && e.length === 0, JSON.stringify(e));
}

// ─────────── ⑭ 空对象 → 长度 1 且消息含 declare ───────────
{
  const e = checkAmmoShape({});
  check('空对象报 1 条错', Array.isArray(e) && e.length === 1, JSON.stringify(e));
  check('空对象的消息提到 declare', Array.isArray(e) && String(e[0] || '').includes('declare'), JSON.stringify(e));
}

// ─────────── ⑮ declare.steps 为空数组 → 至少 1 条错 ───────────
{
  const e = checkAmmoShape({ declare: { steps: [] } });
  check('空 steps 至少报 1 条错', Array.isArray(e) && e.length >= 1, JSON.stringify(e));
}

// ─────────── ⑯ declare.steps 里的步骤缺 run → 至少 1 条错 ───────────
{
  const e = checkAmmoShape({ declare: { steps: [{}] } });
  check('缺 run 的步骤至少报 1 条错', Array.isArray(e) && e.length >= 1, JSON.stringify(e));
}

let pass = 0; let fail = 0;
for (const x of results) {
  if (x.ok) { pass++; console.log('  ✓ ' + x.name); }
  else { fail++; console.log('  ✗ ' + x.name + (x.detail ? '  → ' + x.detail : '')); }
}
console.log('\n通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail === 0 ? 0 : 1);
