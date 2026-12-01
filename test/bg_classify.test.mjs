// 只测纯函数，不 spawn 任何东西。
// 分类规则的分支要逐条钉住 —— 否则日志文案一改，所有失败就会悄悄落回「真失败」，
// 而那时候没人会发现，因为屏幕上写着「读完整日志再定」看起来很合理。
import assert from 'node:assert';
import { classifyFailure } from '../lib/bg.mjs';

let n = 0;
let bad = 0;
function ok(name, cond, extra) {
  n += 1;
  if (cond) console.log('  ✓ ' + name);
  else { bad += 1; console.log('  ✗ ' + name + (extra ? ' → ' + extra : '')); }
}

const C = (meta, text) => classifyFailure(meta, text);
const is = (r, kind) => r && r.kind === kind;

// 1 尺子门：改判定器被拒，这是该防的事，不是失败
const r1 = C({ code: 4 }, 'reason: ruler-touched: lib/gate.mjs\n');
ok('尺子门单独成一类', is(r1, 'ruler'), JSON.stringify(r1));
ok('尺子门说实话「需要人来改」', /人来改/.test(r1.advice), r1.advice);

// 2 授权门：等人放话，不是代码问题
ok('超授权单独成一类', is(C({ code: 4 }, '✗ 停下：超出授权，要人放一句'), 'permission'));

// 3 父审给了判断但没给证据：诚实，不是没干活
ok('降级票单独成一类', is(C({ code: 4 }, '降级为没结论（原话：这一行没人替我读过）'), 'novote'));
ok('「没有可核对」也算降级票', is(C({ code: 5 }, '理由里没有可核对的「文件:行」'), 'novote'));

// 4 回合耗尽：任务拆得太大 —— 这是今天反复撞到的
ok('Max turns 单独成一类', is(C({ code: 4 }, 'exception: codebuddy 通道报错：Max turns (24) exceeded'), 'turns'));
ok('回合耗尽建议拆任务', /拆/.test(C({ code: 4 }, 'Max turns (24)').advice));

// 5 通道超时：可重试，跟代码无关
ok('中文硬超时', is(C({ code: 5 }, 'trae 在 300000ms 内没有返回（硬超时）'), 'timeout'));
ok('英文 timeout 也认', is(C({ code: 5 }, 'Error: ETIMEDOUT'), 'timeout'));

// 6 前置闸门
ok('pre-gate 单独成一类', is(C({ code: 4 }, 'reason: pre-gate'), 'pregate'));

// 7 成功
ok('退出码 0 判成功', is(C({ code: 0 }, 'all good'), 'ok'));
ok('成功也提醒「这不是验收」', /验收/.test(C({ code: 0 }, '').advice));

// 8 兜底
ok('认不出的落真失败', is(C({ code: 4 }, 'some unknown boom'), 'failed'));

// 9 鲁棒：空 meta、null、undefined 都不许抛
let threw = null;
try {
  C(null, null);
  C(undefined, undefined);
  C({}, '');
} catch (e) { threw = e; }
ok('空输入不抛', threw === null, threw && threw.message);

// 10 每个分支都带 label 与 advice，不许有空洞
const all = [r1, C({ code: 4 }, '超出授权'), C({ code: 4 }, '降级为没结论'), C({ code: 4 }, 'Max turns'),
  C({ code: 5 }, '硬超时'), C({ code: 4 }, 'pre-gate'), C({ code: 0 }, ''), C({ code: 9 }, 'x')];
ok('每条都有 label', all.every((r) => typeof r.label === 'string' && r.label.length > 0));
ok('每条都有 advice', all.every((r) => typeof r.advice === 'string' && r.advice.length > 0));

console.log('');
console.log((bad === 0 ? '✓ ' : '✗ ') + 'bg_classify: ' + (n - bad) + ' passed, ' + bad + ' failed');
if (bad) process.exit(1);
