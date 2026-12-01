// lib/sensor-draft.mjs —— 从 diff 自动出「传感器草稿」，再让通道把草稿填成可执行断言。
//
// 为什么要有这一步：regress 批量判的结论是「仓库里现成测试盯不住这些修复」（20 条 0 立）。
// 那么下一步不是抱怨没人写断言，而是量一件事：机器出骨架 + 通道填断言，能把多少条变成 verified。
// 这个转化率就是结论，不管高低。
//
// 草稿必须自带「未填写就必红」的护栏 —— 否则空壳测试在坏树上也会绿，把 no-gradient 当成成功。

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { exportTree, judgeCandidate } from './regress.mjs';

export const DRAFT_CONTRACT = 'atwo-sensor-draft/1';
export const DRAFT_GUARD = "throw new Error('草稿未填写：把 TODO 换成真断言')";

function git(repo, args, timeoutMs) {
  const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', timeout: timeoutMs || 60000, maxBuffer: 64 * 1024 * 1024 });
  return { ok: r.status === 0, out: String(r.stdout || ''), err: String(r.stderr || '').trim() };
}

function run(cmd, dir, timeoutMs) {
  const r = spawnSync(cmd, { cwd: dir, shell: true, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, windowsHide: true });
  return { ok: r.status === 0, code: r.status, out: (String(r.stdout || '') + String(r.stderr || '')).slice(0, 2000) };
}

// diff 里新增/改动的导出符号：名字、参数表、所在文件。参数表拿不到就留空数组（草稿里会写 TODO）。
export function symbolsFromDiff(diffText, maxSymbols = 4) {
  const out = [];
  const seen = new Set();
  let file = '';
  for (const line of String(diffText || '').split('\n')) {
    const fm = /^\+\+\+ b\/(.+)$/.exec(line);
    if (fm) { file = fm[1].trim(); continue; }
    if (!line.startsWith('+')) continue;
    const body = line.slice(1);
    let m = /^export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/.exec(body);
    let kind = 'function';
    if (!m) { m = /^export\s+const\s+([A-Za-z_$][\w$]*)\s*=/.exec(body); kind = 'const'; }
    if (!m) continue;
    const name = m[1];
    if (seen.has(name)) continue;
    seen.add(name);
    const params = m[2] ? m[2].split(',').map((s) => s.trim().split(/[=\s]/)[0]).filter(Boolean) : [];
    out.push({ name, kind, file, params, arity: params.length });
    if (out.length >= maxSymbols) break;
  }
  return out;
}

export function draftFor(repo, sha, opts = {}) {
  const show = git(repo, ['show', '--format=', '--unified=8', sha], 120000);
  if (!show.ok) return { ok: false, why: 'git show 失败：' + show.err };
  const symbols = symbolsFromDiff(show.out, Number(opts.maxSymbols) || 4);
  const files = [...new Set(symbols.map((s) => s.file).filter(Boolean))];
  const L = [];
  L.push('// 传感器草稿（atwo regress draft 生成）—— 目标：在修复前必红、修复后必绿。');
  L.push('// 允许你用仓库里任何已存在的模块；不要新增依赖，不要碰网络。');
  for (const f of files) L.push("import * as mod_" + f.replace(/[^\w]/g, '_') + " from './" + f + "';");
  L.push("import assert from 'node:assert';");
  L.push('');
  if (!symbols.length) {
    L.push('// 这条 diff 没有新增/改动的导出符号 —— 只能盯行为，盯不住签名。');
    L.push('// TODO: 写一条能区分「修复前」「修复后」的断言。');
    L.push(DRAFT_GUARD + ';');
  }
  for (const s of symbols) {
    const ns = 'mod_' + String(s.file || '').replace(/[^\w]/g, '_');
    L.push('// ' + s.kind + ' ' + s.name + '（' + (s.file || '未知文件') + '，' + s.arity + ' 个参数）');
    L.push('// TODO: 给 ' + s.name + ' 一组能证明修复生效的输入，写出期望值。');
    L.push('assert.equal(typeof ' + ns + '.' + s.name + ', \'function\', \'' + s.name + ' 应该导出\');');
    L.push('// ' + DRAFT_GUARD);
    L.push('');
  }
  L.push("console.log('sensor ok');");
  return { ok: true, contract: DRAFT_CONTRACT, sha, symbols, files, draft: L.join('\n') };
}

// 让通道把草稿填成可执行断言：给它 diff 摘要 + 草稿，只要它回一个代码块。
export function fillPrompt(draft, diffText, sha) {
  const clip = String(diffText || '').split('\n').slice(0, 220).join('\n');
  return [
    '你在给一个真实 bug 修复写「传感器测试」。判据只有三条：这条测试必须在修复前失败、修复后通过、把修复反向变异回去再次失败。',
    '',
    'commit: ' + String(sha).slice(0, 12),
    '',
    '## diff（截断到 220 行）',
    '```diff',
    clip,
    '```',
    '',
    '## 自动生成的草稿（TODO 要你换成真断言）',
    '```js',
    draft,
    '```',
    '',
    '要求：',
    '1. 只输出一个 ```js 代码块，里面是一份完整可 `node 文件` 直接跑的测试；','2. 用 node:assert，不许装包、不许联网、不许读 .atw 之外的文件；',
    '3. 断言必须针对这次 diff 改的行为（不是「类型是函数」这种恒真断言）；',
    '4. 如果这堆改动根本判不出来（纯日志措辞、纯注释、没有可观察行为），就只输出一行 `// UNJUDGEABLE: 理由` 的代码块，不要硬编。',
    '5. 这段代码会被拷进两个临时 checkout 的根目录里跑，所以 import 只能写相对路径（./lib/xxx.mjs），绝对不许出现 D:\\ 这类绝对路径或 file:// —— 踩过：绝对路径在 Windows 上直接 ERR_UNSUPPORTED_ESM_URL_SCHEME。',
    '6. 不许假设仓库根有 node_modules、不许调用 atwo 命令行、不许读 .atw 下的产物；只许 import 仓库里 git 跟踪的模块。',
    '7. 先在心里把断言在「修复后」的代码上跑一遍：它必须在好版本上绿。你要断言的是修好之后确实成立的行为，不是你以为它应该成立的行为。',
  ].join('\n');
}

export function extractCode(text) {
  const s = String(text || '');
  const m = /```(?:js|javascript)?\s*\n([\s\S]*?)```/.exec(s);
  const code = (m ? m[1] : s).trim();
  if (/UNJUDGEABLE\s*:/.test(code)) return { ok: false, why: code.split('\n').find((l) => /UNJUDGEABLE/.test(l)).slice(0, 160), code };
  if (!/assert/.test(code)) return { ok: false, why: '通道给的代码里没有 assert —— 不算断言', code };
  return { ok: true, code };
}

// 把填好的断言塞进两棵树（坏/好）里跑三条判据。文件放在树根，import 路径照草稿的 './lib/...' 写法。
// 只在「读源码文本 + 正则匹配」的传感器：坏树上红是因为字符串消失，不是因为行为坏了。
// 三判据（坏红/好绿/反变异再红）全都看不出来，所以必须在进树之前就用静态痕迹拦下来。
// 实测来源：8f9afc49 被判 verified，两位判官都一致 REVISE（「只能证明某段字符串存在」）。
export function textOnlySensor(code) {
  const s = String(code || '');
  // 判据只有三条：读文件 + 对文本做断言 + 没有 import 任何相对模块。
  // 不写死 "lib/" 是因为草稿常写成 join(here, 'lib', 'x.mjs')。
  const readsFile = /readFileSync\s*\(/.test(s);
  const assertsText = /assert\.match\s*\(/.test(s) || /assert\.doesNotMatch\s*\(/.test(s) || /\.match\s*\(/.test(s);
  const importsRel = /from\s+'\.\.?\/[^']+'/.test(s) || /import\(\s*['"]\.\.?\//.test(s);
  return readsFile && assertsText && !importsRel;
}

export function judgeDraft(repo, sha, code, opts = {}) {
  if (opts.skipTextOnlyGuard !== true && textOnlySensor(code)) {
    return {
      ok: false,
      verdict: 'text-only-sensor',
      why: '这份断言读的是源码文本再匹配字符串，不是 import 模块跑行为 —— 坏树上红只说明那几个字消失了（换注释也红）。要么改成 import + 调函数，要么人工确认。',
    };
  }
  const tmpRoot = path.join(repo, '.atw', 'regress');
  fs.mkdirSync(tmpRoot, { recursive: true });
  const tag = 'draft-' + String(sha).slice(0, 8) + '-' + Date.now().toString(36);
  const badRoot = path.join(tmpRoot, tag + '-bad');
  const goodRoot = path.join(tmpRoot, tag + '-good');
  const timeoutMs = Number(opts.timeoutMs) || 60000;
  const bad = exportTree(repo, sha + '^', badRoot);
  if (!bad.ok) return { ok: false, verdict: 'tree-failed', why: bad.why };
  const good = exportTree(repo, sha, goodRoot);
  if (!good.ok) {
    spawnSync('git', ['-C', repo, 'worktree', 'remove', '--force', bad.dir], { encoding: 'utf8', timeout: 60000 });
    try { fs.rmSync(badRoot, { recursive: true, force: true }); } catch {}
    return { ok: false, verdict: 'tree-failed', why: good.why };
  }
  const writeSensor = (dir) => { fs.writeFileSync(path.join(dir, 'sensor.mjs'), code, 'utf8'); return { ok: true } };
  const mutate = (dir) => {
    const r = spawnSync('git', ['-C', dir, 'revert', '--no-commit', '--no-edit', sha], { encoding: 'utf8', timeout: 60000 });
    if (r.status !== 0) return { ok: false, why: '反向应用修复失败：' + String(r.stderr || '').trim().slice(0, 120) };
    return { ok: true };
  };
  const restore = (dir) => {
    spawnSync('git', ['-C', dir, 'revert', '--abort'], { encoding: 'utf8', timeout: 60000 });
    spawnSync('git', ['-C', dir, 'reset', '--hard', 'HEAD'], { encoding: 'utf8', timeout: 60000 });
    spawnSync('git', ['-C', dir, 'clean', '-fd'], { encoding: 'utf8', timeout: 120000 });
  };
  writeSensor(bad.dir);
  writeSensor(good.dir);
  const result = judgeCandidate({
    runAt: (dir) => { writeSensor(dir); return run('node sensor.mjs', dir, timeoutMs); },
    badDir: bad.dir,
    goodDir: good.dir,
    mutate,
    restore,
  });
  spawnSync('git', ['-C', repo, 'worktree', 'remove', '--force', good.dir], { encoding: 'utf8', timeout: 120000 });
  spawnSync('git', ['-C', repo, 'worktree', 'remove', '--force', bad.dir], { encoding: 'utf8', timeout: 120000 });
  try { fs.rmSync(badRoot, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(goodRoot, { recursive: true, force: true }); } catch {}
  spawnSync('git', ['-C', repo, 'worktree', 'prune'], { encoding: 'utf8', timeout: 60000 });
  return { ...result, sha };
}

export function formatDraft(d) {
  if (!d || !d.ok) return '✗ ' + ((d && d.why) || '没有草稿');
  return ['草稿：' + (d.symbols.length ? d.symbols.map((s) => s.name).join(' / ') : '（没有导出符号可盯）'), d.draft].join('\n');
}
