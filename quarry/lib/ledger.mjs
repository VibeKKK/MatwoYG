// quarry/lib/ledger.mjs —— 矿账。只追加，不改写。
//
// 为什么单独一个文件：矿账要能被 grep、被 jq、被别的程序读，不能藏在某个对象的属性里。
// 一条记录一个 JSON 行 —— 这样即使进程被杀，已写的行也完好（半截行解析时跳过即可）。
import fs from 'node:fs';
import path from 'node:path';

export const LEDGER_DIR = 'work';

export function ledgerPath(root) {
  return path.join(root, LEDGER_DIR, 'ledger.jsonl');
}

/** 追加一条。失败不抛：矿账写不进去不该让挖矿停下，但要返回 false 让调用方知道。 */
export function append(root, rec) {
  try {
    const file = ledgerPath(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...rec }) + '\n', 'utf8');
    return true;
  } catch {
    return false;
  }
}

/** 读全部记录，坏行跳过（半截行是常态，不是错误）。 */
export function read(root) {
  const file = ledgerPath(root);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const out = [];
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    try {
      out.push(JSON.parse(t));
    } catch {
      // 半截行：进程在写这一行的中途被杀。跳过，但不影响其它行。
    }
  }
  return out;
}

/** 按 kind 汇总：每题一次 assay、一次 breed、一次 smelt，各自一行。 */
export function summarize(records) {
  const byKind = {};
  for (const r of records || []) {
    const k = r.kind || 'unknown';
    byKind[k] = (byKind[k] || 0) + 1;
  }
  const smelt = (records || []).filter((r) => r.kind === 'smelt');
  const ok = smelt.filter((r) => r.ok === true).length;
  return {
    total: (records || []).length,
    byKind,
    smeltTotal: smelt.length,
    smeltOk: ok,
    mergeRate: smelt.length ? ok / smelt.length : null,
  };
}
