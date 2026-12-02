// lib/regress-cli.mjs —— `atwo regress`：把「从 git 历史造判官」变成能跑的一条命令。
//
// 两个子命令：
//   scan  [--limit N]                扫历史：哪些 commit 改了源码却没改测试（= 没留下尺子）
//   judge <sha> --cmd "<命令>"       真判：坏树红 / 好树绿 / 把修复反变异回去必须再红
//
// 为什么判据要三条而不是两条：只有「坏红好绿」挡不住「测试本来就不稳」和
// 「测试根本没盯住这个 bug」——加一条变异再红，才把「这条尺子量的是这个 bug」钉住。
//
// 隔离：两棵树都用 git worktree 建在 .atw/regress/ 下，跑完 --force 删掉，不动主工作树。

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { scanGitHistory, exportTree, judgeCandidate, formatRegress } from './regress.mjs';
import { mineCandidates, writeBoard, formatBoard } from './regress-mine.mjs';
import { draftFor, fillPrompt, extractCode, judgeDraft, formatDraft } from './sensor-draft.mjs';
import { judgePrompt, parseJudgement, agree, appendLedger, formatAgree, readLedgerRows } from './judge-agree.mjs';
import { auditSamples, writeAudit, formatAudit, AUDIT_REL } from './judge-audit.mjs';
import { resolveAsk } from './lanes.mjs';

// --samples 曾经只当「sha 片段过滤器」用，于是 --samples 3 一个样本都配不上、
// 还提示「先 fill」——实测踩过。纯数字现在表示「取几条」，抽出来为了能单测。
export function pickSampleFiles(dir, samplesArg, limit) {
  const raw = String(samplesArg || '').split(',').map((s) => s.trim()).filter(Boolean);
  const numeric = raw.length === 1 && /^\d+$/.test(raw[0]) ? Number(raw[0]) : 0;
  const want = numeric ? [] : raw;
  const cap = numeric || Number(limit) || 6;
  let files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((x) => /^filled-.*\.mjs$/.test(x)) : [];
  if (want.length) files = files.filter((x) => want.some((w) => x.includes(w)));
  return files.sort().slice(0, cap);
}

// 判官看哪些文件：不能写死 lib/ 前缀（外部仓库源码在 index.js / src/ 下），
// 排除测试与文档，只留代码，最多 3 个。
export function pickContextFiles(nameList) {
  return String(nameList || '')
    .split('\n')
    .map((x) => x.trim())
    .filter((x) => /\.(mjs|js|cjs|ts)$/.test(x))
    .filter((x) => !/(^|\/)(test|tests|__tests__)\//.test(x) && !/(^|\/)(test|spec)(\.|[-_])/.test(x) && !/\.(test|spec)\./.test(x) && !/^docs?\//.test(x))
    .slice(0, 3);
}

function takeOpt(args, name) {
  const list = Array.isArray(args) ? args : [];
  for (let i = 0; i < list.length; i += 1) {
    const a = String(list[i]);
    if (a === name) return list[i + 1] === undefined ? '' : String(list[i + 1]);
    if (a.startsWith(name + '=')) return a.slice(name.length + 1);
  }
  return '';
}

function rmTree(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 删不掉就留着，报告里会说 */ }
}

function run(cmd, dir, timeoutMs) {
  const r = spawnSync(cmd, { cwd: dir, shell: true, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, windowsHide: true });
  return { ok: r.status === 0, code: r.status, out: String(r.stdout || '') + String(r.stderr || '') };
}

export function makeRegressVerb({ cwd, EXIT } = {}) {
  const ex = EXIT || {};
  const okCode = ex.ok === undefined ? 0 : ex.ok;
  const redCode = ex.accept === undefined ? 4 : ex.accept;
  const usageCode = ex.usage === undefined ? 2 : ex.usage;

  // async：fill 子命令要等通道回话；其余子命令同步返回，await 一样成立。
  return async function cmdRegress(args = [], RESULT = { data: {} }) {
    // 判官量的是「当前站在哪个仓库里」，所以默认取 process.cwd()，不是 atwo 自己的安装目录；
    // --repo 只是显式指到别的仓库（自测用临时仓库时必需）。
    const root = String(takeOpt(args, '--repo') || '') || process.cwd();
    const asJson = args.includes('--json');
    const sub = String(args[0] || 'scan');

    if (sub === 'scan' || sub === 'list') {
      const limit = Number(takeOpt(args, '--limit')) || 120;
      const r = scanGitHistory(root, { limit });
      RESULT.data = { regress: r };
      // --json 的包装由 atwo.mjs 主函数统一做（它会打 {ok,verb,exitCode,data,log}），
      // 这里再写一份裸 JSON 会变成「两个 JSON 拼一起」，下游 parse 直接失败（踩过）。
      if (!asJson) console.log(formatRegress(r));
      return r.ok ? okCode : redCode;
    }

    if (sub === 'mine') {
      // 批量：一条 commit 只建一次两棵树，用仓库里已有的测试当候选传感器逐个判。
      const limit = Number(takeOpt(args, '--limit')) || 20;
      const scanR = scanGitHistory(root, { limit });
      if (!scanR.ok) {
        RESULT.data = { regress: { ok: false, why: scanR.why } };
        if (!asJson) console.log('✗ 扫历史失败：' + scanR.why);
        return redCode;
      }
      const only = takeOpt(args, '--only');
      let cands = scanR.candidates;
      if (only) { const want = only.split(',').map((s) => s.trim()).filter(Boolean); cands = cands.filter((c) => want.some((w) => c.sha.startsWith(w))); }
      const cap = Number(takeOpt(args, '--max')) || 20;
      cands = cands.slice(0, cap);
      if (!cands.length) {
        RESULT.data = { regress: { ok: true, rows: [], summary: { candidates: 0, verified: 0, noGradient: 0, noSensor: 0, other: 0 } } };
        if (!asJson) console.log('这一批没有候选（改了源码却没改测试的 commit 一条也没有）。');
        return okCode;
      }
      const board = mineCandidates(root, cands, {
        timeoutMs: Number(takeOpt(args, '--timeout')) || 90000,
        maxSensors: Number(takeOpt(args, '--sensors')) || 2,
        onRow: asJson ? null : (row) => {
          const mark = row.verdict === 'verified' ? '✓' : '✗';
          console.log(mark + ' ' + row.sha.slice(0, 8) + ' · ' + row.verdict + ' · ' + String(row.why || '').slice(0, 80));
        },
      });
      const file = writeBoard(root, board);
      board.boardFile = path.relative(root, file);
      RESULT.data = { regress: board };
      if (!asJson) {
        console.log('');
        console.log(formatBoard(board));
        console.log('看板已落盘：' + board.boardFile);
      }
      return board.summary.verified > 0 ? okCode : redCode;
    }

    if (sub === 'draft') {
      const sha = String(args[1] || '').trim();
      if (!sha) { if (!asJson) console.log('draft 要一个 commit：atwo regress draft <sha>'); return usageCode; }
      const d = draftFor(root, sha, { maxSymbols: Number(takeOpt(args, '--max-symbols')) || 4 });
      RESULT.data = { regress: d };
      if (!asJson) console.log(d.ok ? formatDraft(d) : '✗ ' + d.why);
      return d.ok ? okCode : redCode;
    }

    if (sub === 'fill') {
      // 草稿 → 通道填断言 → 直接判三条。转化率就是这么一条条量出来的。
      const sha = String(args[1] || '').trim();
      const lane = takeOpt(args, '--lane') || 'deepseek';
      if (!sha) { if (!asJson) console.log('fill 要一个 commit：atwo regress fill <sha> --lane deepseek'); return usageCode; }
      const d = draftFor(root, sha, { maxSymbols: Number(takeOpt(args, '--max-symbols')) || 4 });
      if (!d.ok) { RESULT.data = { regress: { ok: false, why: d.why } }; if (!asJson) console.log('✗ ' + d.why); return redCode; }
      const show = spawnSync('git', ['-C', root, 'show', '--format=', '--unified=8', sha], { encoding: 'utf8', timeout: 120000, maxBuffer: 64 * 1024 * 1024 });
      const prompt = fillPrompt(d.draft, String(show.stdout || ''), sha);
      let ask;
      try { ask = resolveAsk(lane); } catch (e) { RESULT.data = { regress: { ok: false, why: String(e.message || e) } }; if (!asJson) console.log('✗ ' + String(e.message || e)); return redCode; }
      const timeoutMs = Number(takeOpt(args, '--timeout')) || 180000;
      const reply = await ask(prompt, { timeoutMs });
      const txt = String((reply && (reply.text || reply.addedText || reply.out)) || '');
      const picked = extractCode(txt);
      const outDir = path.join(root, '.atw', 'regress');
      fs.mkdirSync(outDir, { recursive: true });
      const codeFile = path.join(outDir, 'filled-' + sha.slice(0, 8) + '.mjs');
      if (picked.code) fs.writeFileSync(codeFile, picked.code + String.fromCharCode(10), 'utf8');
      if (!picked.ok) {
        RESULT.data = { regress: { ok: false, sha, lane, verdict: 'unjudgeable', why: picked.why, draft: d } };
        if (!asJson) console.log('✗ ' + sha.slice(0, 8) + ' · 判不出来：' + picked.why);
        return redCode;
      }
      const verdict = judgeDraft(root, sha, picked.code, { timeoutMs: Math.max(60000, Math.min(timeoutMs, 120000)) });
      RESULT.data = { regress: { ok: verdict.ok, sha, lane, verdict: verdict.verdict, why: verdict.why, facts: verdict.facts, codeFile: path.relative(root, codeFile), draft: d } };
      if (!asJson) {
        console.log((verdict.ok ? '✓ ' : '✗ ') + sha.slice(0, 8) + ' · ' + verdict.verdict + '：' + verdict.why);
        console.log('  断言落在：' + path.relative(root, codeFile));
      }
      return verdict.ok ? okCode : redCode;
    }

    if (sub === 'agree') {
      // 同一批草稿交两个判官各判一次：量的是判官之间一致不一致，不是判定本身对不对。
      const lanes = (takeOpt(args, '--lanes') || 'deepseek,qoder').split(',').map((s) => s.trim()).filter(Boolean);
      const limit = Number(takeOpt(args, '--limit')) || 6;
      const dir = path.join(root, '.atw', 'regress');
      const files = pickSampleFiles(dir, takeOpt(args, '--samples'), limit);
      if (!files.length) { if (!asJson) console.log('没有可判的样本：先 atwo regress fill <sha> --lane deepseek'); return usageCode; }
      const perAsk = Number(takeOpt(args, '--timeout')) || 120000;
      const rows = [];
      for (const file of files) {
        const code = fs.readFileSync(path.join(dir, file), 'utf8');
        const sha = file.replace(/^filled-/, '').replace(/\.mjs$/, '');
        const show = spawnSync('git', ['-C', root, 'show', '--format=', '--unified=8', sha], { encoding: 'utf8', timeout: 120000, maxBuffer: 64 * 1024 * 1024 });
        // 给判官看「那个 commit 的树」而不是它机器上的最新代码：
        // 否则它会拿 HEAD 的实现去否认一份当时正确的断言（实测踩过）。
        const names = spawnSync('git', ['-C', root, 'show', '--pretty=format:', '--name-only', sha], { encoding: 'utf8', timeout: 120000 });
        const changed = pickContextFiles(names.stdout);
        const files = [];
        for (const p of changed) {
          const body = spawnSync('git', ['-C', root, 'show', sha + ':' + p], { encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024 });
          if (body.status === 0) files.push({ path: p, text: String(body.stdout || '') });
        }
        // --with-facts：先把这条断言扔进坏树/好树/反变异跑一遍，把实测结果摆到判官面前。
        // 外部实跑证明不带事实时判官会凭印象否认机器跑出来的梯度。
        let facts = [];
        if (takeOpt(args, '--with-facts') !== null && takeOpt(args, '--with-facts') !== undefined && String(takeOpt(args, '--with-facts')) !== '0') {
          try { facts = judgeDraft(root, sha, code, { timeoutMs: 120000 }).facts || []; } catch { facts = []; }
        }
        const prompt = judgePrompt(String(show.stdout || ''), code, sha, { files, facts });
        for (const lane of lanes) {
          const t0 = Date.now();
          let parsed;
          try {
            const ask = resolveAsk(lane);
            const reply = await ask(prompt, { timeoutMs: perAsk });
            const txt = String((reply && (reply.text || reply.addedText || reply.out)) || '');
            parsed = parseJudgement(txt);
            if (!txt.trim()) parsed = { verdict: 'NO-VERDICT', cite: '', hasCite: false, why: '通道回了空内容', broke: '' };
          } catch (e) {
            parsed = { verdict: 'NO-VERDICT', cite: '', hasCite: false, why: '通道调用失败：' + String(e.message || e).slice(0, 100), broke: '' };
          }
          rows.push({ sha, lane, ...parsed, ms: Date.now() - t0 });
          if (!asJson) console.log('  ' + sha.slice(0, 8) + ' · ' + lane + ' → ' + parsed.verdict + (parsed.hasCite ? '（带引文）' : '（无引文）'));
        }
      }
      // 账本累积：这一轮只问一条通道时，历史票也参与「一致/打架」的判定 —— 三方对照是分次跑出来的。
      const merged = new Map();
      for (const r of [...readLedgerRows(root), ...rows]) merged.set(r.sha + '|' + r.lane, r);
      const all = [...merged.values()];
      const result = agree(all);
      result.asked = rows.length;
      const ledger = appendLedger(root, { rows: agree(rows).rows });
      result.ledger = path.relative(root, ledger);
      RESULT.data = { regress: result };
      if (!asJson) { console.log(''); console.log(formatAgree(result)); console.log('账本：' + result.ledger); }
      return result.conflict > 0 ? redCode : okCode;
    }

    if (sub === 'audit') {
      // 判官准确率：机器三判据当金标准，量判官票对不对（不是量彼此一不一致）。
      const dir = path.join(root, '.atw', 'regress');
      const limit = Number(takeOpt(args, '--limit')) || 8;
      const files = (fs.existsSync(dir) ? fs.readdirSync(dir).filter((x) => /^filled-.*\.mjs$/.test(x)) : []).slice(0, limit);
      if (!files.length) { if (!asJson) console.log('没有样本：先 atwo regress fill <sha> --lane deepseek'); return usageCode; }
      const timeoutMs = Number(takeOpt(args, '--timeout')) || 90000;
      const items = [];
      for (const file of files) {
        const code = fs.readFileSync(path.join(dir, file), 'utf8');
        const sha = file.replace(/^filled-/, '').replace(/\.mjs$/, '');
        const r = judgeDraft(root, sha, code, { timeoutMs: Math.max(60000, Math.min(timeoutMs, 120000)) });
        items.push({ sha, sensor: 'sensor.mjs', machineVerdict: r.verdict, machineWhy: r.why });
        if (!asJson) console.log('  机器判 ' + sha.slice(0, 8) + ' → ' + r.verdict);
      }
      const audit = auditSamples(root, items, readLedgerRows(root));
      const file = writeAudit(root, audit);
      audit.file = path.relative(root, file);
      RESULT.data = { regress: audit };
      if (!asJson) { console.log(''); console.log(formatAudit(audit)); console.log('报告：' + audit.file); }
      return audit.judgeTooLenient > 0 ? redCode : okCode;
    }

    if (sub !== 'judge') {
      if (!asJson) console.log(['用法：', '  atwo regress scan  [--limit N] [--repo DIR] [--json]', '  atwo regress mine  [--limit N] [--max N] [--sensors N] [--timeout ms] [--only sha,sha] [--repo DIR] [--json]', '  atwo regress judge <sha> --cmd "<在树里跑的命令>" [--timeout ms] [--repo DIR] [--json]'].join(String.fromCharCode(10)));
      return usageCode;
    }

    const sha = String(args[1] || '').trim();
    const cmd = takeOpt(args, '--cmd');
    const timeoutMs = Number(takeOpt(args, '--timeout')) || 180000;
    if (!sha || !cmd) {
      if (!asJson) console.log('judge 需要两个参数：一个 commit 和一条要在树里跑的命令（--cmd）。');
      return usageCode;
    }

    const tmpRoot = path.join(root, '.atw', 'regress');
    fs.mkdirSync(tmpRoot, { recursive: true });
    const tag = sha.slice(0, 8) + '-' + Date.now().toString(36);
    const badTree = exportTree(root, sha + '^', path.join(tmpRoot, tag + '-bad'));
    if (!badTree.ok) {
      RESULT.data = { regress: { ok: false, why: badTree.why } };
      if (!asJson) console.log('✗ 建不出坏树：' + badTree.why);
      return redCode;
    }
    const goodTree = exportTree(root, sha, path.join(tmpRoot, tag + '-good'));
    if (!goodTree.ok) {
      rmTree(path.join(tmpRoot, tag + '-bad'));
      RESULT.data = { regress: { ok: false, why: goodTree.why } };
      if (!asJson) console.log('✗ 建不出好树：' + goodTree.why);
      return redCode;
    }

    // 反变异：把这次修复反向应用回好树 —— 树回到「坏」的形状，但文件夹里是干净 checkout。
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

    const result = judgeCandidate({
      runAt: (dir) => run(cmd, dir, timeoutMs),
      badDir: badTree.dir,
      goodDir: goodTree.dir,
      mutate,
      restore,
    });

    // 收工：两棵树都拆掉（主工作树从头到尾没被碰过）
    spawnSync('git', ['-C', root, 'worktree', 'remove', '--force', goodTree.dir], { encoding: 'utf8', timeout: 120000 });
    spawnSync('git', ['-C', root, 'worktree', 'remove', '--force', badTree.dir], { encoding: 'utf8', timeout: 120000 });
    // exportTree 会在 destRoot 下面再套一层 rev 目录，所以清理要按 destRoot 删，不能只删 dirname 一次。
    rmTree(path.join(tmpRoot, tag + '-bad'));
    rmTree(path.join(tmpRoot, tag + '-good'));
    spawnSync('git', ['-C', root, 'worktree', 'prune'], { encoding: 'utf8', timeout: 60000 });

    result.sha = sha;
    result.cmd = cmd;
    RESULT.data = { regress: result };
    if (asJson) return result.ok ? okCode : redCode;
    const mark = result.ok ? '✓' : '✗';
    console.log(mark + ' ' + sha.slice(0, 8) + ' · ' + result.verdict + '：' + result.why);
    for (const f of result.facts || []) {
      const label = f.step === 'bad' ? '坏树上跑（要红）' : f.step === 'good' ? '好树上跑（要绿）' : f.step === 'mutate' ? '反变异' : '变异后再跑（要红）';
      const state = f.pass === undefined ? (f.ok ? '成' : '没成') : (f.pass ? '绿' : '红');
      console.log('  ' + label + '：' + state + (f.why ? ' · ' + f.why : ''));
    }
    return result.ok ? okCode : redCode;
  };
}
