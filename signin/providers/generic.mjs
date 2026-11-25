// signin/providers/generic.mjs —— 用一张 recipes.json 加软件，不写代码。
//
// 为什么要有它：每加一个软件就写一个 provider，代价不是那几十行，而是
//   「我下次还得读一遍别人的解密逻辑」。真正每天变的东西只有三样：地址、凭据、奖励字段。
//   把这三样抽成 JSON，加软件就从「写代码 + 补测试」变成「加一条 + 跑一次 probe」。
//
// 三条纪律（和专用 provider 一致，不能因为走配置就松）：
//   1. 先查后领：状态说已领就不领（幂等）；领完必须回查，接口说成功不算数。
//   2. 未接通就 BLOCKED，不写 ALREADY。BLOCKED 是我们签不了，ALREADY 是今天签过了。
//   3. enabled=false 的条目照样出现在表里 —— 缺席比失败更危险（漏一个软件没人发现）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const RECIPE_CONTRACT = 'mg-signin-recipe/1';

export function recipesPath(root) {
  return root ? path.join(root, 'signin', 'recipes.json') : path.join(HERE, '..', 'recipes.json');
}

/** 读表。坏表不静默：解析失败当「今天没配置」报出来，而不是让签到列表悄悄变短。 */
export function loadRecipes(root) {
  const file = recipesPath(root);
  try {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    const lanes = Array.isArray(doc.lanes) ? doc.lanes : [];
    return { ok: true, file, contract: doc.contract || null, lanes, coveredByCode: doc.coveredByCode || [] };
  } catch (e) {
    return { ok: false, file, err: String(e && e.message || e).slice(0, 160), lanes: [], coveredByCode: [] };
  }
}

/** 'a.b[0].c' 取值；拿不到返回 undefined（绝不返回 0 或 '' 冒充）。 */
export function getPath(obj, dotted) {
  if (!dotted) return obj;
  let cur = obj;
  for (const raw of String(dotted).split('.')) {
    const m = raw.match(/^([^[\]]*)((?:\[\d+\])*)$/);
    if (!m) return undefined;
    const name = m[1];
    if (name) {
      if (cur == null || typeof cur !== 'object' || !(name in cur)) return undefined;
      cur = cur[name];
    }
    for (const idx of m[2].match(/\d+/g) || []) {
      if (!Array.isArray(cur)) return undefined;
      cur = cur[Number(idx)];
    }
  }
  return cur;
}

/** 从 JSON 里挑出 select 命中的那条（select: { accounts: "provider=buddy" }）。 */
export function pickRow(doc, select) {
  if (!select) return doc;
  for (const [key, cond] of Object.entries(select)) {
    const list = doc && doc[key];
    if (!Array.isArray(list)) return undefined;
    const [field, want] = String(cond).split('=');
    const hit = list.find((r) => r && String(r[field]) === want);
    if (!hit) return undefined;
    return hit;
  }
  return doc;
}

/** 凭据：resolve=env 时把 field 的值当环境变量名；resolve=raw 时当文件正文；否则当字面量。 */
export function readToken(recipe, env = process.env) {
  const a = recipe.auth || {};
  if (!a.file) return { ok: false, why: '表里没有凭据来源' };
  try {
    const raw = fs.readFileSync(a.file, 'utf8');
    let val;
    if (a.field) {
      const doc = JSON.parse(raw);
      val = getPath(pickRow(doc, a.select), a.field);
    } else {
      val = raw.trim();
    }
    if (!val) return { ok: false, why: '凭据字段是空的：' + (a.field || path.basename(a.file)) };
    if (a.resolve === 'env') {
      const v = env[String(val)];
      return v ? { ok: true, token: v, via: 'env:' + val } : { ok: false, why: '环境变量里没有 ' + val + '（客户端没登录？）' };
    }
    return { ok: true, token: String(val), via: a.resolve === 'raw' ? path.basename(a.file) : 'literal' };
  } catch (e) {
    return { ok: false, why: '读凭据失败：' + String(e && e.message || e).slice(0, 100) };
  }
}

async function call(ep, recipe, token, fetchImpl, body) {
  const url = (recipe.baseUrl || '') + ep.path;
  const headers = { accept: 'application/json', ...(ep.headers || {}) };
  if (token) headers.authorization = 'Bearer ' + token;
  const init = { method: ep.method || 'GET', headers };
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetchImpl(url, init);
  let json = null;
  const text = await res.text();
  try { json = JSON.parse(text); } catch (e) { json = null; }
  return { status: res.status, json, text: text.slice(0, 300) };
}

/**
 * 跑一条 recipe：查 → 领（可选）→ 回查。
 * opts.fetchImpl 只给测试用；真实调用方不传。
 */
export async function runRecipe(recipe, opts = {}) {
  const t0 = Date.now();
  const done = (o) => ({ provider: recipe.name, label: recipe.label, ms: Date.now() - t0, ...o });
  if (recipe.notApplicable) return done({ state: 'NOT_APPLICABLE', report: recipe.notes || '这个软件没有签到制度' });
  if (recipe.enabled === false) {
    return done({ state: 'BLOCKED', report: '未接通：' + (recipe.notes || '缺端点定义'), next: recipe.next || null });
  }
  const ep = recipe.endpoints || {};
  if (!ep.check || !ep.check.path) return done({ state: 'BLOCKED', report: '表里没有 check 端点（先跑 signin probe ' + recipe.name + '）', next: recipe.next || null });

  const tk = readToken(recipe);
  if (!tk.ok) return done({ state: 'NO_AUTH', report: tk.why, next: recipe.next || null });

  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const P = recipe.parse || {};
  let chk;
  try { chk = await call(ep.check, recipe, tk.token, fetchImpl, undefined); }
  catch (e) { return done({ state: 'FAIL', report: '查状态请求失败：' + String(e && e.message || e).slice(0, 120) }); }
  if (chk.status === 401 || chk.status === 403) return done({ state: 'NO_AUTH', report: '凭据被拒（HTTP ' + chk.status + '）：' + (tk.via || ''), next: recipe.next || null });
  if (chk.status >= 400) return done({ state: 'FAIL', report: '查状态 HTTP ' + chk.status + '：' + chk.text.slice(0, 120) });

  const claimed = P.claimed ? getPath(chk.json, P.claimed) : undefined;
  const pointsOf = (j) => (P.points ? Number(getPath(j, P.points)) || 0 : 0);
  if (claimed === true) return done({ state: 'ALREADY', report: '接口说今天已领（' + (P.claimed || 'claimed') + '=true）', points: pointsOf(chk.json) });
  if (opts.statusOnly) return done({ state: 'READY', report: '待领（$ ' + ep.check.path + '）' });
  if (!ep.claim || !ep.claim.path) return done({ state: 'BLOCKED', report: '没有 claim 端点，只能查不能领', next: recipe.next || null });

  let cl;
  try { cl = await call(ep.claim, recipe, tk.token, fetchImpl, recipe.claimBody || {}); }
  catch (e) { return done({ state: 'FAIL', report: '领取请求失败：' + String(e && e.message || e).slice(0, 120) }); }
  if (cl.status >= 400) return done({ state: 'FAIL', report: '领取 HTTP ' + cl.status + '：' + cl.text.slice(0, 140) });
  const got = pointsOf(cl.json);
  if (recipe.verify === false) return done({ state: 'OK', report: '领取返回 2xx（表里关掉了回查）', points: got });

  // 回查：接口说成功不算数。
  let re;
  try { re = await call(ep.check, recipe, tk.token, fetchImpl, undefined); }
  catch (e) { return done({ state: 'OK_UNVERIFIED', report: '领完回查失败：' + String(e && e.message || e).slice(0, 100), points: got }); }
  const nowClaimed = P.claimed ? getPath(re.json, P.claimed) : undefined;
  if (nowClaimed === true) return done({ state: 'OK', report: '已回查确认（claimed=true）', points: got || pointsOf(re.json) });
  return done({ state: 'OK_UNVERIFIED', report: '接口回 2xx，但回查仍未 claimed —— 别当签上', points: got });
}

/** 把 recipe 变成 index.mjs 认的 provider。 */
export function makeProvider(recipe) {
  return {
    meta: {
      name: recipe.name,
      label: recipe.label,
      daily: recipe.daily ?? null,
      credSource: (recipe.auth && recipe.auth.source) || recipe.notes || '',
      recipe: true,
    },
    checkin: (opts) => runRecipe(recipe, opts),
  };
}

/**
 * probe：对 candidates 逐个 GET，报状态码 —— 用来把 BLOCKED 变成可用的 recipe。
 * 只发 GET，不领、不改状态。
 */
export async function probeRecipe(recipe, opts = {}) {
  const tk = readToken(recipe);
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const out = [];
  for (const p of recipe.candidates || []) {
    try {
      const r = await call({ method: 'GET', path: p }, recipe, tk.ok ? tk.token : null, fetchImpl, undefined);
      out.push({ path: p, status: r.status, hint: r.status === 401 ? '端点存在但凭据无效' : r.status === 404 ? '端点不存在' : r.status === 200 ? '端点存在且凭据可用' : '见状态码' });
    } catch (e) {
      out.push({ path: p, status: 0, hint: '请求失败：' + String(e && e.message || e).slice(0, 80) });
    }
  }
  return { name: recipe.name, token: tk.ok ? { via: tk.via } : { why: tk.why }, rows: out };
}
