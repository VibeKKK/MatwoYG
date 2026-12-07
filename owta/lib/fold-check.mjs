// owta/lib/fold-check.mjs —— owta 借 atwo 的折叠核验（2026-12-07，用户「可以全部实现」②）
//
// owta 的判定一直是「跑测试、数通过条数」（judge-contract 的 cases + baseline），
// 它判得动「这个个体能不能算出正确答案」，判不动「这句话引的那一行是不是真那么写的」。
// atwo 的折叠核验刚好补这一半：本地逐字比对，0 次模型调用。
//
// 跨目录 import 是既有做法（owta/lib/consistency-run.mjs 已经 import ../../lib/consistency.mjs）。
import path from 'node:path';
import fs from 'node:fs';
import { foldOne, foldGate, toMarkdown, snapMapOf } from '../../lib/fold.mjs';
import { unify, formatUnified, STATE, reconcile } from '../../lib/verdict-unify.mjs';

export { STATE, reconcile };

// 一段文本 → 统一判定。base 是引用里那些相对路径的锚点（默认当前仓库根）。
export function checkText(base, text, opts = {}) {
  const one = foldOne(path.resolve(base), opts.id || 'text', text, {
    file: opts.file,
    snapMap: opts.snapMap || undefined,
  });
  return {
    ...unify({ ...one, contract: 'atwo-fold/1' }),
    fold: one,
    // 表格要的是 foldGate 的批次摘要，不是单份 foldOne 的原始结果。
    md: toMarkdown({ taskId: (opts.id || 'text'), at: new Date().toISOString(), gate: foldGate([one]), children: [one] }),
  };
}

// 文件 → 统一判定（owta 的产物、战报、peer 回答都可以丢进来）。
// 文件里的引用一律按 base（仓库根）解，不按文件所在目录解 ——
// 一份放在 .atw/ 下的自述里写「lib/genes.mjs:8」，指的是仓库里的 lib/genes.mjs，不是 .atw/lib/。
export function checkFile(base, file) {
  const root = path.resolve(base);
  const cand = path.isAbsolute(file) ? file : path.join(root, file);
  const abs = fs.existsSync(cand) ? cand : path.resolve(process.cwd(), file);
  if (!fs.existsSync(abs)) throw new Error('找不到要核的文件：' + file + '（按 ' + root + ' 与当前目录都试过了）');
  const text = fs.readFileSync(abs, 'utf8');
  // 单文件时「第 N 行」是唯一所指，把路径交给收集器（与 atwo 的 singleFile 同语义）。
  return { ...checkText(root, text, { file: abs, id: path.basename(abs) }), file: abs };
}

export function formatCheck(r) {
  const lines = [formatUnified(r)];
  const bad = ((r.fold && r.fold.items) || []).filter((x) => !x.ok);
  for (const b of bad.slice(0, 6)) lines.push('  · ' + (b.file || '?') + ':' + (b.line || '?') + ' —— ' + (b.why || '对不上'));
  if (bad.length > 6) lines.push('  · …还有 ' + (bad.length - 6) + ' 条对不上');
  return lines.join(String.fromCharCode(10));
}

export { snapMapOf };
