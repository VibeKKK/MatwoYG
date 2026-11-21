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
export const MARK_REPRO = 'REBELLION-REPRODUCED:';
export const MARK_NOT = 'REBELLION-NOT-REPRODUCED:';

export const TARGETS = ['owta', 'atwo', 'dispatch'];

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