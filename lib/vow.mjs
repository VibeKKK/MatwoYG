// lib/vow.mjs —— 许愿机（VOW）落在 MG 脊柱上的第五个器官（2026-12-01）
//
// 定位：MG 其余四个器官（quarry / owta / graft / caretaker）都在「用已有的尺子」。
// VOW 只干一件事：把一句人话（愿望）锻成「可判的条目」，交给 MG 的判官链。
//
// 融合原则（不是并列两套系统）：
//   1) 复用 lib/regress.mjs 的 gradient 判据（红→绿→变异再红），不另造一套验收
//   2) 复用 lib/witness.mjs 的证词链落账（by:'wisher'），不另开账本
//   3) 复用 memory/cost.jsonl 记账（kind:'vow.forge'），让「每条判官的代价」可算
//   4) 硬禁令：VOW 不给自己的判官打分 —— 判官是否合格只能由 MG 的 assay 用真实代码梯度验
//
// 本文件只做「愿望 → 可判条目」这一层：不生成测试代码、不跑判官（那是 forge/regress 的事）。

export const VOW_CONTRACT = 'atwo-vow/1';

// —— 可判类型：只有这几类的对错能由机器确认，其余必须标 needsJudge ——
const RULES = [
  { id: 'count', kind: 'existence', re: /(不能少|一个不落|全部|都在|数量|几张|多少个)/, hint: '数得出来的存在性：给出来源总数与产物总数，两者必须相等' },
  { id: 'group', kind: 'partition', re: /(按.+(分|归类)|分文件夹|分类|分组)/, hint: '划分：每个对象必须且只能落入一个组；组名集合必须等于来源里出现过的值集合' },
  { id: 'rename', kind: 'mapping', re: /(重命名|改名|统一命名|按.{0,8}(命名|排序))/, hint: '映射：新旧名必须一一对应，转换可逆' },
  { id: 'order', kind: 'ordering', re: /(排序|按时间|先后|顺序|从早到晚)/, hint: '次序：相邻两项必须满足给定比较关系，且无并列歧义' },
  { id: 'filter', kind: 'subset', re: /(挑出|筛出|单独放|只留|剔除|删掉)/, hint: '子集：被挑出的必须满足条件，未被挑出的必须不满足（双向可查）' },
  { id: 'idempotent', kind: 'stability', re: /(再跑一次|重复执行|不会重复|幂等)/, hint: '稳定性：连跑两次结果一致，第二次不产生新产物' },
  { id: 'cite', kind: 'existence', re: /(引用|出处|页码|文献|标注)/, hint: '可核引证：每条引用必须能被打开确认存在，打不开就标「未验证」而不是「通过」' },
  // 2026-12-01 补两类：真实愿望最常出现的两种形状，原来的七类一条都认不出。
  // 证据是那次实跑 —— 「把仓库地图的字符预算从 3000 提到 4000」被判「没有认出任何可数的约束」，
  // 而这句话恰恰是全仓最可数的一句话（一个旧值、一个新值、一个不变量）。
  { id: 'number', kind: 'threshold', re: /(?:从|把|由)\s*\d+|(?:提到|改成|调成|放大到|压缩到|不超过|至少|最多|小于|大于)\s*\d+|\d+\s*(?:个字符|字符|个字|字|token|毫秒|ms|秒|条|次|路)/, hint: '数值门槛：把目标值写成数字，跑一次读回来必须落在它（或区间）里；旧值新值都要写进条目' },
  { id: 'disclose', kind: 'report', re: /(?:写明|说明|报告|提示|告诉|列出|标出|打印)[^，。；]{0,12}(?:还有|剩|几个|多少|未|失败|截断|没进)/, hint: '可数披露：被截断/被跳过时必须写出具体数字（「还有 3 个没进」可以，「还有若干」不行）' },
];

// 只吃这几种句式 —— 写在这里，也印在 help 里：认不出就明说，不许硬编一条像样的条目骗人。
export const VOW_SHAPES = [
  '数量：一个不落 / 全部都在 / 共 N 个',
  '分类：按 X 分组 / 分文件夹',
  '命名：重命名 / 统一命名',
  '次序：排序 / 先后 / 从早到晚',
  '筛选：挑出 / 只留 / 剔除',
  '幂等：再跑一次不变 / 不会重复',
  '引证：引用 / 出处 / 页码',
  '数值：从 3000 提到 4000 / 不超过 200ms',
  '披露：截断时要写明还有几个没进',
];

// 不可判的词：出现时必须如实告诉人「这条我判不了」，而不是假装能判
const UNJUDGEABLE = [
  { re: /(好看|美观|漂亮|专业一点|有质感)/, why: '审美没有判官：只能人看，机器最多给候选' },
  { re: /(合理|恰当|得体|讲得通)/, why: '「合理」没有判官：要么把标准写成可数的条件，要么人来看' },
  { re: /(更好|优化一下|提升质量)/, why: '「更好」没有判官：先给一个可比的基线，否则无法验收' },
];

/** 把一句愿望拆成「可判条目 + 不可判部分」。不猜、不补、不美化。 */
export function parseWish(text, { max = 12 } = {}) {
  const s = String(text || '').trim();
  if (!s) return { ok: false, contract: VOW_CONTRACT, why: '愿望是空的：至少说一句「要什么」' };

  const sentences = s.split(/[。；;\n]+/).map((x) => x.trim()).filter(Boolean);
  const items = [];
  const unjudgeable = [];

  for (const sent of sentences) {
    for (const u of UNJUDGEABLE) {
      if (u.re.test(sent)) unjudgeable.push({ text: sent, why: u.why });
    }
    for (const r of RULES) {
      if (!r.re.test(sent)) continue;
      if (items.some((it) => it.text === sent && it.rule === r.id)) continue;
      items.push({ rule: r.id, kind: r.kind, text: sent, claim: r.hint, judged: false, needsJudge: true });
      if (items.length >= max) break;
    }
  }

  // 一条规则都没命中 → 老实说这条愿望现在判不了，别硬编
  if (items.length === 0 && unjudgeable.length === 0) {
    unjudgeable.push({ text: s, why: '没有认出任何「可数的约束」。只吃这几种句式：' + VOW_SHAPES.join('；') + '。先把要求改写成其中一种，别让我硬编一条像样的条目骗你' });
  }

  return {
    ok: true,
    contract: VOW_CONTRACT,
    wish: s,
    items,
    unjudgeable,
    shapes: VOW_SHAPES,
    // 交接：可判条目交给 MG 现有的判官链，不另造验收
    handoff: {
      judge: "lib/regress.mjs 的 judgeCandidate（红→绿→变异再红）",
      ledger: "lib/witness.mjs 的 append（by:'wisher'）",
      cost: "memory/cost.jsonl（kind:'vow.forge'）",
      forbidden: 'VOW 不许给自己的判官打分：合格与否只能由 MG 的 assay 用真实梯度验',
    },
  };
}

export function formatWish(r) {
  const L = [];
  if (!r || !r.ok) return '✗ ' + ((r && r.why) || '没有结果');
  L.push('愿望：' + r.wish.slice(0, 80));
  L.push('可判条目 ' + r.items.length + ' 条：');
  for (const it of r.items) L.push('  · [' + it.kind + '/' + it.rule + '] ' + it.claim);
  if (r.unjudgeable.length) {
    L.push('判不了的部分 ' + r.unjudgeable.length + ' 处（必须告诉人，不许假装能判）：');
    for (const u of r.unjudgeable) L.push('  ! ' + u.why + '　← ' + u.text.slice(0, 50));
  }
  L.push('交接：判官走 ' + r.handoff.judge.split('（')[0] + '；账走 witness（by:wisher）；代价走 cost.jsonl');
  return L.join('\n');
}
