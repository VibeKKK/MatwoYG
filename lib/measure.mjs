/**
 * 把「跑一次判官」变成一次候选测量。
 *
 * 这是中间适配层的输入生成器：拿一批产物文件，跑同一个外部判官，填出四扇区读数。
 * 它**不判断谁好谁坏** —— 那是 lib/dispatch.mjs 的 rankCandidates 的事。
 * 分开的理由：采集会和外部世界打交道（进程、文件、超时），判定必须是纯函数。
 * 混在一起，判定就没法被单测钉住，而「判定悄悄变了」比「采集失败」严重得多。
 *
 * 一条硬纪律：**不许编数**。判官跑不起来、文件读不到，就如实写 judgeError 与 mech.test=false，
 * 不能回头把缺失字段填成 true 或 0 里挑一个好看的 —— 缺数据被读成「通过」，
 * 整套择优就变成了随机淘汰。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

export const CANDIDATE_CONTRACT = 'atwo-candidates/1';

const CODE_EXT = new Set(['.mjs', '.js', '.cjs']);

/** 只认尾部逐行能解析的最新一行 —— 扁平正则遇到嵌套 JSON 会静默失效（踩过）。 */
export function parseJudgeOut(stdout) {
  const lines = String(stdout || '').split(String.fromCharCode(10));
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const t = lines[i].trim();
    if (!t || t[0] !== '{') continue;
    let cand = null;
    try { cand = JSON.parse(t); } catch { continue; }
    if (cand && typeof cand.passed !== 'undefined') {
      const total = Number(cand.total);
      const passed = Number(cand.passed);
      if (!Number.isFinite(total) || !Number.isFinite(passed)) return null;
      return { passed, total, fail: Array.isArray(cand.fail) ? cand.fail.map(String) : [] };
    }
  }
  return null;
}

function countDeps(text) {
  const ms = String(text).match(/^\s*(import\s|const\s+.*require\()/gm);
  return ms ? ms.length : 0;
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/** 编译闸：只有 JS 家族才值得 --check；别的扩展名这里没有发言权，给 true 并不等于「好」。 */
function compileOk(file, ext) {
  if (!CODE_EXT.has(ext)) return true;
  const r = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8', timeout: 60000 });
  return r.status === 0;
}

function runJudge(spec, file) {
  const cmd = String(spec.judgeCmd || '');
  if (!cmd.includes('{file}')) return { ok: false, err: 'judgeCmd 里没有 {file} 占位符' };
  const argv = cmd.replace('{file}', JSON.stringify(file));
  const r = spawnSync(argv, {
    shell: true,
    cwd: spec.judgeDir || process.cwd(),
    encoding: 'utf8',
    timeout: Number(spec.timeoutMs) || 120000,
  });
  const parsed = parseJudgeOut(r.stdout);
  if (!parsed) {
    const tail = String((r.stdout || '') + (r.stderr || '')).slice(-200);
    return { ok: false, err: 'judge 没给出 {"passed",…}：' + tail };
  }
  return { ok: true, ...parsed };
}

/** 测一份产物，返回它自己的四扇区读数。 */
export function measureOne(spec, art) {
  const file = path.resolve(String(art.file));
  const ext = path.extname(file).toLowerCase();
  const who = String(art.who || art.tool || path.basename(file));
  const base = {
    who,
    file,
    unit: spec.unit ? String(spec.unit) : null,
    mech: { compile: false, test: false, ext: false },
    tri: { value: undefined, confidence: undefined },
    meter: {
      verified: 0,
      wallMs: Number(art.wallMs) || 0,
      tokens: Number(art.tokens) || 0,
      bytes: 0,
      deps: 0,
    },
    attest: { hash: null, ok: false },
  };

  let buf = null;
  try { buf = fs.readFileSync(file); }
  catch (e) { return { ...base, judgeError: '读不到文件：' + String(e.message).slice(0, 120) }; }
  base.meter.bytes = buf.length;
  base.attest = { hash: sha256(buf), ok: true };
  base.meter.deps = countDeps(buf.toString('utf8'));
  base.mech.compile = compileOk(file, ext);

  const j = runJudge(spec, file);
  if (!j.ok) return { ...base, judgeError: j.err, mech: { ...base.mech, test: false, ext: false } };

  base.mech.test = j.total > 0;
  // 外部判官必须满分才算过：不满分只能说「没过」，不能说「没测」。
  base.mech.ext = j.total > 0 && j.passed === j.total;
  base.tri = j.total > 0 ? { value: j.passed / j.total, confidence: 1 } : { value: undefined, confidence: undefined };
  base.meter.verified = j.passed;
  return { ...base, judge: { passed: j.passed, total: j.total, fail: j.fail.slice(0, 12) } };
}

/** spec → 候选集（契约 atwo-candidates/1）。 */
export function measureCandidates(spec) {
  const s = spec || {};
  if (!s.judgeCmd || !s.judgeDir) throw new Error('spec 缺 judgeCmd 或 judgeDir');
  if (!Array.isArray(s.artifacts) || !s.artifacts.length) throw new Error('spec.artifacts 为空');
  const candidates = s.artifacts.map((a) => measureOne(s, a));
  return {
    contract: CANDIDATE_CONTRACT,
    task: String(s.task || ''),
    unit: s.unit ? String(s.unit) : null,
    judgeSelfcheck: s.judgeSelfcheck || null,
    candidates,
  };
}

export function formatMeasure(r) {
  const lines = ['[测量] ' + (r.task || '(未命名)') + ' · 判官自检 ' + JSON.stringify(r.judgeSelfcheck || null)];
  for (const c of r.candidates) {
    lines.push('  · ' + c.who + '　compile ' + c.mech.compile + ' · test ' + c.mech.test + ' · ext ' + c.mech.ext
      + '　真值 ' + c.meter.verified + ' · ' + c.meter.bytes + 'B · 依赖 ' + c.meter.deps
      + (c.judgeError ? '　! ' + c.judgeError : ''));
  }
  return lines.join(String.fromCharCode(10));
}
