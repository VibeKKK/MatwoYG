// MG 接线 #1：让 evolve 直接产出 atwo 的候选契约（atwo-candidates/1）。
// 起因：今天做对照实验时，owta 的满分产物是我手工 `cp .arena/best.mjs → dispatch/cand-*.mjs`
// 再手写 spec 喂给 dispatch 的。手工那一步就是「没接线」的证据 —— owta 从来没以候选生产者身份出现过。
//
// 用法：
//   node owta/evolve.mjs --demand <demand.json> --gens 3 --pop 2 --lane deepseek \
//        --candidates-out dispatch/cand-owta-<task>.json [--json]
// 产物可被 `atwo dispatch --candidates <file>` 直接吃。
//
// 只用 evolve 已有的数据（res.bestEver / res.rounds / demand），不新增任何模型调用。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const sha256 = (s) => crypto.createHash('sha256').update(String(s || ''), 'utf8').digest('hex');

/**
 * 把一轮进化的结果翻成候选契约里的一个 candidate。
 * 四扇区按 dispatch 的语义填：mech 有否决权（compile/test/ext 全 true 才可能被采纳）、
 * tri 只定方向（这里用「到没到需求线」当方向）、meter 只排序、attest 是哈希。
 */
export function candidateFromBest({ best, cases, unit, wallMs, tokens }) {
  const score = Number(best && best.score) || 0;
  const text = String((best && best.text) || '');
  const total = Number(cases) > 0 ? Number(cases) : 1;
  const passed = Math.max(0, Math.min(total, Math.round(score * total)));
  const full = score >= 1 - 1e-9;
  return {
    who: 'owta-evolve-g' + (best && best.gen),
    file: '',
    unit: unit || '',
    mech: { compile: text.length > 0, test: true, ext: full },
    tri: { value: passed, confidence: Number(score.toFixed(4)) },
    meter: { verified: passed, wallMs: Number(wallMs) || 0, tokens: Number(tokens) || 0, bytes: Buffer.byteLength(text), deps: 0 },
    attest: { hash: sha256(text), ok: text.length > 0 },
    judge: { passed, total, fail: [] },
  };
}

/** 落盘候选集：契约字段与 measure.mjs 产出的完全一致，dispatch 不需要任何适配。 */
export function writeCandidateSet({ file, task, unit, judgeSelfcheck, candidates }) {
  const doc = {
    contract: 'atwo-candidates/1',
    task: task || '',
    unit: unit || '',
    judgeSelfcheck: judgeSelfcheck || null,
    candidates: candidates || [],
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(doc, null, 2) + '\n', 'utf8');
  return doc;
}
