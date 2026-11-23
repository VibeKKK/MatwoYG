import assert from 'node:assert/strict';

import {
  COUNCIL_CONTRACT, STATE, pairKey, segments, parseClaims, parseAgent,
  anchorOk, auditClaim, refutedBy, consensus, formatCouncil,
} from '../lib/dispatch-council.mjs';

const ctx = {
  exists: (p) => ['lib/queue.mjs', 'lib/supervisor.mjs', '.atw/fanout/20261117-105852/child-1.md'].includes(p),
  lineCount: (p) => (p === 'lib/queue.mjs' ? 120 : 40),
};

// —— 归一化：A|B 与 B|A 是同一对 ——
assert.equal(pairKey('a/b', 'c/d'), pairKey('c/d', 'a/b'), '方向无关');
assert.equal(pairKey('/a/b/', 'c/d'), pairKey('a/b', 'c/d'), '首尾斜杠忽略');
assert.equal(pairKey('a', 'a'), null, '同一端不成对');
assert.equal(pairKey('', 'b'), null, '空端不成对');

// —— 三段切分：标签必须独占行首 ——
const txt = ['PAIRS:', '- left: bat1 | right: bat2 | why: 都在核 queue 并发 | evidence: lib/queue.mjs:41', 'FALSIFY:', 'bat1 那一批其实是内存泄漏', 'WHY:', '读出来的'].join('\n');
const seg = segments(txt);
assert.match(seg.pairs, /bat1/, 'pairs 段含主张');
assert.equal(seg.pairs.includes('FALSIFY'), false, 'pairs 不许吞下 FALSIFY');
assert.match(seg.falsify, /内存泄漏/, 'falsify 段被切出来');
assert.equal(seg.falsify.includes('WHY'), false, 'falsify 不吞 WHY');

// —— 解析主张 ——
const claims = parseClaims(txt);
assert.equal(claims.length, 1, '解析出一条');
assert.equal(claims[0].evidence, 'lib/queue.mjs:41');
assert.ok(claims[0].key.includes('bat1'));
assert.equal(parseClaims('PAIRS:\n（没有）\nFALSIFY:\n').length, 0, '空段零条');

// —— 锚点：能落到盘上才算有证据 ——
assert.equal(anchorOk('lib/queue.mjs:41', ctx).ok, true, '文件在、行号合法');
assert.equal(anchorOk('lib/queue.mjs:999', ctx).ok, false, '行号超出');
assert.equal(anchorOk('lib/nowhere.mjs:3', ctx).ok, false, '文件不在');
assert.equal(anchorOk('', ctx).ok, false, '空证据');
assert.equal(anchorOk('lib/queue.mjs:41', {}).ok, false, '没有文件系统能力时不许假装核过');
assert.equal(anchorOk('https://example.com/x', ctx).ok, true, '外链按通过算');

// —— 一条主张形式上成立要 why + 证据 ——
assert.equal(auditClaim({ why: '都在核 queue 的并发行为', evidence: 'lib/queue.mjs:41' }, ctx).ok, true);
assert.equal(auditClaim({ why: '相关', evidence: 'lib/queue.mjs:41' }, ctx).ok, false, 'why 太短等于没说');
assert.equal(auditClaim({ why: '都在核 queue 的并发行为', evidence: 'lib/fake.mjs:1' }, ctx).ok, false, '证据落不了地');

// —— 反驳：FALSIFY 点名任一端 ——
const other = [{ who: 'b', falsify: 'bat1 那批其实是内存泄漏，别当成并发' }];
assert.deepEqual(refutedBy(pairKey('bat1', 'bat2'), other), ['b']);
assert.deepEqual(refutedBy(pairKey('bat3', 'bat4'), other), [], '没点名就不算反驳');
assert.deepEqual(refutedBy(pairKey('bat1', 'bat2'), [{ who: 'b', falsify: '' }]), [], '空反证不算反驳');

// —— 结算：两个独立 agent 都提出且证据落地才采纳 ——
const good = (who, ev) => parseAgent(['PAIRS:', '- left: bat1 | right: bat2 | why: 都在核 queue 的并发行为 | evidence: ' + ev, 'FALSIFY:', '无'].join('\n'), who);
const r2 = consensus([good('a', 'lib/queue.mjs:41'), good('b', 'lib/queue.mjs:77')], { quorum: 2, ctx });
assert.equal(r2.totals.adopted, 1, '两人独立提出 → 采纳');
assert.equal(r2.rows[0].state, STATE.adopted);
assert.equal(r2.rows[0].goodWhos.length, 2);

const r1 = consensus([good('a', 'lib/queue.mjs:41')], { quorum: 2, ctx });
assert.equal(r1.totals.single, 1, '只有一人 → single，不采纳');
assert.equal(r1.totals.adopted, 0, '人不够不许采纳');

const same = consensus([good('a', 'lib/queue.mjs:41'), good('a', 'lib/queue.mjs:41')], { quorum: 2, ctx });
assert.equal(same.totals.adopted, 0, '同一个 agent 写两遍不算两个人');

const bad = consensus([good('a', 'lib/fake.mjs:1'), good('b', 'lib/fake2.mjs:1')], { quorum: 2, ctx });
assert.equal(bad.totals.unanchored, 1, '证据都落不了地 → unanchored');
assert.equal(bad.totals.adopted, 0, '无锚不进分母');

const contra = consensus([good('a', 'lib/queue.mjs:41'), good('b', 'lib/queue.mjs:77'), { who: 'c', claims: [], falsify: 'bat2 那批根本是别的任务' }], { quorum: 2, ctx });
assert.equal(contra.totals.contested, 1, '有人反驳 → contested，不是 adopted');
assert.equal(contra.totals.adopted, 0);

// —— 同侧配对：提示词说了不算，机械层必须拦 ——
const pairAB = (who, ev) => parseAgent(['PAIRS:', '- left: batchA | right: worldB | why: 都在验同一件事的真伪 | evidence: ' + ev, 'FALSIFY:', '无'].join('\n'), who);
const pairAA = (who, ev) => parseAgent(['PAIRS:', '- left: batchA | right: batchB | why: 两批都在回答同一个问题 | evidence: ' + ev, 'FALSIFY:', '无'].join('\n'), who);
const sideOf = (n) => (n === 'batchA' || n === 'batchB' ? 'A' : (n === 'worldB' ? 'B' : null));
const cross = consensus([pairAB('a', 'lib/queue.mjs:41'), pairAB('b', 'lib/queue.mjs:77')], { quorum: 2, ctx, sideOf });
assert.equal(cross.totals.adopted, 1, '一 A 一 B 才算跨组配对');
const sameTool = consensus([pairAA('a', 'lib/queue.mjs:41'), pairAA('b', 'lib/queue.mjs:77')], { quorum: 2, ctx, sideOf });
assert.equal(sameTool.totals.adopted, 0, '两端同侧不许采纳');
assert.equal(sameTool.totals.wrongSide, 1, '同侧要单独计数，不能混进 single');
assert.match(formatCouncil(sameTool), /同侧 1/, '人读要报出同侧');
const noside = consensus([pairAA('a', 'lib/queue.mjs:41'), pairAA('b', 'lib/queue.mjs:77')], { quorum: 2, ctx });
assert.equal(noside.totals.adopted, 1, '不提供 sideOf 时保持原行为（向后兼容）');// —— 人读：空手而归也要说出来 ——
assert.match(formatCouncil(r1), /一对都没采纳/, '没采纳必须写在第一行');
assert.match(formatCouncil(r2), /采纳 1 对/);
assert.match(formatCouncil(r2), /不改配比/, '必须声明它不动权重');
assert.equal(formatCouncil(null), '（无议事结果）');

// —— 契约与纯函数守卫 ——
assert.equal(COUNCIL_CONTRACT, 'atwo-council/1');
const src = (await import('node:fs')).readFileSync(new URL('../lib/dispatch-council.mjs', import.meta.url), 'utf8');
const body = src.replace(/^\s*\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
assert.equal(/\brequire\(|\bimport\s/.test(body), false, '不许有 IO 依赖');
assert.equal(/\bfs\.|readFileSync|writeFileSync/.test(body), false, '不许直接读盘');
assert.equal(/\bDate\b|Date\.now/.test(body), false, '不许读时间');
assert.equal(/Math\.random/.test(body), false, '不许随机');

console.log('dispatch_council: 全部通过');
