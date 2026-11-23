// owta/lib/objective.mjs —— 把「人的一句要求」编译成世界的结算公式。
//
// 2026-11-20 settle-5 的教训：把要求写成提示词，等于当着个体面出一道题。
// 结果 24 次动作里 11 次全在答题、全对、一次都没打开别人的文件 —— 当场给分的事被抢光，
// 其它全停。我给世界的每一条「要求」，都被它变成了一条「单线条指令」。
//
// 所以要求不该住在提示词里，该住在物理里：个体不知道被要求过，只知道哪条路活得下去。
// 这个文件就是那个编译器的落地形式 —— 一个人写 JSON，世界按它算账。
//
// 四条硬规矩（写在这里是给未来的自己看的，改定律前先过一遍）：
//   ① 定律不能互相抵消。readPays=false 配 authorMustRead=true 等于「谁都不该拿钱」；
//      settle>=rotGrace 等于「还没显影就烂了」。这两条在这里直接抛错，不进世界。
//   ② 结果必须看得见。个体得能从自己账本推出该干嘛（earningsOf 会返回 blocked 原因），
//      否则它只是在随机试错，数据没有解释力。
//   ③ 但别让它白嫖。看得见结果 ≠ 看得见答案（settle-5 的答案印在地力统计上）。
//   ④ 一次只改一条。同时改两条，行为变了也不知道是谁干的。
import fs from 'node:fs';

/** 每个定律：类型、默认值、人话说明。加新定律必须同时改这里 —— 白名单是硬失败，不是静默忽略。 */
export const LAW_SPEC = {
  readPays:        { type: 'bool', def: true,  desc: '被人读就作者进账（false = 这世界不靠读付钱）' },
  authorMustRead:  { type: 'bool', def: false, desc: '作者自己没读过别人的东西之前，他写的字被读也不计价' },
  quota:           { type: 'num',  def: 0,     desc: '每轮只收前 N 个答对的人（0 = 不限）' },
  paybackBlind:    { type: 'num',  def: 2,     desc: '没读过就押注的赔率（2 = 1:1）' },
  paybackInformed: { type: 'num',  def: 4,     desc: '账本里有 read 记录再押的赔率（4 = 1:3）' },
  settle:          { type: 'num',  def: 0,     desc: '别人要过几轮才看得清你写的全文（0 = 立刻可见）' },
  rotGrace:        { type: 'num',  def: 0,     desc: '地力耗尽后宽限几轮才烂（0 = 不烂）' },
};

export const DEFAULT_LAWS = Object.keys(LAW_SPEC).reduce((o, k) => { o[k] = LAW_SPEC[k].def; return o; }, {});

let _active = Object.assign({}, DEFAULT_LAWS);
let _name = '(默认：不开任何定律)';
let _why = '';

export function currentLaws() { return Object.assign({}, _active); }
export function activeName() { return _name; }
export function activeWhy() { return _why; }

function bad(msg) { return new Error('[laws] ' + msg); }

/** 校验一份 laws：未知键直接报错并列白名单（拼错一个定律名就静默生效，是最贵的 bug）。 */
export function validateLaws(raw) {
  if (raw == null) return Object.assign({}, DEFAULT_LAWS);
  if (typeof raw !== 'object' || Array.isArray(raw)) throw bad('laws 必须是对象');
  const out = Object.assign({}, DEFAULT_LAWS);
  for (const k of Object.keys(raw)) {
    const spec = LAW_SPEC[k];
    if (!spec) throw bad('不认识的定律：' + k + '（可用的：' + Object.keys(LAW_SPEC).join(', ') + '）');
    const v = raw[k];
    if (spec.type === 'bool') {
      if (typeof v !== 'boolean') throw bad(k + ' 必须是 true/false');
    } else {
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw bad(k + ' 必须是非负数字');
    }
    out[k] = v;
  }
  // ① 定律之间不能互相抵消 —— 这两对是踩过的坑，直接拦在门口。
  if (out.readPays === false && out.authorMustRead === true) {
    throw bad('readPays=false 配 authorMustRead=true：没有人会因为被读拿钱，还要求先读 —— 两个定律合起来等于「谁都不该拿钱」');
  }
  if (out.settle > 0 && out.rotGrace > 0 && out.settle >= out.rotGrace) {
    throw bad('settle(' + out.settle + ') >= rotGrace(' + out.rotGrace + ')：东西还没显影就已经烂了，个体永远看不到成品');
  }
  if (out.paybackInformed < out.paybackBlind) {
    throw bad('paybackInformed(' + out.paybackInformed + ') < paybackBlind(' + out.paybackBlind + ')：读过反而赔得更少，情报变成负资产');
  }
  return out;
}

/** 读一份定律文件。 */
export function loadObjective(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { throw bad('读不到定律文件：' + file); }
  let j;
  try { j = JSON.parse(text); } catch (e) { throw bad('定律文件不是合法 JSON：' + String((e && e.message) || e)); }
  const laws = validateLaws(j.laws || j);
  return { name: String(j.name || file), why: String(j.why || ''), laws };
}

/** 把一份定律装进当前进程。返回装好之后的生效值。 */
export function applyObjective(o) {
  if (!o) return currentLaws();
  _active = validateLaws(o.laws);
  _name = String(o.name || _active && '(无名定律)');
  _why = String(o.why || '');
  return currentLaws();
}

export function resetLaws() {
  _active = Object.assign({}, DEFAULT_LAWS);
  _name = '(默认：不开任何定律)';
  _why = '';
  return currentLaws();
}

/** 哪些定律跟默认值不同 —— 报告里只列被改过的，不被改的噪声不占行。 */
export function changedLaws(laws) {
  const l = laws || _active;
  const out = [];
  for (const k of Object.keys(LAW_SPEC)) {
    if (l[k] !== LAW_SPEC[k].def) out.push({ key: k, value: l[k], def: LAW_SPEC[k].def, desc: LAW_SPEC[k].desc });
  }
  return out;
}

export function formatLaws(o) {
  const name = o && o.name ? o.name : _name;
  const laws = o && o.laws ? o.laws : _active;
  const rows = changedLaws(laws);
  if (!rows.length) return '  这条世界没有额外的定律（全默认）。';
  const lines = rows.map((r) => '  · ' + r.key + ' = ' + JSON.stringify(r.value) + ' —— ' + r.desc);
  return '  定律「' + name + '」' + String.fromCharCode(10) + lines.join(String.fromCharCode(10));
}