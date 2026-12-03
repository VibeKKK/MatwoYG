// exp/regress/seam-hint.mjs —— 「这条 commit 该把哪一段抽成纯函数」（atwo-seam-hint/1）
//
// 它只指路，不写代码：给出文件、函数、行号范围、建议函数名。
// 用法：
//   node exp/regress/seam-hint.mjs --sha 8f9afc49
//   node exp/regress/seam-hint.mjs --sha 8f9afc49 --json
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { seamHintsOf, formatSeamHints } from '../../lib/regress.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const argv = process.argv.slice(2);
const arg = (name, dflt = '') => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : dflt;
};

const sha = arg('--sha');
if (!sha) {
  console.log('用法：node exp/regress/seam-hint.mjs --sha <commit> [--json]');
  process.exit(2);
}

const git = (args) => execFileSync('git', args, {
  cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
});

const patch = git(['show', sha]);
const parent = git(['rev-parse', sha + '^']).trim();
const readFile = (p) => { try { return git(['show', parent + ':' + p]); } catch { return null; } };

const r = seamHintsOf(patch, { readFile });
const out = Object.assign({ sha, parent }, r);

if (argv.includes('--json')) {
  console.log(JSON.stringify(out, null, 2));
} else {
  console.log('接缝提示 · ' + sha.slice(0, 8) + '（parent ' + parent.slice(0, 8) + '）');
  console.log(formatSeamHints(r));
}
process.exit(0);
