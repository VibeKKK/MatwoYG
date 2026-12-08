// 千问办公（Qwen Work CN）GUI 通道适配层：CDP 打字 + 从任务卡里取回答。
//
// 为什么单独写一层而不复用 doubao：
//   千问办公不是聊天窗，是「任务型 agent」——输入一句话会新建一条任务、任务名自动改写，
//   页面上显示「正在思考 / 任务已完成 N 秒」。2026-12-05 实测：一次「只回一句：收到」
//   耗时 13 秒，完成后正文出现「只回一句：收到 13:45 任务已完成 13 秒 收到」。
//   所以完成判据是「任务已完成」，不是「文本不再变化」（底部技能栏/权限提示一直在动）。
//
// 读取位置（实测 DOM）：每轮对话是两个 div.min-w-0.rounded-lg —— 第 1 个是提问，
//   第 2 个是回答。回答 = 最后一个 box 的 innerText；完成 = 出现「任务已完成」且 box>=2。
//
// 环境变量：
//   QWEN_PORT 调试端口，默认 9234（启动时必须带 --remote-debugging-port=9234）
//   QWEN_EXE  主程序路径（默认 2.3.4 安装位置）
//   QWEN_TIMEOUT_MS 单次任务超时，默认 300000
//   ORCH_QWEN_RESTART=0 禁止自动重启客户端（默认允许）
import { existsSync } from 'node:fs';
import { spawn, execSync } from 'node:child_process';
import { CDP, attachUrl } from '../lib/cdp.mjs';

const NAME = 'qwen';
export const QWEN_EXE = process.env.QWEN_EXE
  || 'D:\\code app\\ai code\\Qwen work\\QwenWorkCN\\2.3.4-26113001\\QwenWorkCN.exe';
const PORT = Number(process.env.QWEN_PORT || 9234);
const TIMEOUT_MS = Number(process.env.QWEN_TIMEOUT_MS || 300000);
// attachUrl 按 URL 子串匹配，标题「千问办公」不在 URL 里
const URL_PART = 'renderer/index.html';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function portAlive(ms = 900) {
  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), ms);
    const r = await fetch('http://127.0.0.1:' + PORT + '/json/version', { signal: ac.signal });
    clearTimeout(timer);
    return r.ok;
  } catch { return false; }
}

async function pageReady(ms = 1200) {
  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), ms);
    const list = await (await fetch('http://127.0.0.1:' + PORT + '/json/list', { signal: ac.signal })).json();
    clearTimeout(timer);
    const t = (Array.isArray(list) ? list : []).find((x) => x.type === 'page' && String(x.url || '').includes(URL_PART));
    if (!t || !t.webSocketDebuggerUrl) return false;
    const c = await new CDP(t.webSocketDebuggerUrl).connect();
    try {
      return String(await c.js("!!document.querySelector('[contenteditable=true]')")) === 'true';
    } finally { try { c.close(); } catch { } }
  } catch { return false; }
}

/**
 * 确保千问办公在调试端口上就绪；不在就带 --remote-debugging-port 重启。
 * 单实例 Electron：已经开着的实例不会再暴露端口，所以必须先 taskkill 再带参数起。
 */
export async function ensureQwen(opts = {}) {
  if (await portAlive(600)) return { ok: true, restarted: false, why: '端口已在' };
  if (process.env.ORCH_QWEN_RESTART === '0') {
    throw new Error('千问办公调试端口 ' + PORT + ' 没监听，且 ORCH_QWEN_RESTART=0 禁止自动重启');
  }
  const exe = opts.exe || QWEN_EXE;
  if (!existsSync(exe)) throw new Error('千问办公调试端口 ' + PORT + ' 没监听，且找不到客户端：' + exe);
  const say = typeof opts.onLog === 'function' ? opts.onLog : () => { };
  say('[qwen] 端口 ' + PORT + ' 没监听，带调试参数重启客户端…');
  try { execSync('taskkill /IM "QwenWorkCN.exe" /F /T', { stdio: 'ignore' }); } catch { }
  await sleep(1500);
  // 2026-12-07 实测：环境里全局设着 ELECTRON_RUN_AS_NODE=1，不剥掉的话 Electron 会把自己当 node 跑，
  // 直接报 `bad option: --remote-debugging-port=9234` 然后秒退 —— 端口永远等不到。
  // 同一个坑 agents/trae.mjs:44 早就写过，这里补上。
  const cleanEnv = { ...process.env, ELECTRON_RUN_AS_NODE: undefined, NODE_OPTIONS: undefined };
  const child = spawn(exe, ['--remote-debugging-port=' + PORT], { detached: true, stdio: 'ignore', windowsHide: false, env: cleanEnv });
  let spawnErr = null;
  child.on('error', (e) => { spawnErr = e; });   // 同 trae/doubao：不接住 'error' 会被 Node 当未捕获异常
  child.unref();
  const waitMs = Number(opts.waitMs || 60000);
  const t0 = Date.now();
  while (Date.now() - t0 < waitMs) {
    await sleep(1000);
    if (spawnErr) throw new Error('千问拉不起来：' + (spawnErr.code || spawnErr.message) + '（exe=' + exe + ' 不存在或不可执行）');
    if (!(await portAlive(700))) continue;
    if (await pageReady(700)) {
      const sec = Math.round((Date.now() - t0) / 100) / 10;
      say('[qwen] 已重启并就绪（' + sec + 's）');
      return { ok: true, restarted: true, why: '已重启并就绪（' + sec + 's）' };
    }
  }
  throw new Error('已尝试重启千问办公，' + Math.round(waitMs / 1000) + 's 内端口 ' + PORT + ' 仍未就绪');
}

async function connect() {
  await ensureQwen();
  return attachUrl(PORT, URL_PART);
}

// 快照：所有对话气泡的文本 + 正文长度
// 状态行 = 最后一个状态 span 的文本（「正在思考 / 正在理解需求 / 任务已完成 N 秒」）。
// 2026-12-05 实测：不能用整页 body 正则判「在跑」——千问办公把所有历史任务都留在同一视图里，
// 历史气泡里出现过「正在思考」字样（某次任务就是把含该正则的源码贴进去问的），
// 于是整页判据永远为 true，父审白等 140 秒被判「返回界面占位文案」。
const SNAP_JS = [
  '(() => {',
  '  const all = [...document.querySelectorAll("div.min-w-0.rounded-lg")];',
  '  const boxes = all.slice(-8).map((e) => (e.innerText || "").trim());',
  '  const spans = [...document.querySelectorAll("span")].filter((e) => e.children.length === 0);',
  '  const st = spans.map((e) => (e.textContent || "").trim()).filter((t) => t && t.length < 30 && /^(任务已完成|正在|已停止|添加到队列|思考中|生成中|失败)/.test(t));',
  '  return JSON.stringify({ boxes, status: st.length ? st[st.length - 1] : "" });',
  '})()',
].join('\n');

const RUNNING_RE = /(?:正在思考|正在准备|正在执行|正在生成|执行中|添加到队列)/;
const FAIL_RE = /任务失败|无法完成|已停止/;
const DONE_RE = /任务已完成/;

/**
 * 发一条任务并等它完成。
 * 返回 orchestra 约定字段：{ ok, agent, addedText, text, raw, ms, elapsedMs, outputChars }
 */
export async function ask(prompt, { timeoutMs = TIMEOUT_MS, settleMs = 2500, model = null, onLog = null } = {}) {
  const say = typeof onLog === 'function' ? onLog : () => { };
  const t0 = Date.now();
  const c = await connect();
  try {
    let base = JSON.parse(await c.js(SNAP_JS));
    // 发送前等页面安静：上一轮还在跑时取基线，会把上一条答案当成本次结果
    {
      let quiet = 0;
      const deadline = Date.now() + 12000;
      while (Date.now() < deadline && quiet < 3) {
        await sleep(700);
        const s = JSON.parse(await c.js(SNAP_JS, 60000));
        if (s.boxes.join('|') === base.boxes.join('|')) quiet++;
        else { quiet = 0; base = s; }
      }
    }
    const norm = (s) => String(s || '').replace(/\s+/g, '');
    const focusAndType = async () => {
      const ok = await c.js('(() => { const e = document.querySelector("[contenteditable=true]"); if (!e) return false; e.focus(); return true; })()');
      if (!ok) throw new Error('界面已变：找不到千问办公输入框 [contenteditable=true]');
      await c.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2, commands: ['selectAll'] });
      await c.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 });
      await sleep(150);
      // 30KB 级提示词一次性 insertText 很慢但不该分块：2026-12-05 实测一次性写入 30096 字符
      // 耗时 136s（成功、内容逐字正确），而按 4000 字符分 8 块写会把页面拖死（Runtime.evaluate 超时、
      // 渲染进程 1GB/753s CPU），所以给它一个按长度伸缩的长超时，一次写完。
      const insertTimeout = Math.max(180000, Math.ceil(prompt.length * 8));
      await c.call('Input.insertText', { text: prompt }, insertTimeout);
      await sleep(400);
      return String(await c.js('(() => { const e = document.querySelector("[contenteditable=true]"); return e ? e.innerText : ""; })()', 60000));
    };
    const composerLen = async () => Number(await c.js('(() => { const e = document.querySelector("[contenteditable=true]"); return e ? e.innerText.length : -1; })()', 60000));
    const sendEnter = async () => {
      await c.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', text: '\r', unmodifiedText: '\r', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
      await c.call('Input.dispatchKeyEvent', { type: 'char', key: 'Enter', code: 'Enter', text: '\r', unmodifiedText: '\r', windowsVirtualKeyCode: 13 });
      await c.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
    };
    const np = norm(prompt);
    let typed = '';
    for (let i = 0; i < 3; i++) {
      const inBox = await focusAndType();
      const nb = norm(inBox);
      if (nb === np || (nb.includes(np.slice(-40)) && nb.length <= Math.ceil(np.length * 1.05))) { typed = nb; break; }
    }
    if (!typed) throw new Error('输入框内容与预期不符（残留未清掉）');

    // 长提示词（父审 19KB 级）insertText 之后 App 的受控状态还没提交，
    // 立刻按 Enter 会被吞掉、整段提示词静静躺在输入框里 —— 2026-12-05 实测：
    // fanout 父审因此白等 140 秒后被判「返回界面占位文案」，换人重判。
    // 所以发送要「验」：等文本真落进 DOM → 发 → 看输入框有没有清空 → 没清空再发。
    const statusBefore = String(JSON.parse(await c.js(SNAP_JS, 60000)).status || '');
    const want = Math.ceil(np.length * 0.9);
    let sent = false;
    for (let attempt = 0; attempt < 3 && !sent; attempt++) {
      const tWait = Date.now() + 4000;
      while (Date.now() < tWait) {
        const raw = String(await c.js('(() => { const e = document.querySelector("[contenteditable=true]"); return e ? e.innerText : ""; })()'));
        if (norm(raw).length >= want) break;
        await sleep(200);
      }
      await sleep(attempt === 0 ? 250 : 100);
      await sendEnter();
      const tClear = Date.now() + 3000;
      while (Date.now() < tClear) {
        if ((await composerLen()) <= 0) { sent = true; break; }
        await sleep(200);
      }
      if (!sent) say('[qwen] 第 ' + (attempt + 1) + ' 次发送没清空输入框，重试');
    }
    if (!sent) throw new Error('输入框没清空，任务没发出去（' + prompt.length + ' 字符仍在输入框）');

    // 取答案的锚点不是「最后一个气泡」，而是「提问气泡的下一个气泡」：
    // 2026-12-05 实测第一个版本用最后一个气泡，把新任务的提问气泡（带 13:48 时间戳）
    // 当成了答案交卷（正文里残留上一条的「任务已完成 13 秒」骗过了完成判据）。
    const head = (x) => norm(x).slice(0, 24);
    // 占位气泡：答案还没生成时气泡里是「…」「思考中」这类字。
    // 2026-12-05 实测：抢在上一轮「任务已完成」状态消失前判断，会把一个「…」当答案交卷，
    // 父审因此被判「返回界面占位文案（）」→ 换人重判，整轮白等 146 秒。
    const PLACEHOLDER_RE = /^(?:\.{2,}|…|思考中|正在思考|正在生成|生成中|Thinking|Analyzing)$/i;
    let lastText = '';
    let stable = 0;
    let sawRunning = false;
    let sawDone = false;
    let sawNewStatus = false;
    let failed = false;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await sleep(1200);
      const s = JSON.parse(await c.js(SNAP_JS, 60000));
      const boxes = s.boxes.filter(Boolean);
      const status = String(s.status || '');
      if (FAIL_RE.test(status)) { failed = true; break; }
      const running = RUNNING_RE.test(status);
      if (running) sawRunning = true;
      if (status && status !== statusBefore) sawNewStatus = true;
      if (DONE_RE.test(status)) sawDone = true;
      let at = -1;
      // 提问气泡的文本 = 提问 + 换行 + 时间戳，所以判定用「气泡以提问开头」而不是相等
      for (let i = boxes.length - 1; i >= 0; i--) { if (head(boxes[i]) && head(boxes[i]).startsWith(head(prompt))) { at = i; break; } }
      if (at < 0) { stable = 0; continue; }
      const ans = boxes[at + 1];
      if (!ans || running || PLACEHOLDER_RE.test(ans)) { stable = 0; continue; }
      if (ans === lastText) stable++; else { lastText = ans; stable = 0; }
      const settled = stable >= Math.ceil(settleMs / 1200);
      // 完成必须「这一轮真的开始了」再停：看到过运行态，或状态行已经换成本轮的新状态。
      // 只靠「页面说已完成」会被上一轮的状态骗到（那时本轮任务还在排队）。
      if (settled && (sawRunning || sawNewStatus)) break;
    }
    const ms = Date.now() - t0;
    if (failed) {
      return { ok: false, agent: NAME, err: '千问办公报任务失败', ms, elapsedMs: ms };
    }
    if (!lastText) throw new Error('等了 ' + Math.round(ms / 1000) + ' 秒没拿到回答');
    return {
      ok: true,
      agent: NAME,
      addedText: lastText,
      text: lastText,
      raw: lastText,
      ms,
      elapsedMs: ms,
      outputChars: lastText.length,
      model: model || null,
    };
  } finally { try { c.close(); } catch { } }
}

export const askQwen = ask;

/** 探活：端口在 + 输入框在。不重启（探活不该动用户窗口）。 */
export async function probeQwen() {
  if (!existsSync(QWEN_EXE)) return { available: false, why: '客户端不存在：' + QWEN_EXE };
  if (!(await portAlive(500))) return { available: false, why: '调试端口 ' + PORT + ' 没监听（客户端没带 --remote-debugging-port 起）' };
  if (!(await pageReady(700))) return { available: false, why: '端口在，但页面/输入框没就绪' };
  return { available: true, why: '端口 ' + PORT + ' 与输入框都在', port: PORT };
}
