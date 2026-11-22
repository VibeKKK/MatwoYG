// quarry/lib/smelt.mjs —— 回装：把矿里挖出来的产物装回真仓库，并证明没弄坏别的。
//
// 唯一判据是仓库自己的测试，不是产物自己的说法，也不是「它看起来对」：
//   1. 装回目标文件（先留 .bak）；
//   2. 跑这个单元自己的测试 —— 红就立刻回滚，连全量都不用跑；
//   3. 绿了再跑全量（`node test/all.mjs --quiet`，几十秒到几分钟）—— 红也回滚。
//
// 为什么必须全量：单文件题目只保证「这个单元的测试过」，不保证它没破坏别人对它的调用。
// 回滚是原子的（写临时文件再 rename），半途被杀也不会留下半个文件。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

function readIf(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/**
 * 找出所有「提到这个单元」的测试文件 —— 一个单元常常不止一个测试：
 * apispec 有 test/apispec.test.mjs（行为）与 test/apispec_spec.test.mjs（契约），
 * 只跑前者就会把「过了判官、破了契约」的产物放进仓库（2026-11-20 实测）。
 * 匹配用 basename 与相对路径两种写法，宁可多跑几个测试，也不能漏。
 */
export function unitTestsFor(repo, seam) {
  const dir = path.join(repo, 'test');
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((x) => x.endsWith('.mjs'));
  } catch {
    return [seam.test];
  }
  const base = path.basename(seam.unit);
  const rel = String(seam.unit).replace(/\\/g, '/');
  const hits = [];
  for (const name of names) {
    if (name === 'all.mjs') continue;
    const text = readIf(path.join(dir, name)) || '';
    if (text.includes(base) || text.includes(rel)) {
      const relTest = path.posix.join('test', name); // 统一用正斜杠，避免 test\x 与 test/x 重复
      if (!hits.includes(relTest)) hits.push(relTest);
    }
  }
  const seamTest = String(seam.test).split('\\').join('/');
  if (!hits.includes(seamTest)) hits.unshift(seamTest);
  return hits;
}

/** 原子替换：先写 tmp 再 rename —— 中途被杀也只会留下 tmp，目标文件要么旧要么新。 */
export function atomicWrite(file, text) {
  const tmp = file + '.quarry-tmp';
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

export function runNode(args, cwd, timeoutMs = 300000) {
  const r = spawnSync(process.execPath, args, { cwd, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 });
  return { status: r.status, out: String(r.stdout || ''), err: String(r.stderr || '') };
}

/**
 * 从 test/all.mjs 的输出里抓「哪些断言红了」。
 * 只认以 FAIL 开头的那一行 —— 计数会因别人修好/弄坏而变，名字才能做集合差。
 */
export function parseFailNames(out) {
  const names = new Set();
  for (const line of String(out || "").split(/\r?\n/)) {
    const m = /^\s*FAIL\s+(.+?)\s*$/.exec(line);
    if (m) names.add(m[1]);
  }
  return names;
}

/**
 * 回装。artifactFile 是产物路径；seam 来自 seam.mjs 的候选。
 * 返回 {ok, rolledBack, unitTest, full, note} —— ok 为真才叫合并。
 */
export function smelt(repo, seam, artifactFile, { full = true, timeoutMs = 300000, runs = 10 } = {}) {
  const target = path.join(repo, seam.unit);
  const artifact = readIf(artifactFile);
  if (artifact == null) return { ok: false, rolledBack: false, note: '产物读不到：' + artifactFile };
  const original = readIf(target) ?? '';
  const backup = target + '.quarry-bak';

  try {
    fs.writeFileSync(backup, original, 'utf8');
    atomicWrite(target, artifact);
  } catch (e) {
    return { ok: false, rolledBack: false, note: '写不进去（可写权限？）：' + String(e.message).slice(0, 160) };
  }

  const rollback = () => {
    try {
      atomicWrite(target, original);
      fs.rmSync(backup, { force: true });
      return true;
    } catch {
      return false;
    }
  };

  // 基线红名单：换文件之前先跑一遍全量，把「本来就在红」的断言记下来。
  // 这一次跑不是浪费 —— 没有它，任何人的活都会被别人的红挡死（2026-11-20 实测）。
  let baselineRed = new Set();
  if (full) {
    const b = runNode([path.join(repo, 'test', 'all.mjs'), '--quiet'], repo, Math.max(timeoutMs, 600000));
    baselineRed = parseFailNames(b.out + b.err);
  }
  const unitFiles = unitTestsFor(repo, seam);
  const unitRuns = [];
  const repeat = Math.max(1, Number(runs) || 1);
  for (const relTest of unitFiles) {
    const tails = [];
    let bad = 0;
    let firstBadTail = '';
    // 连跑：一次绿只说明「这次没撞上」，概率缺陷要多次才现形（2026-11-22 → outcome 的 2000ms floor）
    for (let i = 0; i < repeat; i++) {
      const r = runNode([path.join(repo, relTest)], repo, timeoutMs);
      const tail = (r.out + r.err).trim().split(/\r?\n/).slice(-4).join(' | ');
      if (r.status !== 0) {
        bad++;
        if (!firstBadTail) firstBadTail = tail;
        tails.push('run#' + (i + 1) + ' 红');
        break; // 已经红了，不用继续烧时间
      }
    }
    unitRuns.push({
      test: relTest,
      ok: bad === 0,
      runs: repeat,
      fails: bad,
      tail: bad ? firstBadTail : '连跑 ' + repeat + ' 次全绿',
    });
    if (bad) break;
  }
  const redOne = unitRuns.find((x) => !x.ok);
  if (redOne) {
    const rolled = rollback();
    return {
      ok: false,
      rolledBack: rolled,
      unitTest: { ok: false, tests: unitRuns, tail: redOne.tail },
      note: '单元测试红了（' + redOne.test + '），已回滚',
    };
  }

  let fullRes = { ok: true, skipped: true };
  if (full) {
    const f = runNode([path.join(repo, 'test', 'all.mjs'), '--quiet'], repo, Math.max(timeoutMs, 600000));
    const tail = (f.out + f.err).trim().split(/\r?\n/).slice(-6).join(' | ');
    const failM = /失败\s*(\d+)/.exec(tail) || /fail\s*[:：]?\s*(\d+)/i.exec(tail);
    const failed = failM ? Number(failM[1]) : f.status === 0 ? 0 : 1;
    const after = parseFailNames(f.out + f.err);
    const newlyRed = [...after].filter((n) => !baselineRed.has(n));
    const fixedSome = [...baselineRed].filter((n) => !after.has(n));
    fullRes = { ok: newlyRed.length === 0 && f.status !== null, tail, failed, baselineRed: baselineRed.size, newlyRed, fixedSome };
    if (newlyRed.length > 0) {
      const rolled = rollback();
      return {
        ok: false,
        rolledBack: rolled,
        unitTest: { ok: true, tests: unitRuns },
        full: fullRes,
        note: '回装引入了 ' + newlyRed.length + ' 条新红，已回滚：' + newlyRed.slice(0, 3).join(' / '),
      };
    }
  }

  fs.rmSync(backup, { force: true });
  return { ok: true, rolledBack: false, unitTest: { ok: true, tests: unitRuns }, full: fullRes, note: fullRes.skipped ? '合并完成（未跑全量）' : '合并完成：没有新增红（基线 ' + fullRes.baselineRed + ' 条红未被扩大）' };
}
