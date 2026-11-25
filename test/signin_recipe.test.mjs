// test/signin_recipe.test.mjs —— 表驱动签到的判据。
//
// 为什么这些断言值得写：签到脚本最容易骗人的地方不是「领不到」，而是「领不到却报成功」。
// 下面每一条都在守一个具体的谎：
//   1. 缺端点 → BLOCKED（不是 READY，更不是 OK）
//   2. 凭据读不到 → NO_AUTH（不是「今天已签」）
//   3. 领完回查没确认 → OK_UNVERIFIED（不是 OK）
//   4. 没有签到制度的软件 → NOT_APPLICABLE（不是 BLOCKED，否则永远显示「有问题」）
//   5. 表坏了 → 报错，不让通道列表悄悄变短
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  getPath, pickRow, readToken, runRecipe, makeProvider, probeRecipe, loadRecipes, RECIPE_CONTRACT,
} from '../signin/providers/generic.mjs';

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mg-signin-'));
}

/** 假 fetch：按 url 末尾匹配返回，记录收到的请求，便于断言「先查后领」。 */
function fakeFetch(table) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', body: init.body });
    const key = Object.keys(table).find((k) => url.endsWith(k));
    const val = key ? table[key] : { status: 404, body: {} };
    const seq = Array.isArray(val) ? (val.shift() || val[val.length - 1]) : val;
    return {
      status: seq.status,
      text: async () => JSON.stringify(seq.body ?? {}),
    };
  };
  fn.calls = calls;
  return fn;
}

// ── getPath / pickRow ────────────────────────────────────────────────
test('getPath 取嵌套、数组下标；拿不到返回 undefined（绝不返回 0 冒充）', () => {
  const o = { data: { user: { points: 0 }, list: [{ k: 'a' }, { k: 'b' }] } };
  assert.equal(getPath(o, 'data.user.points'), 0);
  assert.equal(getPath(o, 'data.list[1].k'), 'b');
  assert.equal(getPath(o, 'data.missing.deep'), undefined);
  assert.equal(getPath(o, 'data.list[9].k'), undefined);
  assert.equal(getPath(o, ''), o);
});

test('pickRow 按条件挑出那一条；挑不到返回 undefined', () => {
  const doc = { accounts: [{ provider: 'trae', credentialRef: 'T' }, { provider: 'buddy', credentialRef: 'B' }] };
  assert.equal(pickRow(doc, { accounts: 'provider=buddy' }).credentialRef, 'B');
  assert.equal(pickRow(doc, { accounts: 'provider=nope' }), undefined);
  assert.equal(pickRow(doc, null), doc);
});

// ── readToken ────────────────────────────────────────────────────────
test('readToken：文件不存在 / 字段为空 / 环境变量缺失 都要说清原因', () => {
  const d = tmp();
  assert.equal(readToken({ auth: { file: path.join(d, 'nope.json'), field: 'x' } }).ok, false);

  const f = path.join(d, 's.json');
  fs.writeFileSync(f, JSON.stringify({ accounts: [{ provider: 'buddy', credentialRef: '' }] }));
  const r1 = readToken({ auth: { file: f, select: { accounts: 'provider=buddy' }, field: 'credentialRef' } });
  assert.equal(r1.ok, false);
  assert.match(r1.why, /空/);

  fs.writeFileSync(f, JSON.stringify({ accounts: [{ provider: 'buddy', credentialRef: 'BUDDY_X' }] }));
  const r2 = readToken({ auth: { file: f, select: { accounts: 'provider=buddy' }, field: 'credentialRef', resolve: 'env' } }, {});
  assert.equal(r2.ok, false);
  assert.match(r2.why, /BUDDY_X/);

  const r3 = readToken({ auth: { file: f, select: { accounts: 'provider=buddy' }, field: 'credentialRef', resolve: 'env' } }, { BUDDY_X: 'tok-1' });
  assert.equal(r3.ok, true);
  assert.equal(r3.token, 'tok-1');
});

test('readToken resolve=raw 时把文件正文当凭据', () => {
  const d = tmp();
  const f = path.join(d, 'k.key');
  fs.writeFileSync(f, 'sk-abc\n');
  const r = readToken({ auth: { file: f, resolve: 'raw' } });
  assert.equal(r.ok, true);
  assert.equal(r.token, 'sk-abc');
});

// ── runRecipe：五种结局各守一个谎 ────────────────────────────────────
test('notApplicable → NOT_APPLICABLE（不是 BLOCKED）', async () => {
  const r = await runRecipe({ name: 'ollama', label: '本地', notApplicable: true, notes: '本机服务' });
  assert.equal(r.state, 'NOT_APPLICABLE');
});

test('enabled=false → BLOCKED，且把原因和下一步带出来', async () => {
  const r = await runRecipe({ name: 'buddy', label: 'CodeBuddy', enabled: false, notes: '端点未证实', next: 'probe' });
  assert.equal(r.state, 'BLOCKED');
  assert.match(r.report, /端点未证实/);
  assert.equal(r.next, 'probe');
});

test('有 enabled 没 check 端点 → BLOCKED（不许当 READY）', async () => {
  const r = await runRecipe({ name: 'x', label: 'X', enabled: true, endpoints: {} });
  assert.equal(r.state, 'BLOCKED');
  assert.match(r.report, /check/);
});

test('凭据被拒 401 → NO_AUTH（不许当 ALREADY）', async () => {
  const d = tmp();
  const f = path.join(d, 'k.key');
  fs.writeFileSync(f, 'tok');
  const fetchImpl = fakeFetch({ '/q': { status: 401, body: {} } });
  const r = await runRecipe({
    name: 'x', label: 'X', enabled: true, baseUrl: 'http://t', auth: { file: f, resolve: 'raw' },
    endpoints: { check: { path: '/q' } },
  }, { fetchImpl });
  assert.equal(r.state, 'NO_AUTH');
  assert.match(r.report, /401/);
});

test('查状态说已领 → ALREADY，且不调 claim', async () => {
  const d = tmp();
  const f = path.join(d, 'k.key');
  fs.writeFileSync(f, 'tok');
  const fetchImpl = fakeFetch({ '/q': { status: 200, body: { data: { claimed: true, points: 100 } } } });
  const r = await runRecipe({
    name: 'x', label: 'X', enabled: true, baseUrl: 'http://t', auth: { file: f, resolve: 'raw' },
    endpoints: { check: { path: '/q' }, claim: { path: '/c', method: 'POST' } },
    parse: { claimed: 'data.claimed', points: 'data.points' },
  }, { fetchImpl });
  assert.equal(r.state, 'ALREADY');
  assert.equal(r.points, 100);
  assert.equal(fetchImpl.calls.length, 1, '已领就不该再发领取请求');
});

test('statusOnly 时待领 → READY，且不发领取请求', async () => {
  const d = tmp();
  const f = path.join(d, 'k.key');
  fs.writeFileSync(f, 'tok');
  const fetchImpl = fakeFetch({ '/q': { status: 200, body: { data: { claimed: false } } } });
  const r = await runRecipe({
    name: 'x', label: 'X', enabled: true, baseUrl: 'http://t', auth: { file: f, resolve: 'raw' },
    endpoints: { check: { path: '/q' }, claim: { path: '/c', method: 'POST' } },
    parse: { claimed: 'data.claimed' },
  }, { fetchImpl, statusOnly: true });
  assert.equal(r.state, 'READY');
  assert.equal(fetchImpl.calls.length, 1);
});

test('领到且回查确认 → OK；回查没确认 → OK_UNVERIFIED', async () => {
  const d = tmp();
  const f = path.join(d, 'k.key');
  fs.writeFileSync(f, 'tok');
  const recipe = {
    name: 'x', label: 'X', enabled: true, baseUrl: 'http://t', auth: { file: f, resolve: 'raw' },
    endpoints: { check: { path: '/q' }, claim: { path: '/c', method: 'POST' } },
    parse: { claimed: 'data.claimed', points: 'data.points' },
  };

  const good = fakeFetch({
    '/q': [{ status: 200, body: { data: { claimed: false } } }, { status: 200, body: { data: { claimed: true } } }],
    '/c': { status: 200, body: { data: { points: 100 } } },
  });
  const ok = await runRecipe(recipe, { fetchImpl: good });
  assert.equal(ok.state, 'OK');
  assert.equal(ok.points, 100);
  assert.equal(good.calls.length, 3, '查 → 领 → 回查');

  const bad = fakeFetch({
    '/q': [{ status: 200, body: { data: { claimed: false } } }, { status: 200, body: { data: { claimed: false } } }],
    '/c': { status: 200, body: { data: { points: 0 } } },
  });
  const un = await runRecipe(recipe, { fetchImpl: bad });
  assert.equal(un.state, 'OK_UNVERIFIED');
  assert.match(un.report, /别当签上/);
});

test('领取返回 5xx → FAIL，把原始响应带上', async () => {
  const d = tmp();
  const f = path.join(d, 'k.key');
  fs.writeFileSync(f, 'tok');
  const fetchImpl = fakeFetch({
    '/q': { status: 200, body: { data: { claimed: false } } },
    '/c': { status: 503, body: { errorCode: 'RISK_DEPENDENCY_UNAVAILABLE' } },
  });
  const r = await runRecipe({
    name: 'x', label: 'X', enabled: true, baseUrl: 'http://t', auth: { file: f, resolve: 'raw' },
    endpoints: { check: { path: '/q' }, claim: { path: '/c', method: 'POST' } },
    parse: { claimed: 'data.claimed' },
  }, { fetchImpl });
  assert.equal(r.state, 'FAIL');
  assert.match(r.report, /503/);
  assert.match(r.report, /RISK_DEPENDENCY_UNAVAILABLE/);
});

// ── probe / makeProvider / loadRecipes ──────────────────────────────
test('probeRecipe 逐条报状态码，并用 404/401 区分「端点不存在」与「凭据无效」', async () => {
  const d = tmp();
  const f = path.join(d, 'k.key');
  fs.writeFileSync(f, 'tok');
  const fetchImpl = fakeFetch({
    '/a': { status: 401, body: {} },
    '/b': { status: 200, body: {} },
  });
  const out = await probeRecipe({
    name: 'x', label: 'X', baseUrl: 'http://t', auth: { file: f, resolve: 'raw' },
    candidates: ['/a', '/b', '/c'],
  }, { fetchImpl });
  assert.equal(out.rows.length, 3);
  assert.equal(out.rows[0].status, 401);
  assert.match(out.rows[0].hint, /凭据无效/);
  assert.equal(out.rows[1].status, 200);
  assert.equal(out.rows[2].status, 404);
  assert.match(out.rows[2].hint, /不存在/);
});

test('makeProvider 把 recipe 变成 index.mjs 认的形状（meta.name + checkin）', async () => {
  const p = makeProvider({ name: 'x', label: 'X', enabled: false, notes: 'n', daily: 5 });
  assert.equal(p.meta.name, 'x');
  assert.equal(p.meta.daily, 5);
  assert.equal(p.meta.recipe, true);
  const r = await p.checkin({});
  assert.equal(r.state, 'BLOCKED');
});

test('loadRecipes 读真表：契约正确、每个通道都有 name/label，且都带「为什么」', () => {
  const doc = loadRecipes();
  assert.equal(doc.ok, true);
  assert.equal(doc.contract, RECIPE_CONTRACT);
  assert.ok(doc.lanes.length >= 4);
  for (const l of doc.lanes) {
    assert.ok(l.name && l.label, '通道缺 name/label：' + JSON.stringify(l));
    const why = l.notes || (l.auth && l.auth.source) || '';
    assert.ok(why.length > 4, l.name + ' 没有写清来源或卡点 —— 缺理由的通道等于没人管');
  }
});

test('loadRecipes 遇到坏表要报错，不许静默返回空表', () => {
  const d = tmp();
  fs.mkdirSync(path.join(d, 'signin'), { recursive: true });
  fs.writeFileSync(path.join(d, 'signin', 'recipes.json'), '{ bad json');
  const doc = loadRecipes(d);
  assert.equal(doc.ok, false);
  assert.ok(doc.err);
  assert.equal(doc.lanes.length, 0);
});
