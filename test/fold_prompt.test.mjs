// 折叠表模式下的父审提示词：表里 ✓ 的行已经是本地程序核过的结论，
// 不能再让父审拿「没人替我读过原文」当理由把正确引文判死。
// 起因（2026-12-07 实测）：树形态跑 lib/bench 三个文件，deepseek 父审把 3 条正确引文
// 判成「没有任何引文被内联，无法核对」，三个子会话全 REVISE —— 提示词里那段过期的
// 盲审措辞在替它写理由。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildReviewPrompt } from '../lib/fanout.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const kids = [{ id: 'leaf-1', lane: 'deepseek', answer: '结论: lib/a.mjs:3 —— 有问题', evidence: '' }];

let pass = 0;
let fail = 0;
const t = (name, fn) => { try { fn(); pass += 1; console.log('  ✓ ' + name); } catch (e) { fail += 1; console.log('  ✗ ' + name + ' —— ' + e.message); } };

t('折叠表模式：说明 ✓ 已经核过，不再叫人别假装核对', () => {
  const s = buildReviewPrompt('任务', kids, '', '', '', { canRead: false, foldTable: true });
  assert.match(s, /本地程序逐字核对过/, '要写明核对是程序做的');
  assert.match(s, /✓ 的行不许以/, '要禁掉「没人替我读过」这个理由');
  assert.equal(/没有任何引文被内联，无法核对/.test(s), false, '折叠表模式不能再出现这句');
  assert.equal(/这一次连原文都没人替你读/.test(s), false);
});

t('没有折叠表且没有内联原文：仍然走原来的盲审措辞（不许把这条路弄丢）', () => {
  const s = buildReviewPrompt('任务', kids, '', '', '', { canRead: false });
  assert.match(s, /这一次连原文都没人替你读/);
  assert.match(s, /没有任何引文被内联，无法核对/);
});

t('有内联原文时不受折叠表开关影响', () => {
  const s = buildReviewPrompt('任务', kids, '', '', '', { canRead: false, files: [{ path: 'lib/a.mjs', text: 'x' }] });
  assert.match(s, /这几个文件是完整内联的/);
  assert.equal(/本地程序逐字核对过/.test(s), false);
});

t('tree-run 与 fanout-run 都真的传了 foldTable', () => {
  const tree = fs.readFileSync(path.join(ROOT, 'lib', 'tree-run.mjs'), 'utf8');
  assert.match(tree, /foldTable: true/, '树形态算完折叠表，父审必须知道表是核过的');
  const fr = fs.readFileSync(path.join(ROOT, 'lib', 'fanout-run.mjs'), 'utf8');
  assert.match(fr, /foldTable: fromFold/, 'fanout 走折叠表时才打开，别把旧路径改了');
});

console.log('');
console.log(pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
