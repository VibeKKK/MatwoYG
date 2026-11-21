// lib/landed.mjs —— 产物落地率：atwo 存下来的补丁，有几份真进了代码库。
//
// 为什么这是「质量」而不是「库存」：
//   2026-11-21 实测 `.atw/patches/` 45 份，只有 8 份的改动真在工作树里（17.8%）。
//   补丁躺在目录里 = 它的结论从没被任何人使用过 = 对世界零影响。
//   一个从未被使用的产物，无论写得多好，质量都无从谈起 —— 因为没有反馈回路。
//   所以「落地率」是这个系统唯一一个不靠自评的质量分。
//
// 判据只用 git（不猜、不读产物内容）：
//   git apply -R --check p 成功 → 补丁的改动已经在工作树里（已落地）
//   正向 git apply --check p 成功 → 还能落地，但没人落（躺着）
//   两边都不成功 → 对不上（冲突 / 上下文过期 / 已被别的改动覆盖）
//   文件名带 -rejected- → **系统自己已经拒掉的**（验收没过，writeback 留下的残骸）
//
// 为什么要单列 rejected（2026-11-21 修正）：
//   第一版把它们算进「没落地」，得出落地率 17.8%，看着像质量灾难。
//   细分之后真相反过来：45 份里 31 份是系统已经拒掉的废品，
//   真正「过了验收却没进代码」的只有 3 份 —— 合格品落地率是 72.7%。
//   所以两个数要分开看：
//     rawRate    = 落地 / 全部尝试    → 衡量「产出里有多少是废的」（废品率）
//     qualityRate = 落地 / 合格品      → 衡量「合格的东西有没有被用上」（真质量问题）
//   混在一起会让人以为闸门坏了，其实闸门正在干活。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const DEFAULT_DIR = '.atw/patches';

function tryApply(cwd, args, patch) {
  try {
    execFileSync('git', args.concat([patch]), { cwd, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** 扫一个目录里的补丁，逐个判它落没落地。只读：不改工作树、不应用任何东西。 */
export function landability(cwd, dir) {
  const d = path.resolve(cwd, dir || DEFAULT_DIR);
  let names = [];
  try {
    names = fs.readdirSync(d).filter((n) => n.endsWith('.patch')).sort();
  } catch {
    return { ok: false, reason: '没有补丁目录：' + d, total: 0, landed: 0, pending: 0, stale: 0, rate: null, rows: [] };
  }
  const rows = [];
  for (const n of names) {
    const p = path.join(d, n);
    const isRejected = /-rejected-\d*\.patch$/.test(n);
    // 探针：测试自己造的坏补丁（test/patch.test.mjs 故意写语法错来验「闸门会拒」）。
    // 2026-11-21 实测：45 份里有 32 份是它 —— 把它们算进分母，得出来的「废品率 82%」
    // 量的其实是「测试跑得多不多」，跟产物质量毫无关系。这是我在 20 分钟里第三次修正分母。
    // 探针名在补丁**内容**里（`+++ b/lib/__patch_probe_bad.mjs`），不在文件名里 ——
    // 第一版只查文件名，探针全从分母里漏过去了，读数原地不动。
    let head = '';
    try { head = fs.readFileSync(p, 'utf8').slice(0, 2000); } catch { head = ''; }
    const isProbe = /__patch_probe_|__probe_/.test(n) || /__patch_probe_|__probe_/.test(head);
    const landed = tryApply(cwd, ['apply', '-R', '--check', '--'], p);
    const pending = landed ? false : tryApply(cwd, ['apply', '--check', '--'], p);
    // rejected 是「当初验收没过」的残骸，它现在能不能 apply 跟质量无关，单独归一类。
    const state = isProbe ? 'probe' : isRejected ? 'rejected' : landed ? 'landed' : pending ? 'pending' : 'stale';
    rows.push({ file: n, state });
  }
  const count = (s) => rows.filter((r) => r.state === s).length;
  const total = rows.length;
  const probe = count('probe');
  const landed = count('landed');
  const pending = count('pending');
  const qualified = landed + pending;
  return {
    ok: true,
    dir: d,
    total,
    landed,
    pending,
    rejected: count('rejected'),
    probe,
    stale: count('stale'),
    rate: total ? landed / total : null,
    qualityRate: qualified ? landed / qualified : null,
    rows,
  };
}

const pct = (x) => (x == null ? '—' : (x * 100).toFixed(1) + '%');

export function formatLanded(r) {
  if (!r.ok) return r.reason;
  if (!r.total) return '补丁目录是空的：' + r.dir + '（还没 patch 过，谈不上落地率）';
  const L = [];
  const rej = r.rejected || 0;
  const probe = r.probe || 0;
  const real = r.total - probe;
  L.push('补丁账：' + r.total + ' 份 · 已进代码 ' + r.landed + ' · 合格但没落地 ' + r.pending + ' · 验收被拒 ' + rej + ' · 已对不上 ' + r.stale + (probe ? ' · 测试探针 ' + probe + '（不算产物）' : ''));
  L.push('');
  L.push('真实产物 ' + real + ' 份（探针已剔出分母）· 合格品落地率 ' + pct(r.qualityRate));
  if (r.qualityRate != null && r.qualityRate < 0.5) {
    L.push('');
    L.push('⚠ 合格的产物过半没被用上 —— 它们对世界零影响，好坏无从验证（没有使用就没有反馈）。');
    L.push('  该做的：从「合格但没落地」里挑一份，真跑一遍 apply → 测试 → 提交。');
  }
  if (rej >= 5) {
    L.push('');
    L.push('真被拒 ' + rej + ' 份 —— 这才是效率的真漏斗：每 1 份能用的，前面要先跑 ' + (real / Math.max(1, r.landed + r.pending)).toFixed(1) + ' 次。');
    L.push('  → 别急着加并行，先查这 ' + rej + ' 份为什么被拒（同一个原因就一次修掉）。');
  }
  return L.join(String.fromCharCode(10));
}