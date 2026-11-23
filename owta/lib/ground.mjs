// Ground —— 事实层。整个 MatwoYG 的地基。
//
// 为什么需要它：owta 现在所有稀缺（时间、地力、胃、credits、生命）都建立在一堆普通文件上。
// world.mjs 里有一个 seal()，它把 history.log 的 sha256 钉到世界外（.swarm/swarm.log）——
// 但它回答的是「这份账整份被动过吗」，不回答「谁在什么时候做了什么、干这件事本身有没有被改」。
// 而且它**不链式**：删掉中间一条 seal，后面的 seal 依然自洽 —— 覆盖写就是这样变成静默的。
//
// Ground 要的是另一件事：**每一条事实自己带一根指向上一条的指针**。
// 改任何一条，从它往后全部断；断在哪一条是可算出来的，不是靠人看。
//
// 三条纪律：
//   ① 只追加 —— 没有 update，没有 delete，只有一个函数 append。
//   ② 上层只读 —— Bazaar 与 OWTA 只能读它算价格和信誉，一个字不许写回。
//   ③ 重算得出的才算真 —— 所有派生量（信誉、汇率、次数）都必须能从链本身重算；
//      任何「记在别处的结论」都是缓存，缓存坏了就重算，不许当成真值。
//
// 这不是区块链。没有共识、没有矿工、没有网络 —— 它只是「一台机器上的一份不能悄悄改的账」。
// 诚实地说：**能改文件的人仍然能整条重造一份自洽的假链**。Ground 挡的是「顺手覆盖」和「事后编辑」，
// 挡不住「伪造整部历史」。要挡那个，需要外部时间戳（另一台机器 / 公网 / 纸质签字），那是 L5 人的事。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const GENESIS = 'genesis';

export function groundDir(root) { return path.join(root, '.ground'); }
export function chainPath(root) { return path.join(groundDir(root), 'chain.jsonl'); }

function sha(s) { return crypto.createHash('sha256').update(String(s), 'utf8').digest('hex'); }

// 签名覆盖的字段顺序是写死的：改了这里，历史全部 verify 失败 —— 这是故意的。
// 格式变了就该是一条新链，而不是让老条目长得像新条目。
function sigOf(e) {
  return sha([e.seq, e.prev, e.at, e.by || '', e.t, JSON.stringify(e.v === undefined ? null : e.v)].join('|'));
}

export function readChain(root) {
  const p = chainPath(root);
  if (!fs.existsSync(p)) return [];
  const out = [];
  const lines = fs.readFileSync(p, 'utf8').split('\n');
  for (const line of lines) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { out.push({ broken: true, raw: line }); }
  }
  return out;
}

export function head(root) {
  const all = readChain(root);
  for (let i = all.length - 1; i >= 0; i -= 1) {
    if (!all[i].broken) return { seq: all[i].seq, sig: all[i].sig, n: all.length };
  }
  return { seq: -1, sig: GENESIS, n: all.length };
}

/**
 * 加一条事实。t 是事件类型（'write' / 'read' / 'buy' / 'verdict' / 'birth' / 'death' …），
 * k/v 是这次事件说了什么。返回写进去的那条（含 sig）。
 */
export function append(root, ev) {
  const h = head(root);
  const e = {
    seq: h.seq + 1,
    prev: h.sig,
    at: new Date().toISOString(),
    by: ev.by == null ? null : String(ev.by),
    t: String(ev.t || 'note'),
    v: ev.v === undefined ? null : ev.v,
  };
  e.sig = sigOf(e);
  fs.mkdirSync(groundDir(root), { recursive: true });
  fs.appendFileSync(chainPath(root), JSON.stringify(e) + '\n', 'utf8');
  return e;
}

/**
 * 从头重算整条链。这是 Ground 唯一的「判定」，而且它判的是自己。
 * 返回 { ok, n, brokenAt, reason } —— brokenAt 为 null 表示一路都对得上。
 */
export function verify(root) {
  const all = readChain(root);
  let prev = GENESIS;
  for (let i = 0; i < all.length; i += 1) {
    const e = all[i];
    if (!e || e.broken) {
      return { ok: false, n: all.length, brokenAt: i, reason: '第 ' + i + ' 行不是 JSON（被手改过？）' };
    }
    if (e.seq !== i) {
      return { ok: false, n: all.length, brokenAt: i, reason: '序号断了：第 ' + i + ' 条写的是 seq=' + e.seq + '（中间被删或插了一条）' };
    }
    if (e.prev !== prev) {
      return { ok: false, n: all.length, brokenAt: i, reason: '第 ' + i + ' 条指向上一条的指纹对不上（内容被改过）' };
    }
    const want = sigOf(e);
    if (e.sig !== want) {
      return { ok: false, n: all.length, brokenAt: i, reason: '第 ' + i + ' 条自己的签名对不上（这条被改过）' };
    }
    prev = e.sig;
  }
  return { ok: true, n: all.length, brokenAt: null, reason: '' };
}

/** 最后一次写入这个 key 的值。只读，不改任何东西。 */
export function truth(root, k) {
  const all = readChain(root);
  for (let i = all.length - 1; i >= 0; i -= 1) {
    const e = all[i];
    if (e && !e.broken && e.k === k) return e.v;
    if (e && !e.broken && e.v && typeof e.v === 'object' && e.v.k === k) return e.v.v;
  }
  return null;
}

/**
 * 数某人某类事件出现了几次。所有「他曾做过 N 次 X」都必须从链里数出来，
 * 不许存在某个 acc.json 里 —— 那是缓存，缓存会和真相发散。
 */
export function meter(root, who, t, filter) {
  let n = 0;
  for (const e of readChain(root)) {
    if (!e || e.broken) continue;
    if (who != null && e.by !== who) continue;
    if (t != null && e.t !== t) continue;
    if (typeof filter === 'function' && !filter(e)) continue;
    n += 1;
  }
  return n;
}

/** 某个时间点之后的所有事实（用于「这一轮发生了什么」）。 */
export function since(root, seq) {
  return readChain(root).filter((e) => e && !e.broken && e.seq > seq);
}

/** 谁的账上有多少「次数」——按事件类型分组。给 Bazaar 与生命层算派生量用。 */
export function tally(root, who) {
  const out = {};
  for (const e of readChain(root)) {
    if (!e || e.broken) continue;
    if (who != null && e.by !== who) continue;
    out[e.t] = (out[e.t] || 0) + 1;
  }
  return out;
}

export function formatVerify(r, headSig) {
  if (r.ok) {
    return ['账本自洽：' + r.n + ' 条，从 genesis 一路重算都对得上' + (headSig ? '。链头 ' + String(headSig).slice(0, 12) : '')].join('');
  }
  return [
    '账本断了，第 ' + r.brokenAt + ' 条：' + r.reason,
    '  前 ' + r.brokenAt + ' 条是真的，从第 ' + r.brokenAt + ' 条开始不算数。',
    '  这不是「重建一下就好」——断了就说明有人碰过它，先问清是谁碰的。',
  ].join('\n');
}

export function formatChain(rows, limit) {
  const n = Number(limit) || 20;
  const use = rows.slice(-n);
  if (!use.length) return '  账本是空的 —— 一条事实都还没记。';
  const lines = [];
  for (const e of use) {
    const v = e.v && typeof e.v === 'object' ? Object.keys(e.v).map((k) => k + '=' + JSON.stringify(e.v[k])).join(' ') : JSON.stringify(e.v);
    lines.push('  #' + String(e.seq).padStart(4, '0') + '  ' + String(e.t).padEnd(10) + String(e.by || '-').padEnd(10) + String(v || '').slice(0, 80));
  }
  return lines.join('\n');
}