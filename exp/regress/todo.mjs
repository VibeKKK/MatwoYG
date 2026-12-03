// exp/regress/todo.mjs —— 「该给哪些 commit 写测试」的待办清单（atwo-regress-todo/1）
//
// 逻辑：扫 git 历史 → 逐条判可判性 → 挑出「判成 good/ok」但还没有候选测试的 commit。
// 它只产出清单，不写测试：写测试要人或通道。清单进 memory/regress-todo.json 后
// 人和通道都能照单干活，不用每次翻 git log 猜。
//
// 用法：
//   node exp/regress/todo.mjs                # 默认扫 80 条
//   node exp/regress/todo.mjs --limit 200
//   node exp/regress/todo.mjs --write        # 落 memory/regress-todo.json
//   node exp/regress/todo.mjs --json
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// 注意：limit 是「往回扫多少个 commit」，不是「最多出几条候选」——40 只能扫出 2 条。
import { scanGitHistory, judgeabilityOf } from '../../lib/regress.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const argv = process.argv.slice(2);
const arg = (name, dflt = '') => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : dflt;
};

const git = (args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
const limit = Number(arg('--limit', '200')) || 200;

// 已有候选测试的 sha：从 exp/regress/auto.mjs 的 KNOWN 与文件名都能看出来，
// 这里用最笨也最准的办法 —— 读 auto.mjs 里的 sha 列表。
function knownShas() {
  const src = fs.readFileSync(path.join(HERE, 'auto.mjs'), 'utf8');
  const set = new Set();
  for (const m of src.matchAll(/\['([0-9a-f]{7,40})'\s*,\s*'([^']+)'\]/g)) set.add(m[1]);
  return set;
}

const scanned = scanGitHistory('.', { limit });
const cands = Array.isArray(scanned) ? scanned : (scanned.candidates || []);
const known = knownShas();
// auto.mjs 里写的是短 sha（'3ccc5811'），scanGitHistory 给的是全长 sha —— 按前缀认，别按相等认。
const isKnown = (sha) => {
  if (known.has(sha)) return true;
  for (const k of known) if (sha.startsWith(k) || k.startsWith(sha)) return true;
  return false;
};

const rows = [];
for (const c of cands) {
  const sha = c.sha || c.commit;
  if (!sha) continue;
  if (isKnown(sha)) continue; // 已经有候选测试了，不在待办里
  let patch = '';
  let parent = '';
  try { patch = git(['show', sha]); } catch { continue; }
  try { parent = git(['rev-parse', sha + '^']).trim(); } catch { parent = ''; }
  const readFile = parent ? (p) => { try { return git(['show', parent + ':' + p]); } catch { return null; } } : null;
  const pred = judgeabilityOf(patch, readFile ? { readFile } : {});
  if (!['good', 'ok'].includes(pred.grade)) continue;
  rows.push({
    sha,
    subject: String(c.subject || c.message || '').split('\n')[0].slice(0, 80),
    grade: pred.grade,
    files: pred.files || [],
    reason: (pred.reasons || []).join('；'),
  });
}

const out = { contract: 'atwo-regress-todo/1', ok: true, scanned: cands.length, todo: rows.length, rows };

if (argv.includes('--json')) {
  console.log(JSON.stringify(out, null, 2));
} else {
  console.log('扫了 ' + out.scanned + ' 条 commit · 判成可判且缺测试的 ' + out.todo + ' 条');
  for (const r of rows.slice(0, 12)) console.log('  ' + r.sha + '  ' + r.grade.padEnd(4) + '  ' + r.subject);
  if (rows.length > 12) console.log('  …另有 ' + (rows.length - 12) + ' 条，见 --json');
}

if (argv.includes('--write')) {
  fs.mkdirSync(path.join(ROOT, 'memory'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'memory', 'regress-todo.json'), JSON.stringify(out, null, 2) + '\n', 'utf8');
  console.log('已写入 memory/regress-todo.json');
}

process.exit(0);
