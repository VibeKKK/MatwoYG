// matwoyg/lib/adapter.mjs —— 中间适配层：把两个形状迥异的引擎接到同一个插座上。
//
// 定位（两次纠正后定下的）：
//   1. atwo 和 owta 都不收。它们各自产出各自的东西，谁也不比谁高一级。
//   2. 适配层存在的理由是「适配」，不是裁决 —— 它把两个不同的东西接到同一个插座，
//      让上层用同一套代码消费，但它不替任何一个下结论。
//
// 所以这里只有四个动词，全是「接」不是「判」：
//   describe()   它擅长什么、花什么货币
//   ingest()     把一份已有产物收成统一形状
//   reproduce()  这份产物能不能重算出同样的东西
//   gaps         适配过程中发现它缺什么（最诚实的字段，往往比产物本身有用）
//
// 一个真实例子说明为什么需要 gaps：atwo fanout 的批次目录里只有 MERGED.md（散文），
// 机读结论只在 atwo fanout --json 的 stdout 里，没落盘。适配层一读就暴露这件事 ——
// 但适配层不替它补，只如实报 gap。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const ENGINE_CONTRACT = 'matwoyg-engine/1';
export const VIEW_CONTRACT = 'matwoyg-view/1';

const exists = (p) => { try { fs.accessSync(p); return true; } catch { return false; } };
const readIf = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
const listDir = (p) => { try { return fs.readdirSync(p); } catch { return []; } };

/** 读一个世界的 seed：优先结构化 seed.json，其次纯数字 seed 文本。都没有 = null（诚实）。 */
function readSeed(base) {
  const j = readIf(path.join(base, '.swarm', 'seed.json'));
  if (j) { try { const o = JSON.parse(j); if (o && o.seed != null) return String(o.seed); } catch { /* 坏 json 落到下面 */ } }
  const t = readIf(path.join(base, '.swarm', 'seed'));
  if (!t) return null;
  const s = String(t).trim();
  if (!s) return null;
  if (s.startsWith('{')) { try { const o = JSON.parse(s); if (o && o.seed != null) return String(o.seed); } catch { return null; } }
  return s;
}

/** ndjson：一行一个 JSON。坏行跳过并记数，不假装全读到了。 */
function parseNdjson(text) {
  const rows = [];
  let bad = 0;
  for (const line of String(text || '').split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    try { rows.push(JSON.parse(t)); } catch { bad += 1; }
  }
  return { rows, bad };
}

// ── atwo ──────────────────────────────────────────────────────────────────────
// 产物形状（实测 2026-11-24）：
//   .atw/fanout/<ts>/  FANOUT.md HANDOFF.md MERGED.md REVIEW-RAW.md SNAPSHOT.json child-N.md snap/
// 机读结论：不在批次目录里，只在 atwo fanout --json 的 stdout。
export function atwoAdapter() {
  const self = {
    name: 'atwo',
    describe: () => ({
      engine: 'atwo',
      parallelizes: 'unit',
      good: '产物要交给别人核；有明确验收标准；需要一份站得住的结论',
      currency: 'usd',
      unit: '一份子产物（child）',
    }),

    ingest(where) {
      const dir = path.resolve(where);
      const gaps = [];
      if (!exists(dir)) return { contract: ENGINE_CONTRACT, engine: 'atwo', where: dir, ok: false, units: [], gaps: ['目录不存在'] };

      // fanout 叫 child-N.md，army 叫 unit-N.md —— 两种都是「一路子产物」，不该因为命名不同
      // 就让 army 批次读进来是「单元 0」。排序按数字而不是字典序（child-10 得排在 child-9 后面）。
      const unitRe = /^(?:child|unit)-(\d+)\.md$/;
      const children = listDir(dir)
        .filter((f) => unitRe.test(f))
        .sort((a, b) => Number(a.match(unitRe)[1]) - Number(b.match(unitRe)[1]));
      const merged = readIf(path.join(dir, 'MERGED.md'));
      const snap = readIf(path.join(dir, 'SNAPSHOT.json'));

      // 机读裁定：2026-11-25 起 fanout 会落 VERDICT.json。没有它就还是 unknown ——
      // 「没写过」和「写了但我不认」必须分得开，否则 unknown 会变成一块可以钻的遮羞布。
      let verdict = null;
      const verdictRaw = readIf(path.join(dir, 'VERDICT.json'));
      if (verdictRaw) {
        try {
          const v = JSON.parse(verdictRaw);
          if (v && v.contract === 'atwo-verdict/1') verdict = v;
          else gaps.push('VERDICT.json 的契约不是 atwo-verdict/1（可能是别的东西冒充的）');
        } catch { gaps.push('VERDICT.json 解析失败（不假装读到了裁定）'); }
      }
      const verdictOf = (id) => {
        if (!verdict) return null;
        const u = (verdict.units || []).find((x) => x.id === id || x.id === id + '.md');
        return u ? String(u.verdict || '').toUpperCase() : null;
      };
      const units = children.map((f) => ({
        id: f.replace(/\.md$/, ''),
        outcome: verdictOf(f.replace(/\.md$/, '')) || 'unknown',   // 没有机读裁定就不猜
        bytes: (readIf(path.join(dir, f)) || '').length,
        evidence: path.join(dir, f),
      }));

      // 裁定自述与磁盘现状对不上 = 转述失真。适配层不判断可以，但不能把别人的自述当事实转述 ——
      // 上游只读回执（judged + counts），它会以为那 N 份通过真的存在。
      // 2026-11-25 Rebellion 打穿的就是这条：一份把 pass 写成 2、实际只有 1 份空壳的 VERDICT.json，
      // 这里原本会回 judged=true + pass=2 而不提矛盾。
      if (verdict) {
        const c = verdict.counts || {};
        // counts 的键名大小写不固定：VERDICT.json 写 PASS / REVISE / unreviewed，
        // 直接按小写取会全部落空算成 0。2026-11-25 真实撞上：一份 counts={PASS:0,REVISE:1,unreviewed:1}
        // 的裁定被读成「自述 1 份」，于是对 2 份产物报出一条假矛盾。
        // 静默 fallback 到 0 是这类检查最常见的假红来源 —— 所以键名认不出时也要出声。
        const KEYS = ['pass', 'revise', 'unreviewed', 'none'];
        const hit = {};
        for (const raw of Object.keys(c)) {
          const low = String(raw).toLowerCase();
          if (KEYS.includes(low)) hit[low] = (hit[low] || 0) + (Number(c[raw]) || 0);
        }
        const claimed = KEYS.reduce((n, k) => n + (hit[k] || 0), 0);
        if (Object.keys(c).length && !Object.keys(hit).length) {
          gaps.push('裁定的 counts 用了认不出的键名（' + Object.keys(c).slice(0, 4).join('/') + '）—— 这份自述读不了，不能当事实转述');
        }
        const declared = (verdict.units || []).length;
        const onDisk = units.length;
        if (claimed && claimed !== onDisk) {
          gaps.push('裁定自述 ' + claimed + ' 份（units 里 ' + declared + ' 条），磁盘上只有 ' + onDisk + ' 份 —— 对不上 —— 这份裁定没描述这个目录的现状，它的通过数不能当事实转述');
        } else if (!claimed && declared && declared !== onDisk) {
          gaps.push('裁定 units 列了 ' + declared + ' 条，磁盘上只有 ' + onDisk + ' 份 —— 对不上');
        }
      }
      if (!children.length) gaps.push('没有 child-N.md / unit-N.md —— 这批没有可数的子产物');
      if (!merged) gaps.push('没有 MERGED.md —— 这批没有父审结论');
      else if (!verdict) gaps.push('MERGED.md 是散文，机读裁定只在 atwo fanout --json 的 stdout，没落盘 —— 所以 units[].outcome 只能是 unknown');

      let repo = null;
      if (snap) {
        try {
          const j = JSON.parse(snap);
          repo = { head: j.repo && j.repo.head, dirty: j.repo && j.repo.dirty, files: Array.isArray(j.files) ? j.files.length : 0 };
        } catch { gaps.push('SNAPSHOT.json 解析失败'); }
      } else gaps.push('没有 SNAPSHOT.json —— 产物引用的文件没被钉住，行号会随仓库漂移');

      return {
        contract: ENGINE_CONTRACT,
        engine: 'atwo',
        where: dir,
        ok: units.length > 0 && !!merged,
        units,
        n: units.length,
        // 有 VERDICT.json 才叫「有可机读裁定」。它可能说 REVISE 或 unreviewed ——
        // 有裁定不等于通过：judged 回答的是「有没有人能拿这份东西去申诉」，不是「好不好」。
        judged: !!verdict,
        verdictState: verdict ? verdict.state : null,
        verdictCounts: verdict ? verdict.counts : null,
        reproducible: repo ? { ok: !!repo.head, how: 'head ' + String(repo.head).slice(0, 8) + (repo.dirty ? ' (脏 ' + repo.dirty + ')' : '') } : { ok: false, how: '没有快照，无法重算' },
        cost: { currency: 'usd', amount: null, note: '看 memory/cost.jsonl 的 fanout-* 行' },
        gaps,
      };
    },

    reproduce(where) {
      const r = self.ingest(where);
      return { ok: r.reproducible.ok, how: r.reproducible.how, gaps: r.gaps };
    },
  };
  return self;
}

// ── owta ──────────────────────────────────────────────────────────────────────
// 产物形状（实测）：<world>/o/{agents,board,land,ledger,world}
//   ledger/history.log 是 ndjson，一行一个动作（ts/round/by/action/path/...）
export function owtaAdapter() {
  const self = {
    name: 'owta',
    describe: () => ({
      engine: 'owta',
      parallelizes: 'attempt',
      good: '解空间探索；要分布不要单点；单次成本必须极低',
      currency: 'wallclock',
      unit: '一次动作（action）',
    }),

    ingest(where) {
      const root = path.resolve(where);
      const o = path.join(root, 'o');
      const base = exists(o) ? o : root;      // 允许直接给 o/ 或世界根
      const gaps = [];
      if (!exists(base)) return { contract: ENGINE_CONTRACT, engine: 'owta', where: root, ok: false, units: [], gaps: ['世界目录不存在'] };

      const logPath = path.join(base, 'ledger', 'history.log');
      const raw = readIf(logPath);
      if (!raw) return { contract: ENGINE_CONTRACT, engine: 'owta', where: base, ok: false, units: [], gaps: ['没有 ledger/history.log —— 世界没跑过或被清空'] };

      const { rows, bad } = parseNdjson(raw);
      if (bad) gaps.push(bad + ' 行动作记录解析失败（不假装读全了）');

      const byAction = {};
      const byAgent = {};
      const byRound = {};
      for (const r of rows) {
        const a = r.action || '?';
        byAction[a] = (byAction[a] || 0) + 1;
        const who = r.by || '?';
        byAgent[who] = (byAgent[who] || 0) + 1;
        const rd = r.round == null ? '?' : String(r.round);
        byRound[rd] = (byRound[rd] || 0) + 1;
      }

      // 可复现：世界只有记下 seed 才谈得上重算。两处落点都要看 ——
      // owta 把多数 .swarm 状态放在 root 级（debt / harvest / slots），但 judge-paid 放在 worldRoot 级，历史遗留不一致。
      const seed = readSeed(base) || readSeed(root);
      if (!seed) gaps.push('没有记录 seed —— 这个世界的分布不可重算（owta 支持 --seed，但没落盘）');

      const board = listDir(path.join(base, 'board'));
      const agents = listDir(path.join(base, 'agents'));

      // 产物清单：owta 的出货口是 `owta harvest`，它把清单写到 <root>/out/MANIFEST.json。
      // 2026-11-25 之前这里只读账本，于是适配层看得见「做了 996 次动作」却看不见
      // 「这 996 次里写出了 70 份文件」—— 它把行为当成了产物。两个数字是两件事：
      // products = 写下来了；useful = 引用核得过且被别人读过。
      const manifestPath = path.join(root, 'out', 'MANIFEST.json');
      const manifestRaw = readIf(manifestPath);
      let manifest = null;
      if (!manifestRaw) {
        gaps.push('没有 out/MANIFEST.json —— 这个世界的出货口没走过（owta harvest），产物清单不存在');
      } else {
        try { manifest = JSON.parse(manifestRaw); }
        catch { gaps.push('out/MANIFEST.json 解析失败（不假装读到清单了）'); }
      }
      const prods = (manifest && Array.isArray(manifest.entries)) ? manifest.entries : [];
      if (manifest && prods.length === 0) gaps.push('产物清单是空的 —— 这个世界写了字，但没有一份被认成产物');
      if (prods.length > 0 && prods.every((e) => !e.useful)) {
        gaps.push(prods.length + ' 份产物，没有一份『有用』（引用核得过且被别人读过）—— 世界在写，没人读');
      }

      return {
        contract: ENGINE_CONTRACT,
        engine: 'owta',
        where: base,
        ok: rows.length > 0,
        // units 分两段：产物在前（那是能拿去验收的东西），行为在后（那是分布）。
        // 产物条目带 path，验收方才能按文件去查；行为条目只有回合号，它本来就没法验收。
        units: [
          ...prods.map((e) => ({
            id: 'product:' + e.path,
            kind: 'product',
            outcome: e.useful ? 'useful' : 'unread',
            why: null,
            path: e.path,
            bytes: e.bytes || null,
            refs: e.refs == null ? null : e.refs,
            refsBad: e.refsBad || [],
            reusedBy: e.reusedBy || [],
            evidence: manifestPath,
          })),
          ...rows.slice(-12).map((r) => ({
            id: (r.round == null ? '?' : r.round) + '#' + (r.by || '?') + ':' + (r.action || '?'),
            kind: 'action',
            outcome: 'observed',      // 行为账本记的是「做了什么」，不是「对不对」
            why: r.why || null,
            evidence: logPath,
          })),
        ],
        n: rows.length,
        products: prods.length,
        useful: prods.filter((e) => e.useful).length,
        distribution: { byAction, byAgent, rounds: Object.keys(byRound).length },
        judged: false,              // 行为没有对错，只有分布
        reproducible: seed ? { ok: true, how: 'seed ' + seed } : { ok: false, how: '没记 seed' },
        cost: {
          currency: 'wallclock', amount: null,
          note: rows.length + ' 次动作 / ' + agents.length + ' 个体 / ' + prods.length + ' 份产物（有用 ' + prods.filter((e) => e.useful).length + '）',
        },
        boardFiles: board.length,
        gaps,
      };
    },

    reproduce(where) {
      const r = self.ingest(where);
      return { ok: r.reproducible.ok, how: r.reproducible.how, gaps: r.gaps };
    },
  };
  return self;
}

export function engines() {
  const map = { atwo: atwoAdapter(), owta: owtaAdapter() };
  return { list: () => Object.values(map), get: (n) => map[String(n || '').toLowerCase()] || null, names: () => Object.keys(map) };
}

/** 猜一个目录属于哪个引擎 —— 只看结构，不看名字。 */
export function sniff(where) {
  const dir = path.resolve(where);
  if (exists(path.join(dir, 'ledger', 'history.log'))) return 'owta';
  if (exists(path.join(dir, 'o', 'ledger', 'history.log'))) return 'owta';
  // army 的产物形状是 ARMY.md + unit-N.md（不是 MERGED.md + child-N.md）。
  // 2026-11-26 发现：只认 fanout 的形状，等于把 .atw/army/ 下的批次判成「认不出的目录」。
  if (exists(path.join(dir, 'MERGED.md')) || exists(path.join(dir, 'SNAPSHOT.json'))) return 'atwo';
  if (exists(path.join(dir, 'ARMY.md'))) return 'atwo';
  if (listDir(dir).some((f) => /^child-\d+\.md$/.test(f) || /^unit-\d+\.md$/.test(f))) return 'atwo';
  return null;
}
// ── 归一：把一份或两份 EngineResult 摆成一张并排表 ───────────────────────────
// 与 ingest 同一个文件，因为它俩是同一件事的两端：收进来，摆开。
const fmtCost = (c) => {
  if (!c) return '—';
  if (c.currency === 'usd') return c.amount == null ? ('usd（' + (c.note || '未结算') + '）') : ('$' + c.amount);
  if (c.currency === 'wallclock') return c.amount == null ? ('墙钟（' + (c.note || '未计时') + '）') : (c.amount + 's');
  return c.currency + ' ' + (c.amount == null ? '' : c.amount);
};

/** 一个引擎结果的简报（不丢字段，只压长文本）。 */
function slim(r) {
  return {
    engine: r.engine,
    where: r.where,
    ok: !!r.ok,
    n: r.n == null ? (r.units || []).length : r.n,
    judged: !!r.judged,
    reproducible: r.reproducible || { ok: false, how: '未知' },
    cost: r.cost || null,
    gaps: r.gaps || [],
  };
}

/**
 * 并排归一。1 个或 2 个都接受 —— 只有一个时也照常摊开它的 gaps。
 * 不返回任何「综合结论」。要不要用、用哪个，是调用者的事。
 */
export function unify(results) {
  const list = (results || []).filter(Boolean);
  const by = {};
  for (const r of list) by[r.engine] = slim(r);

  const axes = [
    // 第一条是引擎固有属性（不依赖有没有产物），其余五条是这份产物的读数
    { axis: '并行的是什么', kind: 'engine', atwo: '单元（N 份互不相同的产物）', owta: '尝试（同一问题 N 遍）' },
    { axis: '规模', kind: 'product', atwo: by.atwo ? (by.atwo.n + ' 份子产物') : '—', owta: by.owta ? (by.owta.n + ' 次动作') : '—' },
    { axis: '判没判', kind: 'product', atwo: by.atwo ? (by.atwo.judged ? '有可机读裁定' : '无（裁定只在散文/内存里）') : '—', owta: by.owta ? (by.owta.judged ? '有' : '无（行为只有分布，没有对错）') : '—' },
    { axis: '能不能重算', kind: 'product', atwo: by.atwo ? by.atwo.reproducible.how : '—', owta: by.owta ? by.owta.reproducible.how : '—' },
    { axis: '花什么', kind: 'product', atwo: by.atwo ? fmtCost(by.atwo.cost) : '—', owta: by.owta ? fmtCost(by.owta.cost) : '—' },
    { axis: '能不能用', kind: 'product', atwo: by.atwo ? (by.atwo.ok ? '产物齐' : '产物不齐') : '—', owta: by.owta ? (by.owta.ok ? '账本有记录' : '账本不可用') : '—' },
  ];

  const gaps = [];
  for (const r of list) for (const g of r.gaps || []) gaps.push(r.engine + '：' + g);

  return {
    contract: VIEW_CONTRACT,
    engines: list.map(slim),
    axes,
    gaps,
    note: '这里没有合成结论 —— 两个引擎各自的判断原样转述，要不要用由调用者定',
  };
}

export function formatView(v) {
  const lines = [];
  lines.push('中间适配层 · 并排（不合成结论）');
  if (!v.engines.length) { lines.push('  没有可归一的结果'); return lines.join('\n'); }
  lines.push('  引擎：' + v.engines.map((e) => e.engine + ' @ ' + e.where).join('   |   '));
  lines.push('');
  const w1 = 14, w2 = 34;
  for (const a of v.axes) {
    const A = String(a.atwo == null ? '—' : a.atwo);
    const B = String(a.owta == null ? '—' : a.owta);
    lines.push('  ' + a.axis.padEnd(w1) + 'atwo: ' + A.padEnd(w2) + 'owta: ' + B);
  }
  if (v.gaps.length) {
    lines.push('');
    lines.push('  缺口（适配层看到但不去补的）：');
    for (const g of v.gaps) lines.push('    · ' + g);
  }
  lines.push('');
  lines.push('  ' + v.note);
  return lines.join('\n');
}
// ── 叛逆之剑 ──────────────────────────────────────────────────────────────────
// 默认的适配层只会转述：「它缺什么，我告诉你」。challenge 反过来问：
// 「你凭什么这么说，拿证据来」。没证据就拒 —— 拒比转述诚实。
//
// 为什么需要它：一个永远有输出的系统等于没有判断。会罢工的中间层，才配站在两个引擎中间。
export const CHALLENGE_CONTRACT = 'matwoyg-challenge/1';

export function challenge(result) {
  const r = result || {};
  const o = [];
  const engine = r.engine || '?';

  if (engine === 'atwo') {
    if (!r.judged) o.push({ code: 'no-machine-verdict', ask: '你说这批有父审结论 —— 裁定在哪？磁盘上没有，机读的只在你那次 --json 的 stdout 里飘过。拿不出来，就等于没判。' });
    if (r.reproducible && !r.reproducible.ok) o.push({ code: 'no-snapshot', ask: '你说产物能核 —— 引用的文件没被钉住，行号明天就漂。那你核的是哪一版？' });
    if (r.ok && !r.judged) o.push({ code: 'prose-only', ask: 'MERGED.md 是散文，机器读不了。人读得懂，不等于系统能用。' });
  }

  if (engine === 'owta') {
    if (!r.judged) o.push({ code: 'no-verdict-by-design', ask: '行为账本记的是「做了什么」，不是「对不对」。它能回答分布，不能回答正确 —— 别拿它当结论用。' });
    if (r.reproducible && !r.reproducible.ok) o.push({ code: 'no-seed', ask: '你说可复现 —— seed 呢？没记 seed，同参数跑两次是不是同一个分布，谁都不知道。' });
    const n = r.n || 0;
    if (n > 0 && n < 4) o.push({ code: 'too-few-samples', ask: n + ' 次动作构不成分布。这不是样本少，这是没有样本。' });
  }

  if (!r.ok) o.push({ code: 'product-unusable', ask: '产物本身就不齐 —— 先别谈结论。' });

  return { contract: CHALLENGE_CONTRACT, engine, where: r.where || null, objections: o, refused: o.length > 0 };
}

/** 两方一起质问：都不拿证据，这一层就什么都不转述。 */
export function challengeAll(results) {
  const list = (results || []).filter(Boolean);
  const each = list.map((r) => challenge(r));
  const noneHasVerdict = list.length > 0 && list.every((r) => !r.judged);
  // 只有一份时不能说「两个引擎」—— 措辞要跟证据一样准。
  const reason = !noneHasVerdict ? null : (list.length === 1
    ? '这一份拿不出可机读的裁定 —— 转述它等于替它背书'
    : '两个引擎都拿不出可机读的裁定 —— 这一层今天什么都不转述（转述一句没有证据的话，比沉默更坏）');
  return {
    contract: CHALLENGE_CONTRACT,
    each,
    refused: noneHasVerdict,
    reason,
  };
}

export function formatChallenge(c) {
  const lines = ['中间适配层 · 质问（没证据就拒，拒比转述诚实）'];
  for (const e of c.each || []) {
    lines.push('');
    lines.push('  ' + e.engine + ' @ ' + (e.where || '?') + (e.refused ? '  —— 有 ' + e.objections.length + ' 条要它拿证据' : '  —— 过'));
    for (const ob of e.objections) lines.push('    [' + ob.code + '] ' + ob.ask);
  }
  if (c.refused) { lines.push(''); lines.push('  总判：拒。' + c.reason); }
  return lines.join('\n');
}

// ── 出口 ──────────────────────────────────────────────────────────────────────
// 只读的观察台不是流水线的一环。emit 把「选中哪一份 + 它凭什么 + 还缺什么」写成下游能吃的东西。
// 注意：它不写「该拿它去干什么」—— 那是调用者的事，替人决定下一步等于又当了一次裁判。
export const HANDOFF_CONTRACT = 'matwoyg-handoff/1';

/** 稳定 ID：同一份产物重读两次得到同一个 id，才能被别的产物引用、才能立标。 */
export function stableId(result) {
  const r = result || {};
  const anchor = (r.reproducible && r.reproducible.how) || 'none';
  const raw = [r.engine || '?', r.where || '?', r.n || 0, anchor].join('|');
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 12);
}

export function emit(results) {
  const list = (results || []).filter(Boolean);
  const c = challengeAll(list);
  return {
    contract: HANDOFF_CONTRACT,
    at: new Date().toISOString(),
    from: 'matwoyg-adapter',
    picks: list.map((r) => ({
      engine: r.engine || '?',
      where: r.where || null,
      id: stableId(r),
      ok: !!r.ok,
      judged: !!r.judged,
      reproducible: r.reproducible || null,
      cost: r.cost || null,
      gaps: r.gaps || [],
    })),
    objections: c.each.map((e) => ({ engine: e.engine, codes: e.objections.map((o) => o.code) })),
    refused: c.refused,
    note: '这里没有结论 —— 只有「哪一份、它凭什么、还缺什么」。用它的人自己决定要不要信。',
  };
}

export function formatHandoff(h) {
  const lines = ['中间适配层 · 出口（交给下游的东西）'];
  for (const p of h.picks || []) {
    lines.push('  ' + p.engine + '  ' + p.id + '  ' + (p.ok ? '可用' : '不可用') + (p.judged ? ' · 有裁定' : ' · 无裁定'));
    lines.push('    @ ' + (p.where || '?') + (p.gaps.length ? '  (' + p.gaps.length + ' 条缺口)' : ''));
  }
  if (h.refused) lines.push('  总判：拒 —— ' + '下游不该拿它当结论用');
  lines.push('');
  lines.push('  ' + h.note);
  return lines.join('\n');
}

// ── 提交回执 ──────────────────────────────────────────────────────────────────
// 上游要的不是「我收了」，是「我为什么不收」。只回一个 accepted:false 等于把问题
// 推回给提交的人 —— 所以每一条不收都必须带 code（哪一类）+ ask（要它拿什么来）。
// 这与 challenge 是同一条原则：拒必须指向比它更硬的东西，指不出来就只许说『不知道』。
//
// 它不改世界、不改产物、不重跑 —— 提交是「交付并验收」，不是「执行」。
export const SUBMIT_CONTRACT = 'matwoyg-submit/1';

export function submit(where, opts = {}) {
  const worldRoot = path.resolve(where);
  const eng = sniff(worldRoot);
  const ad = eng === 'owta' ? owtaAdapter() : (eng === 'atwo' ? atwoAdapter() : null);
  const r = ad ? ad.ingest(worldRoot) : { ok: false, engine: '?', where: worldRoot, units: [], n: 0, judged: false, gaps: ['认不出这是谁的产物（结构不像 atwo 批次也不像 owta 世界）'] };
  // 两个引擎的 units 形状不同：owta 分产物段（kind:'product'）与行为段（kind:'action'），
  // 而 atwo 的 units 全是子产物（child-N.md / unit-N.md），字段只有 {id, outcome, bytes, evidence} ——
  // 根本没有 kind。只按 kind 过滤等于把 atwo 的整批判成空。outcome 取值也不同（owta 是
  // useful/unread，atwo 是 VERDICT.json 里的 PASS/REVISE/unreviewed/unknown），所以判据按引擎走。
  const isProd = (u) => (u.kind ? u.kind === 'product' : r.engine === 'atwo');
  const prods = (r.units || []).filter(isProd);
  const usefulFor = (u) => (r.engine === 'atwo'
    ? String(u.outcome || '').toUpperCase() === 'PASS'
    : u.outcome === 'useful');
  const useful = prods.filter(usefulFor);
  const reasons = [];
  if (!r.ok) reasons.push({ code: 'unreadable', ask: '这份产物本身读不进来 —— ' + (r.gaps[0] || '原因不明') });
  if (!prods.length) {
    reasons.push({ code: 'no-products', ask: '有动作但没有任何产物落盘（写了什么？给一条 path）' });
  } else if (!useful.length) {
    reasons.push({ code: 'nobody-used-it', ask: prods.length + ' 份产物没有一份被别人用过（引用核得过 + 有人读过）；没人用的产物不算交付' });
  }
  if (r.reproducible && r.reproducible.ok === false) {
    reasons.push({ code: 'not-reproducible', ask: '没记 seed / 没钉快照 —— 同一份东西第二次做不出来，验收方只能相信这一次' });
  }
  if (r.engine === 'atwo' && !r.judged) {
    reasons.push({ code: 'no-verdict', ask: '父审裁定只在 `atwo fanout --json` 的 stdout 里飘过，磁盘上没有 —— 拿不出来就等于没判' });
  }
  const verdict = !prods.length ? 'rejected' : (useful.length ? 'accepted' : 'partial');
  const receipt = {
    contract: SUBMIT_CONTRACT,
    id: stableId(r),
    at: new Date().toISOString(),
    engine: r.engine || '?',
    where: r.where || worldRoot,
    verdict,
    counted: { products: prods.length, useful: useful.length, actions: r.n || 0 },
    submitted: prods.slice(0, 200).map((u) => ({ path: u.path, bytes: u.bytes, outcome: u.outcome, reusedBy: u.reusedBy || [] })),
    reasons,
    // 下一步只给一条最省力的：多给等于让人自己挑，挑的那一步就又回到人身上。
    next: verdict === 'accepted'
      ? '下一条：把 useful 的那几份写进凭证（atwo attest），让后面的人知道它被核过。'
      : (prods.length ? '下一条：先让一个人读一份产物（' + (prods[0].path || '?') + '）—— 读是这个世界唯一免费的动作。' : '下一条：先让世界写出一份产物（write 一个有内容的文件）。'),
    note: '这是一张回执，不是一张奖状：verdict=partial 的意思是『有货但没人用』，不是『差不多可以了』。',
  };
  const outFile = opts.out || path.join(worldRoot, 'out', 'receipt.json');
  try {
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    const tmp = outFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(receipt, null, 2) + String.fromCharCode(10), 'utf8');
    fs.renameSync(tmp, outFile);
    receipt.written = outFile;
  } catch (e) {
    receipt.written = null;
    receipt.writeError = String(e && e.message || e);
  }
  return receipt;
}

export function formatReceipt(rc) {
  if (!rc) return '没有回执';
  const mark = rc.verdict === 'accepted' ? '收下' : (rc.verdict === 'partial' ? '收下有保留' : '退回');
  const lines = ['提交回执 · ' + mark + ' · ' + rc.engine + ' ' + rc.id];
  lines.push('  计数：产物 ' + rc.counted.products + ' / 有用 ' + rc.counted.useful + ' / 动作 ' + rc.counted.actions);
  if (rc.reasons.length) {
    lines.push('  为什么不收（' + rc.reasons.length + ' 条）：');
    for (const x of rc.reasons) lines.push('    [' + x.code + '] ' + x.ask);
  }
  lines.push('  ' + rc.next);
  lines.push('  写在 ' + (rc.written || '（写盘失败：' + rc.writeError + '）'));
  return lines.join(String.fromCharCode(10));
}
