import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// 弹药 = 一份自包含的攻击样本。
//
// 硬约束（四条里最容易被违反的一条）：样本必须能脱离 Rebellion 单独跑。
// 所以判据不写在 JS 里，写在样本自己吐的最后一行 ——
//   REBELLION-REPRODUCED: <证据>
//   REBELLION-NOT-REPRODUCED: <为什么打不中>
// 任何人把 script 复制到终端跑一遍，看最后一行就知道我有没有吹牛。
// 没有那一行 = 样本坏了，不算打中也不算打不中。
//
// 为什么加 declare：手写 bash 时判据（最后那行标记）容易和步骤写反 ——
// 一步的 expect 写错，整条就反过来喊「打穿了」；而且每发新弹药都要人再写一遍世界构造。
// 声明式把「怎么造世界（setup）」与「怎么算打穿（steps 的 expect）」
// 拆成两个可校验的字段，由 buildScript 只在生成器里拼一次判据，写不反。
export const MARK_REPRO = 'REBELLION-REPRODUCED:';
export const MARK_NOT = 'REBELLION-NOT-REPRODUCED:';

export const TARGETS = ['owta', 'atwo', 'dispatch'];

// 把字符串安全地放进双引号里：$ 不展开、反引号不执行、引号不截断。
function dq(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$/g, '\\$').replace(/`/g, '\\`');
}

// 单条 expect 归一成「条件 + 它要求什么」。expect 命中 = 这条洞成立 = REPRODUCED。
// 要求里用单引号包值：整句要塞进 echo "..." 的双引号里，值再带双引号会把句子截断。
// 多规则按 and 合成一句，所以要求写成「输出含 x」而不是「没有 x」，免得只错一条却说全都缺。
function ruleOf(expect) {
  if (typeof expect === 'string') return { cond: 'echo "$out" | grep -qF -- "' + dq(expect) + '"', want: "输出含 '" + dq(expect) + "'" };
  if (expect && typeof expect === 'object') {
    if ('not' in expect) return { cond: '! echo "$out" | grep -qF -- "' + dq(expect.not) + '"', want: "输出不含 '" + dq(expect.not) + "'" };
    if ('contains' in expect) return { cond: 'echo "$out" | grep -qF -- "' + dq(expect.contains) + '"', want: "输出含 '" + dq(expect.contains) + "'" };
    if ('regex' in expect) return { cond: 'echo "$out" | grep -Eq -- "' + dq(expect.regex) + '"', want: "输出匹配 '/" + dq(expect.regex) + "/'" };
    if ('exit' in expect) return { cond: '[ "$rc" -eq ' + Number(expect.exit) + ' ]', want: '退出码为 ' + Number(expect.exit) + '（实际 $rc）' };
  }
  return { cond: '[ "$rc" -eq 0 ]', want: '退出码为 0（实际 $rc）' };
}

// 声明式弹药：setup 造世界，steps 说怎么算打穿。
// 生成的脚本自带最后一行判据，能脱离 Rebellion 单独跑。
export function buildScript(declare) {
  const d = declare || {};
  const setup = Array.isArray(d.setup) ? d.setup : [];
  const steps = Array.isArray(d.steps) ? d.steps : [];
  const L = [];
  L.push('#!/bin/bash');
  L.push('set -u');
  L.push('# 环境变量由调用方注入：MG_ROOT / OWTA / ATWO / NODE / W / TMP');
  L.push('# expect 命中 = 这条洞成立 = REPRODUCED（打穿）；判据看最后一行，不看退出码。');
  L.push('fail=0');
  for (const s of setup) L.push(String(s));
  steps.forEach((step, i) => {
    const id = i + 1;
    const run = String((step && step.run) || '');
    const list = Array.isArray(step && step.expect) ? step.expect.slice() : [(step && step.expect)];
    // step 级的 not 与 expect 一起算「全部满足」，例如 { expect: { exit: 0 }, not: 'fake' }。
    if (step && step.not !== undefined) list.push({ not: step.not });
    const rules = list.map(ruleOf);
    L.push('out=$( ' + run + ' 2>&1 ); rc=$?');
    L.push('if ! { ' + rules.map((r) => r.cond).join(' && ') + '; }; then');
    L.push('  echo "FAIL: ' + id + ' 未满足：' + rules.map((r) => r.want).join(' 且 ') + '"');
    L.push('  fail=$((fail + 1))');
    L.push('fi');
  });
  const ok = d.repro ? dq(d.repro) : steps.length + ' 个步骤全部符合';
  L.push('if [ "$fail" -eq 0 ]; then');
  L.push('  echo "REBELLION-REPRODUCED: ' + ok + '"');
  L.push('else');
  L.push('  echo "REBELLION-NOT-REPRODUCED: $fail 处不符"');
  L.push('fi');
  L.push('exit 0');
  return L.join('\n');
}

// 校验声明式弹药的形状。老弹药（只有 script）返回空数组，照用。
export function checkAmmoShape(meta) {
  const errs = [];
  const m = meta || {};
  if (m.declare !== undefined) {
    const d = m.declare;
    if (!d || typeof d !== 'object' || Array.isArray(d)) {
      errs.push('declare 必须是对象');
      return errs;
    }
    if (!Array.isArray(d.steps) || d.steps.length === 0) {
      errs.push('declare.steps 必须是非空数组');
    } else {
      d.steps.forEach((step, i) => {
        if (!step || typeof step.run !== 'string' || !step.run.trim()) errs.push('declare.steps[' + i + '].run 必须是非空字符串');
      });
    }
    if (d.setup !== undefined && !(Array.isArray(d.setup) && d.setup.every((x) => typeof x === 'string'))) {
      errs.push('declare.setup 若有必须是字符串数组');
    }
    return errs;
  }
  if (typeof m.script === 'string' && m.script) return [];
  errs.push('既没有 script 也没有 declare（新增弹药请用 declare，别手写 bash）');
  return errs;
}


export function ammoDir(root) {
  return path.join(root, 'attacks');
}

export function listAmmo(root, targetFilter) {
  const base = ammoDir(root);
  if (!fs.existsSync(base)) return [];
  const out = [];
  for (const target of fs.readdirSync(base)) {
    if (targetFilter && target !== targetFilter) continue;
    const dir = path.join(base, target);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.mjs')) continue;
      out.push({ target, file: path.join(dir, f), id: f.replace(/\.mjs$/, '') });
    }
  }
  return out.sort((a, b) => (a.target + '/' + a.id).localeCompare(b.target + '/' + b.id));
}

export async function loadAmmo(entry) {
  const mod = await import(pathToFileURL(entry.file).href);
  const meta = mod.meta || {};
  const id = meta.id || entry.id;
  const errs = [];
  if (!meta.script || typeof meta.script !== 'string') errs.push('没有 script（攻击样本必须是一条可独立跑的 bash）');
  if (!meta.claim) errs.push('没有 claim（一句话说它能干什么）');
  if (meta.target && TARGETS.indexOf(meta.target) < 0) errs.push('target 不在白名单：' + meta.target);
  errs.push(...checkAmmoShape(meta));
  return {
    id,
    target: meta.target || entry.target,
    title: meta.title || id,
    claim: meta.claim || '',
    impact: meta.impact || '',
    script: meta.script || '',
    needs: meta.needs || [],
    file: entry.file,
    errors: errs,
  };
}