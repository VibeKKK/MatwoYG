// 真值登记的 IO 层：立标准、真跑、记账。判定逻辑全在 truth.mjs（那边是纯函数、可测）。
//
// 一条纪律写在最前面：跑之前先验链。链断了还往上写，等于给一份已经不可信的历史再加一页。
import { spawnSync } from 'node:child_process';
import * as T from './truth.mjs';
import * as W from './witness.mjs';

export const TRUTH_CONTRACT = T.TRUTH_CONTRACT;
export const validateTruth = T.validateTruth;
export const judgeRun = T.judgeRun;
export const formatTruthList = T.formatTruthList;
export const formatRun = T.formatRun;

export function add(cwd, a) {
  const v = T.validateTruth(a);
  if (!v.ok) return { ok: false, reason: v.reason };
  const ev = W.append(cwd, { by: 'human', t: 'truth', v: v.truth });
  return { ok: true, seq: ev.seq, sig: ev.sig, truth: v.truth };
}

export function truths(cwd) {
  const rows = W.readChain(cwd);
  const seen = new Map();
  const runs = new Map();
  for (const r of rows) {
    if (r.broken || !r.v || !r.v.key) continue;
    if (r.t === 'truth') seen.set(r.v.key, { v: r.v, by: r.by, seq: r.seq, at: r.at });
    if (r.t === 'truth-run') runs.set(r.v.key, { ...r.v, at: r.at });
  }
  return [...seen.values()].map((x) => ({ ...x, last: runs.get(x.v.key) || null }));
}

export function list(cwd) {
  return { ok: true, rows: truths(cwd), chain: W.verify(cwd) };
}

function execOne(cwd, t, timeoutMs) {
  const r = spawnSync(String(t.check), {
    cwd,
    shell: true,
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
  });
  return {
    stdout: r.stdout || '',
    stderr: r.stderr || (r.error ? String(r.error.message) : ''),
    exitCode: r.status == null ? 1 : r.status,
    timedOut: !!(r.error && String(r.error.code) === 'ETIMEDOUT'),
    timeoutMs,
  };
}

// 跑所有已登记的真值（或 --key 指定一条）。结果原样进链，by: 'external' ——
// 这一条是机器跑出来的，不是人写的，也不是 AI 写的。整条链第一次出现这种来源。
export function runAll(cwd, opts = {}) {
  const vf = W.verify(cwd);
  if (!vf.ok) {
    return { ok: false, brokenChain: W.formatVerify(vf), results: [], exit: 4 };
  }
  const all = truths(cwd);
  const only = opts.only ? String(opts.only) : null;
  const picked = only ? all.filter((x) => x.v.key === only) : all;
  if (!picked.length) {
    return { ok: false, reason: only ? '没有这个 key：' + only : '还没有人立过真值', results: [], exit: 2 };
  }
  const results = [];
  for (const x of picked) {
    const raw = execOne(cwd, x.v, opts.timeoutMs || T.RUN_TIMEOUT_MS);
    const j = T.judgeRun(x.v, raw);
    const ev = W.append(cwd, {
      by: 'external',
      t: 'truth-run',
      v: {
        key: x.v.key,
        ok: j.ok,
        why: j.why,
        cmd: String(x.v.check).slice(0, 300),
        exit: raw.exitCode,
        outFirstLine: String(raw.stdout || '').trim().split(String.fromCharCode(10))[0].slice(0, 200),
      },
    });
    results.push({ key: x.v.key, ok: j.ok, why: j.why, seq: ev.seq, sig: ev.sig });
  }
  const pass = results.filter((r) => r.ok).length;
  return { ok: pass === results.length, results, pass, total: results.length, exit: pass === results.length ? 0 : 4, chain: W.verify(cwd) };
}

export function formatChainOf(cwd) {
  return W.formatChain(W.readChain(cwd));
}

export function byWho(cwd) {
  return W.byWho(cwd);
}

export function verifyChain(cwd) {
  return W.verify(cwd);
}
