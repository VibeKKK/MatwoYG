// lib/regress-mine.mjs —— 批量造判官：一条 commit 建一次树，拿「仓库里已有的测试」当候选传感器逐个判。
//
// 为什么需要批量：judge 一次只判一条、且每条都新建两棵树。要回答「历史上有多少修复能配上一把尺子」，
// 必须一次扫一批，并且用已有测试（而不是新写断言）当传感器 —— 这正是要量的东西：现成测试够不够。
//
// 诚实的预期：大部分候选会是 no-gradient（坏树上也绿）。那个比例本身就是结论，不要为了好看改判据。

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { exportTree, judgeCandidate } from './regress.mjs';

export const BOARD_REL = path.join('.atw', 'regress', 'board.json');
export const MINE_CONTRACT = 'atwo-regress-board/1';

function git(repo, args, timeoutMs) {
  const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', timeout: timeoutMs || 60000, maxBuffer: 32 * 1024 * 1024 });
  return { ok: r.status === 0, out: String(r.stdout || ''), err: String(r.stderr || '').trim() };
}

function run(cmd, dir, timeoutMs) {
  const r = spawnSync(cmd, { cwd: dir, shell: true, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, windowsHide: true });
  return { ok: r.status === 0, code: r.status, out: (String(r.stdout || '') + String(r.stderr || '')).slice(0, 1200) };
}

function rmTree(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 删不掉就留着，报告里会说 */ }
}

// 一个测试文件凭什么可能盯住某个源码文件：名字撞上（outcome.mjs → outcome.test.mjs）算强信号，
// 里面 import 了它算中信号。两条都没有的测试不拿来试，省时间也免得把「无关测试恰好红」当成梯度。
export function pickSensors(repo, sha, files, opts = {}) {
  const max = Number(opts.max) || 2;
  const listed = git(repo, ['ls-tree', '-r', '--name-only', sha, '--', 'test'], 60000);
  const tests = listed.out.split('\n').map((s) => s.trim()).filter((f) => /\.(mjs|cjs|js)$/.test(f));
  const score = new Map();
  for (const srcFile of [...new Set(files)]) {
    const base = path.basename(srcFile).replace(/\.(mjs|cjs|ts|js)$/, '');
    if (!base) continue;
    const grep = git(repo, ['grep', '-l', '-F', '-e', base + '.mjs', '-e', base + '.js', sha, '--', 'test'], 60000);
    const importers = new Set(grep.ok ? grep.out.split('\n').map((s) => s.trim()).filter(Boolean) : []);
    for (const t of tests) {
      let s = score.get(t) || 0;
      if (t.toLowerCase().includes(base.toLowerCase())) s += 3;
      if (importers.has(t)) s += 2;
      if (s) score.set(t, s);
    }
  }
  return [...score.entries()].sort((a, b) => b[1] - a[1]).slice(0, max).map((e) => e[0]);
}

export function mineCandidates(repo, candidates, opts = {}) {
  const tmpRoot = path.join(repo, '.atw', 'regress');
  fs.mkdirSync(tmpRoot, { recursive: true });
  const timeoutMs = Number(opts.timeoutMs) || 90000;
  const maxSensors = Number(opts.maxSensors) || 2;
  const onRow = typeof opts.onRow === 'function' ? opts.onRow : null;
  const rows = [];
  const startedAt = Date.now();

  for (const c of candidates) {
    const tag = c.sha.slice(0, 8) + '-' + Date.now().toString(36);
    const badRoot = path.join(tmpRoot, tag + '-bad');
    const goodRoot = path.join(tmpRoot, tag + '-good');
    const row = { sha: c.sha, date: c.date, subject: c.subject, files: c.files, sensors: [], verdict: 'no-sensor', why: '', facts: [] };
    const bad = exportTree(repo, c.sha + '^', badRoot);
    if (!bad.ok) {
      row.verdict = 'tree-failed';
      row.why = bad.why;
      rows.push(row);
      if (onRow) onRow(row);
      continue;
    }
    const good = exportTree(repo, c.sha, goodRoot);
    if (!good.ok) {
      row.verdict = 'tree-failed';
      row.why = good.why;
      spawnSync('git', ['-C', repo, 'worktree', 'remove', '--force', bad.dir], { encoding: 'utf8', timeout: 60000 });
      rmTree(badRoot);
      rows.push(row);
      if (onRow) onRow(row);
      continue;
    }

    row.sensors = pickSensors(repo, c.sha, c.files, { max: maxSensors });
    if (!row.sensors.length) {
      row.why = '仓库里没有测试碰过这些文件（名字没撞上、也没 import 它们）';
    }

    const mutate = (dir) => {
      const r = spawnSync('git', ['-C', dir, 'revert', '--no-commit', '--no-edit', c.sha], { encoding: 'utf8', timeout: 60000 });
      if (r.status !== 0) return { ok: false, why: '反向应用修复失败：' + String(r.stderr || '').trim().slice(0, 120) };
      return { ok: true };
    };
    const restore = (dir) => {
      spawnSync('git', ['-C', dir, 'revert', '--abort'], { encoding: 'utf8', timeout: 60000 });
      spawnSync('git', ['-C', dir, 'reset', '--hard', 'HEAD'], { encoding: 'utf8', timeout: 60000 });
      spawnSync('git', ['-C', dir, 'clean', '-fd'], { encoding: 'utf8', timeout: 120000 });
    };

    for (const sensor of row.sensors) {
      const verdict = judgeCandidate({
        runAt: (dir) => run('node ' + sensor, dir, timeoutMs),
        badDir: bad.dir,
        goodDir: good.dir,
        mutate,
        restore,
      });
      row.tried = row.tried || [];
      row.tried.push({ sensor, verdict: verdict.verdict, why: verdict.why });
      if (verdict.ok) { row.verdict = 'verified'; row.why = verdict.why; row.facts = verdict.facts; row.sensor = sensor; break; }
      // no-gradient 只说明这把尺子太钝，换下一把继续试；其它结论先记下，别覆盖已记的更具体的失败原因。
      if (row.verdict === 'no-sensor' || row.verdict === 'no-gradient') {
        row.verdict = verdict.verdict;
        row.why = verdict.why;
        row.facts = verdict.facts;
        row.sensor = sensor;
      }
    }
    if (row.verdict === 'no-gradient' && row.tried && row.tried.length > 1) row.why += '（试了 ' + row.tried.length + ' 把尺子，全都太钝）';
    if ((row.verdict === 'no-sensor') && !row.why) row.why = '没有可用传感器';

    spawnSync('git', ['-C', repo, 'worktree', 'remove', '--force', good.dir], { encoding: 'utf8', timeout: 120000 });
    spawnSync('git', ['-C', repo, 'worktree', 'remove', '--force', bad.dir], { encoding: 'utf8', timeout: 120000 });
    rmTree(badRoot);
    rmTree(goodRoot);
    spawnSync('git', ['-C', repo, 'worktree', 'prune'], { encoding: 'utf8', timeout: 60000 });

    rows.push(row);
    if (onRow) onRow(row);
  }

  const tally = (v) => rows.filter((r) => r.verdict === v).length;
  return {
    ok: true,
    contract: MINE_CONTRACT,
    at: new Date().toISOString(),
    ms: Date.now() - startedAt,
    scanned: candidates.length,
    rows,
    summary: {
      candidates: rows.length,
      verified: tally('verified'),
      noGradient: tally('no-gradient'),
      noSensor: tally('no-sensor'),
      other: rows.length - tally('verified') - tally('no-gradient') - tally('no-sensor'),
    },
  };
}

export function writeBoard(repo, board) {
  const file = path.join(repo, BOARD_REL);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(board, null, 2) + '\n', 'utf8');
  return file;
}

export function formatBoard(board) {
  const L = [];
  if (!board || !board.ok) { L.push('✗ ' + ((board && board.why) || '没有结果')); return L.join('\n'); }
  const s = board.summary;
  L.push('批量判：' + s.candidates + ' 条候选 · 立起判官 ' + s.verified + ' 条 · 尺子太钝 ' + s.noGradient + ' 条 · 没有传感器 ' + s.noSensor + ' 条 · 其它 ' + s.other + ' 条 · 用时 ' + Math.round(board.ms / 1000) + 's');
  for (const r of board.rows) {
    const mark = r.verdict === 'verified' ? '✓' : '✗';
    L.push(mark + ' ' + r.sha.slice(0, 8) + '  ' + String(r.subject).slice(0, 46));
    L.push('    ' + r.verdict + '：' + String(r.why || '').slice(0, 110));
    if (r.sensor) L.push('    传感器：' + r.sensor);
  }
  if (s.verified === 0) L.push('  （这一批一条都立不起来 —— 不是判官不行，是仓库里没有测试盯住这些修复）');
  return L.join('\n');
}
