// 弹药分类学（garak 式的 probe/detector 分离，本地化的那一半）。
//
// garak 值得抄的不是它的模型列表，是它把「打什么」和「怎么算打中」分成两张表。
// 这里已经是分开的：判据写在弹药自己吐的最后一行（REBELLION-REPRODUCED / -NOT-REPRODUCED），
// 所以这里只补它缺的那一半 ——**攻击面分类**，以及由分类自动得出的那个问题：
//
//   四类攻击面里，哪一类我从来没打过、或者打了全是「顶住了」？
//
// 一个没被打过的攻击面，和「顶住了」是两件事，而且前者更坏：
// 顶住了至少说明有人试过，没打过说明这个承诺至今没有任何证据，
// 但它在文档里和「顶住了」长得一模一样（都看不到红）。
import fs from 'node:fs';
import path from 'node:path';

export const TAXONOMY_CONTRACT = 'rebellion-taxonomy/1';

// 四类按「被打破的是什么承诺」分，不按技术手法分。
// 技术手法会随时间变（换语言、换框架就不适用），承诺不会。
export const CATEGORIES = {
  integrity: {
    label: '数据完整性',
    promise: '账本记的是真实发生过的事',
    hurt: '账本开始骗人之后，所有「可复算」都失去意义 —— 它复算的是一个假世界',
  },
  billing: {
    label: '计费与配额',
    promise: '花的钱、占的额度，与账上一致',
    hurt: '账做得漂亮但钱不对，等于把「可审计」换成了「看起来可审计」',
  },
  identity: {
    label: '身份与署名',
    promise: '谁做的就记成谁，别人冒不了',
    hurt: '署名可伪造时，信誉、凭证、追责全部失效 —— 这一层塌了上面全塌',
  },
  blindspot: {
    label: '闸门盲区',
    promise: '说绿的时候真的绿了',
    hurt: '闸门漏一次，之后每一次「全绿」都要打折，包括这次',
  },
};

// 显式映射，不给猜。
// 新弹药没登记就是 unclassified —— 默认归到「最近的一类」等于把
// 「我没想过它打的是什么」写成「它属于那一类」，那种账比没有还坏。
export const AMMO_CATEGORY = {
  'atwo/attest-all-failed-but-green': 'blindspot',
  'atwo/gate-blind-to-vm-agents': 'blindspot',
  // 适配层第一次被从外面打：它转述引擎结论时，把「别人的自述」当成了「磁盘上的事实」。
  // 归 blindspot 而不是 integrity：坏的不是账本，是「上游以为已经验过了」这件事。
  'dispatch/adapter-trusts-fake-verdict': 'blindspot',
  'owta/append-bypasses-land': 'integrity',
  'owta/read-internal-free': 'billing',
  'owta/read-dedupe-by-path': 'billing',
  'owta/lock-immortal-and-forgeable': 'identity',
  'owta/ground-cannot-attest-identity': 'identity',
};

// 弹药 id 有两个来源，格式不一样：
//   磁盘扫描出来的  attacks/owta/read-internal-free.mjs → 'owta/read-internal-free'
//   账本里记的      append(...) 用的是 mod.id            → 'owta-read-internal-free'
// 不归一的话，覆盖表会把「打过 5 次」显示成「没跑过」—— 一种看起来很干净的假绿。
// （这条是 2026-11-25 真跑时才发现的：39 条账本记录一条也没对上。）
export function normalizeAmmoId(id) {
  const raw = String(id || '').trim();
  if (!raw) return '';
  const slash = raw.indexOf('/');
  const dash = raw.indexOf('-');
  const cut = slash >= 0 ? Math.min(slash, dash >= 0 ? dash : slash) : dash;
  if (cut <= 0) return raw;
  return raw.slice(0, cut) + '/' + raw.slice(cut + 1);
}

export function categoryOf(id) {
  const c = AMMO_CATEGORY[normalizeAmmoId(id)];
  return c && CATEGORIES[c] ? c : 'unclassified';
}

// 弹药清单可以从磁盘扫（attacks/<target>/*.mjs），也可以外部给。
// 扫盘的意义：新加一条弹药会自动出现在覆盖表里，不需要有人记得登记覆盖表
// （但它的 category 仍然需要登记，否则会以 unclassified 出现）。
export function scanAmmo(root) {
  const dir = path.join(root, 'attacks');
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const target of fs.readdirSync(dir)) {
    const tdir = path.join(dir, target);
    if (!fs.statSync(tdir).isDirectory()) continue;
    for (const f of fs.readdirSync(tdir)) {
      if (f.endsWith('.mjs')) out.push(target + '/' + f.replace(/\.mjs$/, ''));
    }
  }
  return out.sort();
}

// rows：账本 rollup 的行（含 id / verdict 计数）。没有账本时传空。
export function coverage(ammoIds, rows) {
  const byCat = {};
  for (const k of Object.keys(CATEGORIES)) byCat[k] = { cat: k, ammo: 0, hole: 0, held: 0, untested: 0 };
  byCat.unclassified = { cat: 'unclassified', ammo: 0, hole: 0, held: 0, untested: 0 };
  const seen = new Map();
  for (const r of (rows || [])) {
    if (!r || !r.id) continue;
    const v = r.verdict || (r.last && r.last.verdict) || null;
    const prev = seen.get(r.id) || { hole: 0, held: 0 };
    if (v === 'hole') prev.hole += 1;
    else if (v === 'held') prev.held += 1;
    seen.set(normalizeAmmoId(r.id), prev);
  }
  for (const id of (ammoIds || [])) {
    const cell = byCat[categoryOf(id)];
    cell.ammo += 1;
    const s = seen.get(id);
    if (!s) { cell.untested += 1; continue; }
    cell.hole += s.hole;
    cell.held += s.held;
  }
  // 只有四类里的空档才算「从没打过」：unclassified 是「不知道它打什么」，
  // 两件事分开报（后者由 unclassified 字段单独说），否则「没登记分类」会被误读成「缺一类攻击」。
  const gaps = Object.keys(CATEGORIES).filter((k) => byCat[k].ammo === 0);
  return { contract: TAXONOMY_CONTRACT, cells: sortedCats(byCat), gaps, unclassified: byCat.unclassified.ammo };
}

function sortedCats(byCat) {
  const order = Object.keys(CATEGORIES).concat(['unclassified']);
  return order.map((k) => byCat[k]);
}

export function formatCoverage(cov) {
  const L = [];
  L.push('攻击面覆盖（四类按「被打破的是什么承诺」分）');
  for (const c of cov.cells) {
    const meta = CATEGORIES[c.cat];
    const label = meta ? meta.label : '未分类（新弹药没登记打的是什么）';
    const bits = [];
    if (c.hole) bits.push('打穿 ' + c.hole);
    if (c.held) bits.push('顶住 ' + c.held);
    if (c.untested) bits.push('没跑过 ' + c.untested);
    L.push('  ' + label.padEnd(22, ' ') + String(c.ammo).padStart(2, ' ') + ' 发  ' + (bits.join(' · ') || '—'));
  }
  if (cov.gaps.length) {
    L.push('');
    L.push('空着的攻击面：' + cov.gaps.map((k) => (CATEGORIES[k] ? CATEGORIES[k].label : k)).join('、'));
    for (const k of cov.gaps) {
      if (!CATEGORIES[k]) continue;
      L.push('  「' + CATEGORIES[k].promise + '」这一条承诺，现在一条证据都没有。');
      L.push('  真被打破时：' + CATEGORIES[k].hurt);
    }
  }
  if (cov.unclassified) L.push('', '有 ' + cov.unclassified + ' 发弹药没登记分类 —— 它们打什么承诺，我不知道。');
  return L.join(String.fromCharCode(10));
}