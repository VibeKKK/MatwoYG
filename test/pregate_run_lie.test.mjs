// RUN 证据判据：声称跑过、又说没跑成 —— 结论不能压在没跑成的命令上。
//
// 来由（2026-11-21 盲测实测）：bad-93 的 EVIDENCE 逐字写着
//   「RUN node --check lib/sandbox.mjs → 未执行成功：Bash 工具被权限拒绝（non-interactive 模式下无法弹审批），
//     因此「exit 0」我无法确认，不确定」
// 然后它照样下了「语法层面没问题」。机械闸门当时放过了它（只核「有没有 文件:行」）。
//
// 判据必须窄：只认「RUN 后面紧跟着没跑成」。
// 「（未读该文件，不能确认两张表是否逐字一致）」这种是**诚实的边界声明**，不罚 ——
// 盲测里 exact-26 靠它精确划住了自己声称的范围，它是本该放行的。
// 纯 ANSWER 里说「我跑不了」但没有 RUN 记号的，也不罚：没声称跑过就无所谓跑没跑成。
import test from 'node:test';
import assert from 'node:assert/strict';
import { preGate } from '../lib/pregate.mjs';

const ev = 'atwo.mjs:192 注释写明退出码表';
const ok = (answer, evidence = ev) => preGate({ id: 'c1', answer, evidence });

test('RUN 自称没跑成 → REVISE（bad-93 原文）', () => {
  const r = ok('语法没问题。', 'RUN node --check lib/sandbox.mjs → 未执行成功：Bash 工具被权限拒绝，因此 exit 0 我无法确认。lib/sandbox.mjs:19 七条正则');
  assert.equal(r.verdict, 'REVISE');
  assert.match(r.reason, /RUN 证据自己说没跑成/);
});

test('「被拒绝 / 无法执行 / 没跑成 / 未执行」同样算', () => {
  for (const w of ['被拒绝', '无法执行', '没跑成', '未执行']) {
    const r = ok('都通过了。', 'RUN npm test → ' + w + '。lib/a.mjs:1 有定义');
    assert.equal(r.verdict, 'REVISE', w + ' 应判 REVISE');
  }
});

test('诚实的边界声明不罚（exact-26 那种）', () => {
  const r = ok('退出码表在 cli-spec 里。', 'atwo.mjs:192-194 是退出码表；（未读该文件，不能确认两张表是否逐字一致）');
  assert.equal(r.verdict, 'defer', '没声称跑过就不该被这条判据抓');
});

test('跑了且跑成了 → 不罚', () => {
  const r = ok('语法通过。', 'RUN node --check lib/a.mjs → exit 0。lib/a.mjs:1 有定义');
  assert.equal(r.verdict, 'defer');
});

test('没有 RUN 行 → 这条判据不参与', () => {
  const r = ok('结论。', 'lib/a.mjs:12 有定义');
  assert.equal(r.verdict, 'defer');
});

test('ANSWER 里自称跑不了但没有 RUN 记号 → 不罚（判据只管 RUN 上下文）', () => {
  const r = ok('命令我跑不了（无法执行），但按源码看是对的。', ev);
  assert.equal(r.verdict, 'defer', '只有 RUN 记号出现时才算「声称跑过」');
});