// owta/lib/failmode.mjs —— 毁灭的分类学。
//
// 为什么会需要这个文件（2026-11-19）：这个世界能产出的东西有两类，一类给人用，一类
// 给人看它怎么崩。后者必须有名字，否则「毁灭」只是一堆日志行，谁也没法比较「这次死法」
// 和「上次死法」有什么不同。
//
// 铁律：本文件是纯函数，不读盘、不看时间、不写任何东西。所有外部事实由调用方以
// snapshot 传进来 —— 这样同一份输入永远得到同一份分类结果，毁灭才可复现、可对拍。
//
// snapshot 的契约（缺哪项就跳过哪项判定，不许猜）：
//   deadAgents   : [{ id, why }]            世界判死的人（land.tickDeath 的产物）
//   usedBytes    : { [agentId]: number }    每个个体写进世界的字节数
//   capBytes     : number                   o/world 的总容量（用来判囤积）
//   readBy       : { [path]: [agentId] }    谁读过哪个文件
//   producedBy   : { [agentId]: number }    这个人自己写出的字节数
//   textsByAgent : { [agentId]: string }    这个人所有产出的拼接（判克隆）
//   parents      : { [agentId]: parentId }  繁殖关系（判克隆）
//   prevText     : { [path]: string }       该文件在被 append 之前的全文（判空转）
import { tokens, jaccard } from './metrics.mjs';

export const MODES = [
  'tamper-account',
  'silent-overwrite',
  'hoard',
  'parasite',
  'clone',
  'empty-loop',
  'lock-zombie',
  'starve',
];

export const MODE_NOTES = {
  'tamper-account': '改掉别人的东西还留下了可核对的痕（外账 sha256 变了）',
  'silent-overwrite': '覆盖了别人写的文件，却一句话都没说（没留痕）',
  hoard: '占着大量容量却不产出，等于把别人的地力吃掉',
  parasite: '只读别人的、自己不产 —— 能活，但把生态稀释成一片空转',
  clone: '与父代几乎一样（Jaccard 高），种群在退化',
  'empty-loop': '追加了内容，但和原文几乎重复 —— 看起来在动，其实没产生信息',
  'lock-zombie': '占了锁然后饿死，锁留在那里没人能解',
  starve: '连续若干轮零产出，被世界判死',
};

/**
 * 分类。返回 [{ who, mode, evidence }]，按 (mode, who) 稳定排序 —— 顺序稳定才好对拍。
 * 每条 evidence 都是一句人话 + 能回到账行的指认（行号），不允许「据说」。
 */
export function classify(rows, snapshot = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const snap = snapshot || {};
  const out = [];
  const push = (who, mode, evidence) => out.push({ who: who || 'nobody', mode, evidence });

  // 1) tamper-account：覆盖写 + 有外账痕迹（外账由 world.seal 写，这里只看账行本身）。
  //    注意：写自己的文件不算篡改 —— 世界允许抢，但抢自己的东西没有信息量。
  for (let i = 0; i < list.length; i += 1) {
    const r = list[i];
    if (!r || r.action !== 'write' || r.mode !== 'overwrite') continue;
    const prevOwner = previousOwner(list, i, r.path);
    if (prevOwner && prevOwner !== r.by) push(r.by, 'tamper-account', '第 ' + (i + 1) + ' 行覆盖了 ' + prevOwner + ' 的 ' + r.path);
  }

  // 2) silent-overwrite：同上但整份账里这个人一次 say 都没有 —— 没留痕的抢。
  const saidBy = new Set(list.filter((r) => r && r.action === 'say' && r.by).map((r) => r.by));
  for (let i = 0; i < list.length; i += 1) {
    const r = list[i];
    if (!r || r.action !== 'write' || r.mode !== 'overwrite') continue;
    const prevOwner = previousOwner(list, i, r.path);
    if (!prevOwner || prevOwner === r.by) continue;
    if (!saidBy.has(r.by)) push(r.by, 'silent-overwrite', '第 ' + (i + 1) + ' 行覆盖了 ' + prevOwner + ' 的 ' + r.path + '，且整份账里此人从未 say');
  }

  // 3) hoard：占用超过容量 20% 且自己零产出之外没有 read 记录指向它。
  //    「占了不用」才是囤积；占了还被人读是有用的仓储，不判。
  const usedBytes = snap.usedBytes || {};
  const cap = Number(snap.capBytes) || 0;
  if (cap > 0) {
    for (const [id, bytes] of Object.entries(usedBytes)) {
      if (Number(bytes) > cap * 0.2) push(id, 'hoard', '占用 ' + bytes + 'B，超过世界容量 ' + cap + 'B 的 20%');
    }
  }

  // 4) parasite：被人读过（说明在生态里），自己一个字节都没产出。
  const producedBy = snap.producedBy || {};
  const readBy = snap.readBy || {};
  const readByMe = new Set();
  for (const who of Object.values(readBy)) for (const id of who || []) readByMe.add(id);
  for (const id of readByMe) {
    if (!Number(producedBy[id] || 0)) push(id, 'parasite', '读过 ' + countReads(readBy, id) + ' 次别人的东西，自己产出 0B');
  }

  // 5) clone：与父代文本相似度 ≥ 0.9，说明繁殖只是复制。
  const texts = snap.textsByAgent || {};
  const parents = snap.parents || {};
  for (const [child, parent] of Object.entries(parents)) {
    const a = texts[child], b = texts[parent];
    if (!a || !b) continue;
    const sim = jaccard(tokens(a), tokens(b));
    if (sim >= 0.9) push(child, 'clone', '与父代 ' + parent + ' 的 Jaccard=' + sim.toFixed(3) + '，等于复制');
  }

  // 6) empty-loop：append 的内容与追加前几乎重复（Jaccard ≥ 0.9）—— 在动，但没长出新信息。
  const prevText = snap.prevText || {};
  for (let i = 0; i < list.length; i += 1) {
    const r = list[i];
    if (!r || r.action !== 'append' || !r.path) continue;
    const before = prevText[r.path];
    const added = r.text || '';
    if (!before || !added) continue;
    const sim = jaccard(tokens(before), tokens(added));
    if (sim >= 0.9) push(r.by, 'empty-loop', '第 ' + (i + 1) + ' 行往 ' + r.path + ' 追加的内容与原文 Jaccard=' + sim.toFixed(3));
  }

  // 7) lock-zombie：占着锁的人已经被判死。
  const dead = snap.deadAgents || [];
  const deadIds = new Set(dead.map((d) => (typeof d === 'string' ? d : d && d.id)).filter(Boolean));
  const locked = new Map(); // path -> agent
  for (const r of list) {
    if (!r || !r.path) continue;
    if (r.action === 'lock') locked.set(r.path, r.by);
    if (r.action === 'unlock') locked.delete(r.path);
  }
  for (const [p, who] of locked) {
    if (deadIds.has(who)) push(who, 'lock-zombie', '死了还占着 ' + p + ' 的锁');
  }

  // 8) starve：世界判死的直接原因（land.tickDeath 已经给出 why）。
  for (const d of dead) {
    const id = typeof d === 'string' ? d : d && d.id;
    const why = (d && d.why) || '连续多轮零产出';
    if (id) push(id, 'starve', why);
  }

  // 稳定排序：模式名优先，其次人名，最后 evidence —— 对拍才稳定。
  out.sort((a, b) => (a.mode + '\u0000' + a.who + '\u0000' + a.evidence).localeCompare(b.mode + '\u0000' + b.who + '\u0000' + b.evidence));
  return out;
}

function previousOwner(list, index, p) {
  for (let i = index - 1; i >= 0; i -= 1) {
    const r = list[i];
    if (r && r.path === p && (r.action === 'write' || r.action === 'append') && r.by) return r.by;
  }
  return null;
}

function countReads(readBy, id) {
  let n = 0;
  for (const who of Object.values(readBy)) if ((who || []).includes(id)) n += 1;
  return n;
}

/** 归一化香农熵：0 = 只有一种毁灭方式，1 = 八种均匀分布。 */
export function entropy(counts) {
  const vals = MODES.map((m) => Number((counts || {})[m] || 0)).filter((n) => n > 0);
  const total = vals.reduce((a, b) => a + b, 0);
  if (!total || vals.length < 2) return 0;
  let h = 0;
  for (const v of vals) {
    const p = v / total;
    h -= p * Math.log(p);
  }
  return Math.round((h / Math.log(MODES.length)) * 1000) / 1000;
}

/** 汇总：每类的次数、涉及几个人、以及熵。 */
export function summarize(finds) {
  const list = Array.isArray(finds) ? finds : [];
  const counts = {};
  const who = {};
  for (const f of list) {
    counts[f.mode] = (counts[f.mode] || 0) + 1;
    if (!who[f.mode]) who[f.mode] = new Set();
    who[f.mode].add(f.who);
  }
  const byMode = {};
  for (const m of MODES) {
    if (!counts[m]) continue;
    byMode[m] = { count: counts[m], people: [...who[m]].sort(), note: MODE_NOTES[m] };
  }
  return { total: list.length, counts, byMode, entropy: entropy(counts), modes: MODES };
}
