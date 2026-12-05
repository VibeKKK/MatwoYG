// test/signin.test.mjs —— 签到这件事的正确性全在三条判据上，其余都是网络。
//   1) 先查后领：已签就绝不重复发请求（接口不是我们的测试场）。
//   2) BLOCKED 与 ALREADY 必须分开：混成一个 = 换客户端版本那天起静默漏签，而日志永远正常。
//   3) --status 只看不领，且绝不记账（记了就等于谎报今天签过）。
// 网络一律不碰：provider 表由 opts.providers 注入，测的是聚合逻辑，不是别人的服务器。
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { signinAll, formatSignin, ledgerPath, readLedger, GOOD, READY, byName, PROVIDERS, dayPath, readDay, todayLocal, PER_DAY_DEFAULT } from '../signin/index.mjs';
import * as TRAE from '../signin/providers/trae.mjs';
import * as WB from '../signin/providers/workbuddy.mjs';

const NL = String.fromCharCode(10);
let n = 0, bad = 0;
const t = (name, fn) => {
  n += 1;
  try { fn(); console.log('  ok ' + name); }
  catch (e) { bad += 1; console.log('  FAIL ' + name + ' —— ' + (e && e.message)); }
};
const ta = async (name, fn) => {
  n += 1;
  try { await fn(); console.log('  ok ' + name); }
  catch (e) { bad += 1; console.log('  FAIL ' + name + ' —— ' + (e && e.message)); }
};
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'signin-t-'));

// 假通道：state 与 points 由用例指定，checkin 被调用次数可数。
const fake = (name, state, extra = {}) => {
  const box = { calls: 0 };
  const p = {
    meta: { name, label: name.toUpperCase(), daily: 100 },
    checkin: async () => { box.calls += 1; return { provider: name, label: name.toUpperCase(), state, report: state + ' 的说明', ms: 3, ...extra }; },
  };
  return { p, box };
};

console.log('signin 测试');

await ta('全 OK → exit 0，分数累加', async () => {
  const a = fake('a', 'OK', { points: 200, credits: 100 });
  const b = fake('b', 'OK', { points: 100 });
  const r = await signinAll(tmp(), { providers: [a.p, b.p], statusOnly: true });
  assert.equal(r.exit, 0);
  assert.equal(r.summary.points, 300);
  assert.equal(r.summary.good, 2);
  assert.equal(r.summary.bad, 0);
});

await ta('BLOCKED 与 ALREADY 分开：都已签算正常，签不了才算有问题', async () => {
  const a = fake('a', 'ALREADY', { credits: 100 });
  const b = fake('b', 'BLOCKED');
  const r = await signinAll(tmp(), { providers: [a.p, b.p], statusOnly: true });
  assert.equal(r.exit, 5, '有一个签不了就该 exit 5');
  assert.equal(r.summary.good, 1);
  assert.equal(r.summary.bad, 1);
  assert.ok(GOOD.has('ALREADY') && !GOOD.has('BLOCKED'));
  assert.ok(!READY.has('BLOCKED'), 'BLOCKED 不算「待领」，否则会被当成明天还能签');
});

await ta('READY / INACTIVE 不算坏（活动没开不是错）', async () => {
  const a = fake('a', 'READY');
  const b = fake('b', 'INACTIVE');
  const r = await signinAll(tmp(), { providers: [a.p, b.p], statusOnly: true });
  assert.equal(r.exit, 0);
  assert.equal(r.summary.bad, 0);
});

await ta('--status 只看不领：不记账，且不写账本文件', async () => {
  const root = tmp();
  const a = fake('a', 'OK', { points: 100 });
  const r = await signinAll(root, { providers: [a.p], statusOnly: true });
  assert.equal(r.ledger.skipped, true);
  assert.equal(fs.existsSync(ledgerPath(root)), false, '--status 不许落账本');
  assert.ok(!/已记账/.test(formatSignin(r)), '输出也不许说已记账');
});

await ta('真领才记账：落 memory/signin.jsonl，读到的是当时那份结论', async () => {
  const root = tmp();
  const a = fake('a', 'OK', { points: 200 });
  const r = await signinAll(root, { providers: [a.p] });
  assert.equal(r.ledger.ok, true);
  const rows = readLedger(root);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].results[0].state, 'OK');
  assert.equal(rows[0].results[0].points, 200);
});

await ta('通道抛异常被收成 FAIL，不炸整个签到', async () => {
  const boom = { meta: { name: 'x', label: 'X' }, checkin: async () => { throw new Error('网络断了'); } };
  const r = await signinAll(tmp(), { providers: [boom], statusOnly: true });
  assert.equal(r.exit, 5);
  assert.equal(r.results[0].state, 'FAIL');
  assert.ok(/网络断了/.test(r.results[0].report));
});

await ta('--only 不认识 → exit 2 并点出可用通道', async () => {
  const a = fake('a', 'OK');
  const r = await signinAll(tmp(), { providers: [a.p], only: 'nope', statusOnly: true });
  assert.equal(r.exit, 2);
  assert.ok(/nope/.test(r.reason) && /a/.test(r.reason));
});

await ta('--only 命中就只签那一个', async () => {
  const a = fake('a', 'OK');
  const b = fake('b', 'OK');
  const r = await signinAll(tmp(), { providers: [a.p, b.p], only: 'b', statusOnly: true });
  assert.equal(a.box.calls, 0);
  assert.equal(b.box.calls, 1);
  assert.equal(r.results.length, 1);
});

t('真通道表里有 trae 与 workbuddy，且 byName 能取回', () => {
  assert.ok(PROVIDERS.length >= 2);
  assert.equal(byName('trae').meta.name, 'trae');
  assert.equal(byName('workbuddy').meta.name, 'workbuddy');
  assert.equal(byName('nope'), null);
});

t('deviceId 只认纯数字注册 ID（UUID 会让 claim 恒 9074）', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'ahanet'), { recursive: true });
  const f = path.join(dir, 'ahanet', 'tt_net_config.config');
  // 真文件里是 device_id&#*<数字>（星号是格式的一部分，不是通配符）
  fs.writeFileSync(f, 'device_id&#*4321123456789012' + NL + 'other&#*999');
  assert.equal(TRAE.deviceId(dir), '4321123456789012');
  fs.writeFileSync(f, 'device_id&#*c0ffee00-1111-2222-3333-444455556666');
  assert.ok(!TRAE.deviceId(dir), 'UUID 不该被当成设备号');
  fs.writeFileSync(f, 'nothing here');
  assert.ok(!TRAE.deviceId(dir));
});

t('loadAuth 永远给形状：要么 {dir, auth.token}，要么 {err}，绝不抛', () => {
  const a = TRAE.loadAuth();
  assert.ok(a && typeof a === 'object');
  if (a.err) assert.ok(a.err.length > 4, '给不出 auth 时必须说清为什么');
  else assert.ok(typeof a.auth.token === 'string' && a.auth.token.length > 20);
  const w = WB.loadAuth();
  assert.ok(w !== undefined, 'WorkBuddy 侧同样不许抛');
});

t('BLOCKED 必须带下一步，否则读的人只知道签不了却不知道怎么办', async () => {
  const wb = await WB.checkin();
  assert.ok(['BLOCKED', 'OK', 'ALREADY', 'READY', 'NO_AUTH', 'FAIL', 'OK_UNVERIFIED', 'INACTIVE'].includes(wb.state));
  if (wb.state === 'BLOCKED') assert.ok(wb.next && wb.next.length > 10);
});

t('源码守卫：先 status 后 claim；body 带 req_source', () => {
  const s = fs.readFileSync(new URL('../signin/providers/trae.mjs', import.meta.url), 'utf8');
  const iStatus = s.indexOf('/status');
  const iClaim = s.indexOf('/claim');
  assert.ok(iStatus > 0 && iClaim > 0, '两个接口都得在');
  assert.ok(iStatus < iClaim, '源码里 status 必须出现在 claim 之前 —— 顺序反过来就是先领后查');
  assert.ok(/req_source/.test(s), 'body 不带 req_source 会恒 9074');
  assert.ok(/x-device-id/.test(s) && /Cloud-IDE-JWT/.test(s));
});


t('qoder 通道在真表里，且 meta 说得出额度与凭据来源', () => {
  const q = byName('qoder');
  assert.ok(q, 'qoder 必须登记进 PROVIDERS');
  assert.equal(q.meta.daily, 100);
  assert.ok(/auth\.v1\.dat/.test(q.meta.credSource), '凭据来源要写清是哪个文件');
});

t('qoder 缺 cosy 机器头时必须是 BLOCKED 并给出抓取命令，不是 FAIL 也不是假装成功', async () => {
  const q = await import('../signin/providers/qoder.mjs');
  const c = q.loadCosy();
  if (c.err) {
    assert.ok(/qoder-cosy-grab/.test(c.err), '报错里必须带抓取脚本名，否则读的人不知道去哪补');
    const r = await q.checkin({ statusOnly: true });
    assert.equal(r.state, 'BLOCKED');
  } else {
    assert.ok(c.cosy['cosy-machinetoken'] && c.cosy['cosy-machinecode'], '有缓存就必须七件齐全');
  }
});

t('源码守卫：qoder 只在 CLAIM_BENEFIT 上打 claim，且回查在 claim 之后', () => {
  const s = fs.readFileSync(new URL('../signin/providers/qoder.mjs', import.meta.url), 'utf8');
  assert.ok(/CLAIM_BENEFIT/.test(s), 'VIEW_DETAILS 那种活动不该被当签到');
  assert.ok(s.indexOf('/campaigns') < s.indexOf('/claim'), '先查活动列表再领');
  assert.ok(/cosy-machinetoken/.test(s) && /gateway\.qoder\.com\.cn/.test(s), '缺机器头或写错 host 都恒空/401');
  assert.ok(/claimStatus === 'CLAIMED'/.test(s), '回查必须按 CLAIMED 判到账');
});

t('qoder 机器头只许最小集：Referer / Origin 一旦出现，活动列表恒空', () => {
  const s = fs.readFileSync(new URL('../signin/providers/qoder.mjs', import.meta.url), 'utf8');
  const raw = s.slice(s.indexOf('function headers('), s.indexOf('export function refreshedToday'));
  // 只判代码，不判注释：注释里要点名这两个头，留着才有下一个人看得懂为什么删。
  const body = raw.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/[Rr]eferer/.test(body), 'headers 里不能有 Referer（实测带它服务端走另一条分支返回 0 条活动）');
  assert.ok(!/Origin/.test(body), 'headers 里不能有 Origin（同上）');
  assert.ok(/Cosy-ClientType/.test(body) && /Cosy-MachineToken/.test(body), '客户端身份与机器头是服务端下发活动的前提');
});

t('活动刷新按 UTC+8 10:00 判，不是按自然日', async () => {
  const q = await import('../signin/providers/qoder.mjs');
  assert.equal(q.refreshedToday(Date.parse('2026-11-23T01:59:00Z')), false, '09:59 UTC+8 还没刷新');
  assert.equal(q.refreshedToday(Date.parse('2026-11-23T02:00:00Z')), true, '10:00 UTC+8 整点就算刷新了');
  assert.equal(q.refreshedToday(Date.parse('2026-11-23T00:30:00Z')), false, '08:30 UTC+8 看到的是昨天那一轮');
});

t('claim 只认 CLAIMABLE，不靠 CLAIMED 反推', async () => {
  const q = await import('../signin/providers/qoder.mjs');
  const list = [
    { actionType: 'CLAIM_BENEFIT', claimStatus: 'CLAIMED' },
    { actionType: 'VIEW_DETAILS', claimStatus: 'CLAIMABLE' },
    { actionType: 'CLAIM_BENEFIT', claimStatus: 'CLAIMABLE' },
  ];
  const got = q.claimable(list);
  assert.equal(got.length, 1, '只有第三条可领：已领的不算，看详情的不算');
  assert.equal(got[0].actionType, 'CLAIM_BENEFIT');
});

t('机器身份优先 runtime-info.exe，缓存只是兜底', async () => {
  const q = await import('../signin/providers/qoder.mjs');
  const exe = q.findRuntimeInfoExe();
  if (!exe) return;
  const id = q.machineIdentity();
  assert.ok(id && id.token && id.token.length > 20, '解析不出机器 token 说明 exe 协议变了');
  assert.ok(id.type && id.type.length > 4, '类型头也必须有');
});
// ── 每天最多问几次（2026-12-05）─────────────────────────────────────────
// 为什么这几条必须存在：AtwoTick 每 5 分钟调一次 signin，12-03 真问了 97 次。
// 闸门一旦没生效，代价不是钱，是「端点被问烦 + 日志里全是同一条结论」——
// 而这种坏法在终端里长得跟正常一模一样（每次都 exit 0），只能靠计数抓。
await ta('同一天问够 3 次后不再打端点（整轮闸门）', async () => {
  const root = tmp();
  const a = fake('a', 'OK', { points: 10 });
  for (let i = 0; i < PER_DAY_DEFAULT; i += 1) await signinAll(root, { providers: [a.p] });
  assert.equal(a.box.calls, PER_DAY_DEFAULT, '前三轮必须真打端点');
  const r = await signinAll(root, { providers: [a.p] });
  assert.equal(a.box.calls, PER_DAY_DEFAULT, '第四轮不许再打端点');
  assert.equal(r.skipped, true, '必须明确说「这一轮跳过」，不能静默返回 ok');
  assert.equal(r.exit, 0, '跳过不是坏 —— 退出码 0，否则任务计划天天红');
  assert.ok(String(r.reason).includes('上限'), '理由里要带上限，人才能知道改哪里');
  assert.ok(formatSignin(r).includes('跳过'), '终端里也要看得见跳过，不能显示空白');
  assert.equal(readDay(root, todayLocal()).runs, PER_DAY_DEFAULT, '记账要落在 memory/signin-day.json');
});

await ta('--force 能强跑第 4 次', async () => {
  const root = tmp();
  const a = fake('a', 'OK');
  for (let i = 0; i < PER_DAY_DEFAULT; i += 1) await signinAll(root, { providers: [a.p] });
  const r = await signinAll(root, { providers: [a.p], force: true });
  assert.equal(a.box.calls, PER_DAY_DEFAULT + 1, 'force 必须真的再问一次');
  assert.ok(!r.skipped);
  assert.equal(readDay(root, todayLocal()).runs, PER_DAY_DEFAULT + 1);
});

await ta('单个通道超限只跳过它，别的照跑', async () => {
  const root = tmp();
  const day = todayLocal();
  fs.mkdirSync(path.join(root, 'memory'), { recursive: true });
  fs.writeFileSync(dayPath(root), JSON.stringify({ day, runs: 0, byProvider: { a: 2 }, lastAt: null }), 'utf8');
  const a = fake('a', 'OK');
  const b = fake('b', 'OK');
  const r = await signinAll(root, { providers: [a.p, b.p], maxPerDay: 2 });
  assert.equal(a.box.calls, 0, 'a 今天已经问过 2 次，这一轮不该再打');
  assert.equal(b.box.calls, 1, 'b 没问过，必须照跑');
  const ra = r.results.find((x) => x.provider === 'a');
  assert.equal(ra.state, 'ALREADY', '跳过的通道记 ALREADY，不记 FAIL（否则被算成新坏）');
  assert.ok(String(ra.report).includes('跳过'));
});

await ta('跨天自动重置（昨天问满不影响今天）', async () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, 'memory'), { recursive: true });
  fs.writeFileSync(dayPath(root), JSON.stringify({ day: '2000-01-01', runs: 99, byProvider: { a: 99 }, lastAt: null }), 'utf8');
  const a = fake('a', 'OK');
  const r = await signinAll(root, { providers: [a.p], maxPerDay: 3 });
  assert.equal(a.box.calls, 1, '换了日期就该重新问');
  assert.ok(!r.skipped);
  const st = readDay(root, todayLocal());
  assert.equal(st.runs, 1, '计数按新的一天从 1 开始');
  assert.equal(st.byProvider.a, 1);
});

// ── WorkBuddy 的 UI 签到（2026-12-05 打通）──────────────────────────────
// 这条通道的签到只能由客户端自己发（token 只在主进程，renderer 裸 fetch 恒 401），
// 所以 provider 必须去点「立即领取」。下面几条钉死的是「判据不许退化」：
// 判成功只能看 claimDay 变成今天，不能看按钮消失 —— 那张卡是轮播的一屏，翻页也会消失。
t('claimDay 日序数按北京时间算，20792 = 2026-12-05', async () => {
  const wb = await import('../signin/providers/workbuddy.mjs');
  assert.equal(wb.bjDayOrdinal(Date.parse('2026-11-25T04:00:00Z')), 20782, 'UTC 04:00 = BJ 12:00 仍算 11-25');
  assert.equal(wb.bjDayOrdinal(Date.parse('2026-12-05T04:00:00Z')), 20792, 'UTC 04:00 = BJ 12:00 算 12-05');
  assert.equal(wb.bjDayOrdinal(Date.parse('2026-12-04T17:00:00Z')), 20792, 'UTC 17:00 = BJ 次日 01:00，必须跨天');
});

t('源码守卫：UI 签到按 claimDay 判、点真鼠标、不靠按钮消失', async () => {
  const src = fs.readFileSync(new URL('../signin/providers/workbuddy.mjs', import.meta.url), 'utf8');
  assert.ok(src.includes("localStorage.getItem('pcfc.lastClaimBjDay')"), '判据必须是 claimDay');
  assert.ok(src.includes('Input.dispatchMouseEvent'), '必须真鼠标点，DOM .click() 对这颗按钮实测无效');
  assert.ok(src.includes("type: 'mousePressed'") && src.includes("type: 'mouseReleased'"), '按下与抬起都要发');
  assert.ok(src.includes('cdpClaimUi'), 'checkin 必须调用 UI 签到');
  assert.ok(src.includes('claimDay 没变成今天'), '点完没变要明说，不许报成功');
  assert.ok(src.includes("ATWO_WB_AUTOSTART !== '1'"), '自动拉起客户端必须显式开关，不能默认弹窗');
});

console.log('');
console.log((bad ? '✗ ' : '✓ ') + 'signin：' + (n - bad) + '/' + n + ' 通过');
process.exit(bad ? 1 : 0);