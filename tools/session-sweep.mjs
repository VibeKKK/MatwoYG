// GUI 客户端会话清扫：把派活留下的临时会话删掉。
// 用法：node tools/session-sweep.mjs trae [--dry] [--keep 正则]
//       node tools/session-sweep.mjs workbuddy|doubao [--dry] [--keep 正则]
// 2026-12-04：Trae 新版把右键菜单换成了行内「…」（data-testid=chat-icon-more），
// 点开后才渲染 session-delete-action；右键已经不会出菜单了。
import { attachUrl } from '../lib/cdp.mjs';
import { execFileSync } from 'node:child_process';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const argv = process.argv.slice(2);
const who = argv[0];
const DRY = argv.includes('--dry');
const ki = argv.indexOf('--keep');
const KEEP = ki >= 0 ? new RegExp(argv[ki + 1]) : null;

const ROWS_JS = "[...document.querySelectorAll('div.task-list-row-wrapper')].map((e,i)=>{const r=e.getBoundingClientRect();return {i,t:e.textContent.trim().replace(/\\s+/g,' ').slice(0,44),x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})";

async function click(c, x, y) {
  await c.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
  await sleep(250);
  await c.call('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await c.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  await sleep(350);
}

async function esc(c) {
  for (let i = 0; i < 2; i++) {
    await c.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await c.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await sleep(200);
  }
}

async function trae() {
  const port = Number(process.env.ORCH_TRAE_PORT || 9222);
  const c = await attachUrl(port, 'solo-lite');
  // 先清掉上一轮可能残留的菜单 / 确认框，否则点「…」会被遮罩吃掉。
  for (let i = 0; i < 2; i++) {
    await c.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await c.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await sleep(300);
  }
  const before = await c.js(ROWS_JS);
  console.log('会话数 =', before.length);
  if (DRY) { for (const r of before) console.log('  [dry]', r.i, r.t); c.close(); return; }
  let done = 0;
  let fails = 0;
  const skip = new Set();
  for (let n = 0; n < 60; n++) {
    const rows = await c.js(ROWS_JS);
    if (!rows.length) break;
    const t = rows.find((r) => !(KEEP && KEEP.test(r.t)) && !skip.has(r.i + ':' + r.t));
    if (!t) { console.log('剩下的都命中 --keep'); break; }
    // 2026-12-04 实测：真鼠标点「…」会被侧栏的 sash 盖住（elementFromPoint 命中的是 solo-lite-sash），
    // 只有 DOM .click() 能点开。坐标点击看起来成功、其实什么也没发生 —— 这就是「点了没反应」的真相。
    const openMenu = (idx) => '(()=>{const row=document.querySelectorAll(\'div.task-list-row-wrapper\')[' + idx + '];if(!row)return \'no-row\';const m=row.querySelector(\'[data-testid="chat-icon-more"]\');if(!m)return \'no-more\';m.click();return \'clicked\'})()';
    const probe = () => c.js("document.querySelector('[data-testid=\"session-delete-action\"]')?'open':'closed'");
    if ((await probe()) === 'open') { await esc(c); }
    let opened = false;
    for (let attempt = 0; attempt < 3 && !opened; attempt++) {
      const r = await c.js(openMenu(t.i));
      await sleep(700);
      if ((await probe()) === 'open') { opened = true; break; }
      if (r !== 'clicked') break;
      await sleep(400);
    }
    if (!opened) { console.log('  ✗ 行内菜单点不开（3 次）→ 停'); break; }
    const hit = await c.js("(()=>{const el=document.querySelector('[data-testid=\"session-delete-action\"]');if(!el)return 'not-found';el.click();return 'clicked'})()");
    if (hit !== 'clicked') { console.log('  ✗ 删除菜单项没出现 → 停'); break; }
    await sleep(700);
    // 确认框里的「删除」按钮（2026-12-04 实测：button-eTMLAq errorstrong 那颗，
    // 全局扫按钮会先撞到侧栏的「加载更多 / 取消」，必须限定在 dialog 容器内）。
    let conf = 'no-confirm';
    for (let k = 0; k < 15; k++) {
      await sleep(200);
      const r = await c.js("(()=>{const d=document.querySelector('[class*=dialog-]')||document.querySelector('[role=dialog]');if(!d)return 'no-dialog';const el=[...d.querySelectorAll('button')].find(e=>(e.textContent||'').trim()==='删除');if(!el)return 'no-btn';const rc=el.getBoundingClientRect();return JSON.stringify({x:Math.round(rc.x+rc.width/2),y:Math.round(rc.y+rc.height/2)})})()");
      if (r.startsWith('{')) { conf = 'ready'; globalThis.__conf = JSON.parse(r); break; }
    }
    if (conf === 'ready') { const p = globalThis.__conf; await click(c, p.x, p.y); }
    await sleep(1500);
    // 不能比条数：Trae 删掉当前会话后会立刻补一个空会话，条数永远不变。
    // 只能比「同标题出现次数」有没有减少。
    const after = await c.js(ROWS_JS);
    const cnt = (list, title) => list.filter((r) => r.t === t.t).length;
    if (cnt(after, t.t) < cnt(rows, t.t)) { done++; fails = 0; console.log('  ✓', t.t, '（剩', after.length, '条）'); }
    else {
      fails++;
      skip.add(t.i + ':' + t.t);
      console.log('  · 「' + t.t + '」没删掉（', conf, '），换下一行');
      if (fails >= 6) { console.log('  ✗ 连续 6 次没删掉 → 停'); break; }
    }
  }
  const left = await c.js(ROWS_JS);
  console.log('共删', done, '条，剩', left.length, '条：', left.map((r) => r.t).join(' / '));
  c.close();
}

async function doubao() {
  const port = Number(process.env.ORCH_DB_PORT || 9232);
  const c = await attachUrl(port, 'doubao-chat');
  // 侧栏是 Tailwind 类名，不能靠 [class*=conversation] 猜；靠 href 定位行最稳。
  // 导航项 /chat/workbench|cron-jobs|skills|drive 不是会话，必须滤掉。
  const LIST_JS = String.raw`(()=>{const nav=['workbench','cron-jobs','skills','drive'];return JSON.stringify([...document.querySelectorAll('a[href*="/chat/"]')].filter(a=>!nav.some(n=>(a.getAttribute('href')||'').includes(n))).map(a=>{const r=a.getBoundingClientRect();return {href:a.getAttribute('href'),t:((a.querySelector('span')||a).textContent||'').trim().replace(/\s+/g,' ').slice(0,44),y:Math.round(r.y),cy:Math.round(r.y+r.height/2)}}))})()`;
  const list = async () => JSON.parse(await c.js(LIST_JS));
  const before = await list();
  console.log('会话数 =', before.length);
  if (DRY) { for (const r of before) console.log('  [dry]', r.href, r.t); c.close(); return; }
  let done = 0, fails = 0;
  const skip = new Set();
  for (let n = 0; n < 80; n++) {
    const chats = await list();
    const t = chats.find((r) => !(KEEP && KEEP.test(r.t)) && !skip.has(r.href));
    if (!t) { console.log('剩下的都命中 --keep'); break; }
    // 行内两颗 20x20 按钮：第一颗是「归档对话」(conversation-list-v2-item-hide)，第二颗是「更多」(chat_list_item_more_button)。
    // 必须真鼠标 hover 行（DOM mouseover 不行，CSS :hover 不生效，按钮不渲染出来）。
    await c.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 140, y: t.cy, button: 'none' });
    await sleep(800);
    const more = await c.js("(()=>{const nav=['workbench','cron-jobs','skills','drive'];const a=[...document.querySelectorAll('a[href*=\"/chat/\"]')].find(x=>x.getAttribute('href')==='" + t.href + "');if(!a)return 'no-row';const b=a.closest('div').querySelector('[data-testid=chat_list_item_more_button]');if(!b)return 'no-more';const r=b.getBoundingClientRect();return JSON.stringify({x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)})})()");
    if (!more.startsWith('{')) { fails++; skip.add(t.href); console.log('  · 「' + t.t + '」找不到更多按钮（' + more + '），换下一行'); if (fails >= 6) break; continue; }
    const m = JSON.parse(more);
    await click(c, m.x, m.y);
    await sleep(900);
    const cands = JSON.parse(await c.js("(()=>{const out=[];for(const e of document.querySelectorAll('div,span,li,button')){if((e.textContent||'').trim()!=='删除')continue;const r=e.getBoundingClientRect();if(r.width<14||r.height<10)continue;out.push({x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2),w:Math.round(r.width)})}out.sort((a,b)=>a.w-b.w);return JSON.stringify(out.slice(0,4))})()"));
    if (!cands.length) { fails++; skip.add(t.href); console.log('  · 「' + t.t + '」菜单里没有删除项，换下一行'); if (fails >= 6) break; continue; }
    await click(c, cands[0].x, cands[0].y);
    await sleep(1600);
    // 二次确认：弹层里的「删除」（2026-12-05 实测 取消@左侧、删除@右侧，两颗都在 [role=button]/button 之外也可能）
    const conf = await c.js("(()=>{const out=[];for(const e of document.querySelectorAll('button,[role=button]')){if((e.textContent||'').trim()!=='删除')continue;const r=e.getBoundingClientRect();if(r.width<20||r.height<12)continue;out.push({x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)})}return JSON.stringify(out)})()");
    const cb = JSON.parse(conf);
    if (cb.length) { await click(c, cb[cb.length - 1].x, cb[cb.length - 1].y); await sleep(1800); }
    const after = await list();
    if (after.length < chats.length) { done++; fails = 0; console.log('  ✓', t.t, '（剩', after.length, '条）'); }
    else { fails++; skip.add(t.href); console.log('  · 「' + t.t + '」没删掉（确认按钮', cb.length, '颗），换下一行'); if (fails >= 6) { console.log('  ✗ 连续 6 次没删掉 → 停'); break; } }
  }
  const left = await list();
  console.log('共删', done, '条，剩', left.length, '条');
  c.close();
}

async function workbuddy() {
  const out = execFileSync(process.execPath, ['tools/wb-clean.mjs', '--list'], { encoding: 'utf8' });
  const ids = [];
  for (const line of out.split('\n')) {
    const m = line.match(/^\s*(\d+)\s+\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}\s+(active|completed|terminated|DELETED)\s+(.+?)\s{2,}/);
    if (!m) continue;
    if (m[2] === 'DELETED') continue;
    const title = m[3].trim();
    if (KEEP && KEEP.test(title)) continue;
    ids.push({ id: Number(m[1]), title });
  }
  console.log('待软删', ids.length, '条');
  for (const x of ids) {
    if (DRY) { console.log('  [dry]', x.id, x.title); continue; }
    execFileSync(process.execPath, ['tools/wb-clean.mjs', '--soft', String(x.id), '--yes'], { encoding: 'utf8' });
    console.log('  ✓', x.id, x.title);
  }
}

if (who === 'trae') await trae();
else if (who === 'workbuddy') await workbuddy();
else if (who === 'doubao') await doubao();
else { console.log('用法：node tools/session-sweep.mjs trae|workbuddy|doubao [--dry] [--keep 正则]'); process.exit(2); }