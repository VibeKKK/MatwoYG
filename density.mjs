#!/usr/bin/env node
// density.mjs —— 量判官密度（断言/千行 + 外部尺子占比）。用法：
//   node density.mjs                    量本仓库
//   node density.mjs --repo _external/undici
//   node density.mjs --repo . --json
//   node density.mjs --repo . --external _external
import { densityOf, formatDensity } from './lib/oracle-density.mjs';

const argv = process.argv.slice(2);
const arg = (name, dflt = '') => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const repo = arg('--repo', process.cwd());
const externalRoots = ['_external'];
for (let i = 0; i < argv.length; i += 1) if (argv[i] === '--external' && argv[i + 1]) externalRoots.push(argv[i + 1]);

const d = densityOf(repo, { externalRoots });
if (argv.includes('--json')) process.stdout.write(JSON.stringify(d, null, 2) + '\n');
else console.log(formatDensity(d));
process.exit(d && d.ok ? 0 : 3);
