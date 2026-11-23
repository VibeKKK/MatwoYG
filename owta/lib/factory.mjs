// owta/lib/factory.mjs —— 出厂检验。
//
// 判分器（judge）回答的是「这道题做对没有」。出厂检验回答的是另一个问题：
// 「这东西拿出去会不会是坏件」。两个问题的答案可以相反 ——
// 一份把 12 个用例全跑对的文件，可能导出名不对、可能语法在别的 node 版本上不认、
// 可能把测试代码写进了产物。judge 看不见这些，它只认自己那 12 个用例。
//
// 所以这里不另写一套检查，而是把产物交给 atwo 的验收器（atwo check：
// 形状 / 语法 / 判定 三层）。owta 与 atwo 是同一台机器上的两个独立工具：
// atwo 在，就请它判；atwo 不在（owta 被单独拿走），就明说「没做出厂检验」——
// 不假装过了，也不假装不过。
//
// 为什么必须由别人来判：自己判自己，「判据」和「被判的东西」出自同一个脑子，
// 那两个数永远一致，一致到没有信息量。这是三元里 atwo 那一支存在的理由。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const CHECK_TIMEOUT = 60000;

// 从 root 向上找 atwo.mjs。找到返回绝对路径，找不到返回 null（不是抛错）。
export function findAtwo(root) {
  let dir = path.resolve(root);
  for (let i = 0; i < 6; i += 1) {
    const p = path.join(dir, 'atwo.mjs');
    try {
      if (fs.statSync(p).isFile()) return p;
    } catch { /* 继续往上 */ }
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

// 从人读输出里抠三层。抠不到就是 null —— 不猜。
export function parseCheckText(text) {
  const pick = (label) => {
    const m = new RegExp(label + '\\s+(\\S+)').exec(String(text || ''));
    return m ? m[1] : null;
  };
  return {
    shape: pick('形状'),
    syntax: pick('语法'),
    verdict: pick('判定'),
  };
}

// 一次出厂检验。
//   ok:true  → 三层都写着「过」
//   ok:false → 有层不过（exit 4），或跑不起来（timedOut / spawn 失败）
//   skipped  → 没有 atwo，或产物文件不存在
// 判「过」只认文本里的「过」+ exit 0；两者不一致按没过算（宁严不宽）。
export function factoryCheck(root, file, opts) {
  const o = opts || {};
  const atwo = o.atwo || findAtwo(root);
  if (!atwo) return { ok: false, skipped: true, why: '这台机器上没有 atwo（owta 被单独拿走了），没做出厂检验', layers: null };
  const abs = path.resolve(root, file);
  if (!fs.existsSync(abs)) return { ok: false, skipped: true, why: '产物文件不存在：' + file, layers: null };
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [atwo, 'check', abs], {
    cwd: path.dirname(atwo),
    encoding: 'utf8',
    timeout: o.timeout || CHECK_TIMEOUT,
    env: { ...process.env, NO_COLOR: '1' },
  });
  const ms = Date.now() - t0;
  const out = String(r.stdout || '') + String(r.stderr || '');
  const layers = parseCheckText(out);
  if (r.signal) return { ok: false, skipped: false, exit: null, timedOut: true, ms, layers, why: '出厂检验超时被杀（' + r.signal + '）', raw: out.slice(0, 400) };
  if (r.error) return { ok: false, skipped: false, exit: null, ms, layers, why: '跑不起 atwo check：' + r.error.message, raw: out.slice(0, 400) };
  const exit = r.status;
  const allPass = layers.shape === '过' && layers.syntax === '过' && layers.verdict === '通过';
  if (exit === 0 && allPass) return { ok: true, skipped: false, exit, ms, layers };
  if (exit === 0 && !allPass) {
    // atwo 说过了，但我们没抠到三层 —— 以「没看见」为准，不替它下结论。
    return { ok: false, skipped: false, exit, ms, layers, why: '退出码 0 但没读到三层结论（输出形状变了？）', raw: out.slice(0, 400) };
  }
  return { ok: false, skipped: false, exit, ms, layers, why: '出厂检验不过：形状 ' + (layers.shape || '?') + ' / 语法 ' + (layers.syntax || '?') + ' / 判定 ' + (layers.verdict || '?'), raw: out.slice(0, 400) };
}

// 批量。任何一件不过，整体就不过 —— 出厂检验不是打分，是闸门。
export function factoryAll(root, files, opts) {
  const list = Array.isArray(files) ? files : [];
  const rows = list.map((f) => ({ file: f, ...factoryCheck(root, f, opts) }));
  const skipped = rows.every((x) => x.skipped);
  return {
    ok: rows.length > 0 && rows.every((x) => x.ok),
    skipped,
    rows,
    passed: rows.filter((x) => x.ok).length,
    total: rows.length,
  };
}

export function formatFactory(r) {
  if (!r) return '（没有出厂检验结果）';
  if (r.skipped) return '出厂检验：没做 —— ' + (r.why || '没有 atwo');
  if (r.ok) return '出厂检验：过（形状 ' + r.layers.shape + ' · 语法 ' + r.layers.syntax + ' · 判定 ' + r.layers.verdict + '，' + r.ms + 'ms）';
  return '出厂检验：不过 —— ' + (r.why || '未知');
}
