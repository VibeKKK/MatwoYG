// owta/lib/evolve.mjs —— 进化，不是内卷。
//
// 判定一个系统在进化还是在原地打转，只看两个数：
//   fitness 上升  —— 每一代比上一代强（产物确实变好）
//   diverge 不塌  —— 大家没有塌缩成同一个模子（还在分头试不同的路）
// 只升不分化 = 训化；只分化不升 = 无意义的内卷。两个同时成立才算进化。
//
// 分数不是评审给的：世界跑 demand.judge 指定的命令，拿通过用例数当分数。
// 这是三元第一次真正合上 —— OWTA 变异，atwo 那把不肯说谎的尺子判分。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { archiveArtifact, writeChronicle } from './chronicle.mjs';
import * as COST from './cost.mjs';
import * as EXP from './expbank.mjs';
import * as FACT from './factory.mjs';
import { judgeGradient } from './gradient.mjs';

export const DEMAND_FILE = 'demand.json';

export function loadDemand(root) {
  // 也接受直接给文件路径：同一个目录下想放 demand.json 与 demand-blind.json 两份对照
  const f = /\.json$/i.test(String(root)) ? String(root) : path.join(root, DEMAND_FILE);
  if (!fs.existsSync(f)) throw new Error('这个世界没有需求：缺 ' + DEMAND_FILE);
  const d = JSON.parse(fs.readFileSync(f, 'utf8'));
  if (!d.task) throw new Error('demand.json 缺 task（要进化的东西是什么）');
  if (!d.judge || !d.judge.cmd) throw new Error('demand.json 缺 judge.cmd（谁来判分）');
  if (typeof d.baseline !== 'number') throw new Error('demand.json 缺 baseline（用户的最低要求）');
  // baseline 允许两种写法：「通过用例数」(9) 或「比例」(1.0)。
  // 2026-11-19 真 bug：metrics 题写了 baseline=9，而 score 是 0..1 比例 → `1 >= 9` 永远 false，
  // 明明第 3 代就爬到满分，却被报成 beat=false / collapsed=true —— 尺子单位不一致，结论全反。
  const cases = Number(d.judge && d.judge.cases) || 0;
  if (d.baseline > 1 && cases > 0) { d.baselineRaw = d.baseline; d.baseline = d.baseline / cases; }
  d.__dir = path.dirname(f); // judge.cmd 里的相对路径按需求文件所在目录解析
  return d;
}

/**
 * 判分：把产物写进隔离目录，跑 demand.judge.cmd。
 * 命令必须在 stdout 打一个 JSON：{"passed":n,"total":m} —— 拿不到就是 0 分，不许猜。
 */
// 判分缓存：同一份产物、同一把尺子（judge 指纹相同），第二次就是同一个数。
// 为什么值得缓存：回魂、交叉、同一份文本被两个 id 拿去判，这些都白跑一遍 judge。
// 缓存键必须包含 judge 指纹 —— 尺子换了，旧分数立刻作废，这是缓存与作弊的分界。
function cacheKey(demand, text) {
  let fp = demand.__fp;
  if (!fp) { try { fp = EXP.fingerprint(demand.__dir || '.', demand); } catch { fp = 'nofp'; } demand.__fp = fp; }
  return fp + ':' + crypto.createHash('sha256').update(String(text == null ? '' : text)).digest('hex').slice(0, 20);
}

function cacheFile(root) { return path.join(path.resolve((root || '.')), '.arena', 'score-cache.json'); }

function cacheGet(root, key) {
  try {
    const f = cacheFile(root);
    if (!fs.existsSync(f)) return null;
    const all = JSON.parse(fs.readFileSync(f, 'utf8'));
    const r = all[key];
    return r && typeof r.score === 'number' ? r : null;
  } catch { return null; }
}

function cachePut(root, key, val) {
  try {
    const f = cacheFile(root);
    let all = {};
    if (fs.existsSync(f)) { try { all = JSON.parse(fs.readFileSync(f, 'utf8')) || {}; } catch { all = {}; } }
    all[key] = val;
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify(all), 'utf8');
  } catch { /* 缓存写不进去不该让判分失败 */ }
}

export function scoreOf(root, demand, text, tag) {
  const key = cacheKey(demand, text);
  const hit = demand.__noCache ? null : cacheGet(root, key);
  if (hit) return { ...hit, failNames: Array.isArray(hit.failNames) ? hit.failNames : [], cached: true, file: hit.file };
  const r = scoreOfRaw(root, demand, text, tag);
  // 只缓存「真判过」的结果：judge 超时/输出读不通这类，下一轮情况可能变了，别固化。
  // 失败用例名也要进缓存 —— 不然第二次跑同一份产物，模型就看不见病灶了（2026-11-20 踩）。
  if (!r.error) cachePut(root, key, { score: r.score, passed: r.passed, total: r.total, detail: r.detail || null, failNames: Array.isArray(r.failNames) ? r.failNames : [], file: r.file });
  return r;
}

export function scoreOfRaw(root, demand, text, tag) {
  // 产物目录必须绝对：cwd 会被切成 demand 目录，相对路径会叠成 owta/demo/owta/demo
  const base = path.resolve(demand.__dir || root);
  const dir = path.join(base, '.arena', 'run-' + (tag || String(Date.now())));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, demand.judge.file || 'artifact.mjs');
  // judge.file 允许是子路径（淘汰赛要按真实仓库结构摆：lib/metrics.mjs），所以建的是它自己的父目录
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, String(text == null ? '' : text), 'utf8');
  // 路径里有空格（D:\\ai project\\...），不加引号会被 shell 切成两半，judge 只拿到 D:\\ai
  const cmd = String(demand.judge.cmd).replace(/\{file\}/g, '"' + file + '"').replace(/\{dir\}/g, '"' + dir + '"');
  const r = spawnSync(cmd, { shell: true, cwd: demand.__dir || dir, encoding: 'utf8', timeout: demand.judge.timeoutMs || 60000 });
  const out = String(r.stdout || '') + String(r.stderr || '');
  if (r.signal || (r.error && /ETIMEDOUT|timed out/i.test(String(r.error.message || '')))) {
    return { score: 0, passed: 0, total: demand.judge.cases || 1, file, cmd, error: 'judge 超时被杀（' + (r.signal || 'timeout') + '）：产物没在预算内算完，按 0 分算' };
  }
  // 判官输出可能带嵌套（fail 数组、detail 对象），用扁平正则抓 {"passed":…} 会抓空 → 全判 0 分
  // （2026-11-23 踩：判官给出 6/14，进化为却记 0）。改成从尾部找第一行可解析且带数字 passed 的 JSON。
  let j = null;
  const outLines = out.split(String.fromCharCode(10));
  for (let i = outLines.length - 1; i >= 0; i--) {
    const line = outLines[i].trim();
    if (!line.startsWith('{') || line.indexOf('"passed"') < 0) continue;
    try {
      const cand = JSON.parse(line);
      if (cand && typeof cand.passed !== 'undefined') { j = cand; break; }
    } catch {}
  }
  if (!j) {
    return { score: 0, passed: 0, total: demand.judge.cases || 1, file, cmd, error: 'judge 没有给出 {"passed","total"}：' + out.slice(-200) };
  }
  const total = Number(j.total) || 1;
  const passed = Number(j.passed) || 0;
  // 判官现在会给出「哪一例挂了」（fail 数组，含 __crash__ 的消息）。
  // 以前只取 passed/total，等于把「你错在哪」收下就扔掉 —— 模型只看得见分数，看不见病灶。
  const failNames = Array.isArray(j.fail) ? j.fail.map(String).slice(0, 12) : [];
  return { score: Math.round((passed / total) * 1000) / 1000, passed, total, file, cmd, detail: j.detail || null, failNames };
}

// ── 并发判分（2026-12-01）────────────────────────────────────────────────
// judge 是独立子进程：串行跑 4 个个体，墙钟就是 4 份耗时相加，中间 CPU 全在等。
// scoreOfAsync 是 scoreOf 的异步孪生：超时、shell、cwd、输出解析逐项照抄 scoreOfRaw，
// 返回形状一个字段都不许多也一个都不许少 —— 主循环按字段写回 ind.score / failNames，
// 少一个字段不会报错，只会安静地写成 undefined（这比抛错难查得多）。
export function scoreOfAsync(root, demand, text, tag) {
  const key = cacheKey(demand, text);
  const hit = demand.__noCache ? null : cacheGet(root, key);
  if (hit) return Promise.resolve({ ...hit, failNames: Array.isArray(hit.failNames) ? hit.failNames : [], cached: true, file: hit.file });

  // 产物目录必须绝对：cwd 会被切成 demand 目录，相对路径会叠成 owta/demo/owta/demo
  const base = path.resolve(demand.__dir || root);
  const dir = path.join(base, '.arena', 'run-' + (tag || String(Date.now())));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, demand.judge.file || 'artifact.mjs');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, String(text == null ? '' : text), 'utf8');
  // 路径里有空格（D:\ai project\...），不加引号会被 shell 切成两半
  const cmd = String(demand.judge.cmd).replace(/\{file\}/g, '"' + file + '"').replace(/\{dir\}/g, '"' + dir + '"');

  return new Promise((resolve) => {
    let out = '';
    let settled = false;
    let drain = null;
    let spawnErr = null;
    let killedBy = null;

    // 落定：判分结果只有三种形状，全部与 scoreOfRaw 逐字一致（含失败给的东西）
    const finish = (signal) => {
      if (settled) return;
      settled = true;
      if (drain) { clearTimeout(drain); drain = null; }
      if (signal || (spawnErr && /ETIMEDOUT|timed out/i.test(String(spawnErr.message || '')))) {
        resolve({ score: 0, passed: 0, total: demand.judge.cases || 1, file, cmd, error: 'judge 超时被杀（' + (signal || 'timeout') + '）：产物没在预算内算完，按 0 分算' });
        return;
      }
      let j = null;
      const outLines = out.split(String.fromCharCode(10));
      for (let i = outLines.length - 1; i >= 0; i--) {
        const line = outLines[i].trim();
        if (!line.startsWith('{') || line.indexOf('"passed"') < 0) continue;
        try {
          const cand = JSON.parse(line);
          if (cand && typeof cand.passed !== 'undefined') { j = cand; break; }
        } catch {}
      }
      if (!j) {
        resolve({ score: 0, passed: 0, total: demand.judge.cases || 1, file, cmd, error: 'judge 没有给出 {"passed","total"}：' + out.slice(-200) });
        return;
      }
      const total = Number(j.total) || 1;
      const passed = Number(j.passed) || 0;
      const failNames = Array.isArray(j.fail) ? j.fail.map(String).slice(0, 12) : [];
      resolve({ score: Math.round((passed / total) * 1000) / 1000, passed, total, file, cmd, detail: j.detail || null, failNames });
    };

    // Windows 上 shell:true 超时只杀 cmd.exe，孙进程还攥着继承来的管道句柄 ——
    // 'close' 可能永远不来（实测 400ms 超时后 60s 不触发，Promise 直接挂死）。
    // 所以以 'exit' 为准，再给一小段抽水时间把迟到的 stdout 收进来；'close' 先到就立即落定。
    const settleAfterExit = () => {
      if (settled || drain) return;
      drain = setTimeout(() => { drain = null; finish(killedBy); }, EXIT_DRAIN_MS);
      if (drain.unref) drain.unref();
    };

    let child = null;
    try {
      child = spawn(cmd, { shell: true, cwd: demand.__dir || dir, timeout: demand.judge.timeoutMs || 60000, killSignal: 'SIGTERM' });
    } catch (e) {
      spawnErr = e;
      finish(null);
      return;
    }
    if (child.stdout) child.stdout.on('data', (b) => { out += String(b); });
    if (child.stderr) child.stderr.on('data', (b) => { out += String(b); });
    child.on('error', (e) => {
      spawnErr = e;
      // 起不来的进程不会有 exit/close（比如 cwd 不存在）：立刻按「没给出 JSON」收尾
      if (!child.pid) finish(null); else settleAfterExit();
    });
    child.on('exit', (code, signal) => { killedBy = signal || null; settleAfterExit(); });
    child.on('close', (code, signal) => { killedBy = signal || null; finish(signal || null); });
  });
}

// 'exit' 之后等多久再落定：只用来收尾管道里最后几个字节，不是给 judge 续命。
const EXIT_DRAIN_MS = 120;

// 判分池上限：judge 自己还要起 node，路数再高就是几个进程抢同一批核心，单个体反而更慢。
export const SCORE_CONCURRENCY = 4;

/**
 * 全族并发判分。返回数组与 list 一一对应 —— 顺序就是传进来的顺序，
 * 调用方按原序写回，绝不会把 A 的分数记到 B 头上。
 * 池子只有限流作用，不引任何第三方库。
 */
export async function scoreAll(root, demand, list, tagOf, limit) {
  const out = new Array(list.length);
  const width = Math.max(1, Math.min(Number(limit) || SCORE_CONCURRENCY, list.length));
  let cursor = 0;
  const lane = async () => {
    for (;;) {
      const i = cursor;
      cursor += 1;
      if (i >= list.length) return;
      out[i] = await scoreOfAsync(root, demand, list[i].text, tagOf(list[i], i));
    }
  };
  const lanes = [];
  for (let k = 0; k < width; k += 1) lanes.push(lane());
  await Promise.all(lanes);
  return out;
}

// 2026-11-30：子代性情必须抖，不许原样继承。
// 原来 `genes: parent.genes` 一路照抄，pop 个孩子拿到的是**同一副眼睛**看同一个问题；
// 全族 0 分时更糟 —— 回魂路径只留 1 个父代，所有孩子连父代都同一个人。
// 实测分化长期 0.174（<0.4 就是塌缩），一代满分之后就再也走不出别的路。
// 抖动必须可复算：种子是「父代 id | 第几个孩子」，同输入同输出，不引随机源。
const GENE_KEYS = ['aggression', 'caution', 'curiosity', 'loyalty', 'greed', 'patience'];
export function driftGenes(genes, salt, i, amount) {
  if (!genes || typeof genes !== 'object') return genes;
  const a = Number.isFinite(amount) ? amount : 0.12;
  const h = crypto.createHash('sha256').update(String(salt == null ? '' : salt) + '|' + String(i)).digest();
  const out = {};
  for (let k = 0; k < GENE_KEYS.length; k += 1) {
    const key = GENE_KEYS[k];
    const base = Number(genes[key]);
    if (!Number.isFinite(base)) { out[key] = genes[key]; continue; }
    const jitter = ((h[k * 2] / 255) * 2 - 1) * a;
    // 夹在 0..1 之间：性情是概率不是标量，越界会让 land 的攻击力公式算出负值。
    out[key] = Math.round(Math.max(0, Math.min(1, base + jitter)) * 1000) / 1000;
  }
  return out;
}

// 性情要翻成动作，不然模型看见「aggression=0.8」只会演一个莽夫。
// 取最高的两项生效：六个数字同时下指令等于没下指令（互相打架时模型挑最省力的那条）。
const GENE_ORDERS = {
  aggression: '别修修补补：该推翻的部分直接重写，宁可大改一次也不要在坏结构上打补丁。',
  caution: '只改最小的一处；改完先在脑子里过一遍，会不会弄坏已经通过的那些用例。',
  curiosity: '换一条父代完全没走过的思路，哪怕它看起来更笨 —— 照抄父代的方案等于这一代白活。',
  loyalty: '尽量保住父代的结构和已经对的部分，只补它缺的那块。',
  greed: '一次多改几处、追求一步到位，别怕改动面大。',
  patience: '盯住最难的那一条失败用例把它啃下来，其它的先不动。',
};
export function geneOrders(genes) {
  if (!genes || typeof genes !== 'object') return [];
  return GENE_KEYS
    .map((k) => ({ k, v: Number(genes[k]) }))
    .filter((x) => Number.isFinite(x.v))
    .sort((a, b) => b.v - a.v)
    .slice(0, 2)
    .map((x) => ({ key: x.k, order: GENE_ORDERS[x.k] }));
}

// 性格决定「怎么下手」，角度决定「从哪下手」。两件事正交，都要给。
// 只给性情时实测文本分化只有 0.14~0.25（阈值 0.4），因为两个孩子的 prompt 差异只是
// 两句语气不同 —— 模型照旧写同一个方案。角度是结构性的：它换的是搜索空间里的位置。
export const ANGLES = [
  '照着「上次挂掉的用例」逐条修，一条一条来，不碰没挂的部分。',
  '先不看父代：按需求自己从零想一遍这东西该长什么样，再决定是替换它还是补它。',
  '找出父代里最根本的那个错误结构，把那块推翻重写 —— 不是打补丁，是换掉它。',
  '用最小的改动先让一条挂掉的用例过；过了再说下一条，别一次全改。',
];

/** 变异：拿父代产物 + 它错在哪（失败用例），给出下一代。真的改，不是重写。 */
export function buildMutatePrompt(demand, parentText, feedback, genes, tried, angle) {
  const lines = [];
  lines.push('你在参与一次进化。你不是从头写，你是改一份已经存在的东西。');
  lines.push('');
  lines.push('## 要满足的需求');
  lines.push(demand.task);
  lines.push('');
  // 2026-11-19 实测：只给「测试名」当反馈，8B 会回 [{"from":"return 0;","to":"return 0.0;"}] 这种空转 ——
  // 它不是在偷懒，是**看不见规格**：需求是文字，期望行为在测试代码里。世界不喂，它只能猜。
  // 通道自己的能力决定这件事重不重要：codebuddy 有 Read 能自己去翻，8B 没有工具，必须靠世界摆到面前。
  if (Array.isArray(demand && demand.context)) {
    for (const rel of demand.context.slice(0, 6)) {
      try {
        const p = path.join(demand.__dir || '.', String(rel));
        const body = fs.readFileSync(p, 'utf8').slice(0, 12000);
        lines.push('## 规格：' + rel + '（这是判定你的东西，逐条读）');
        lines.push(body);
        lines.push('');
      } catch { /* 读不到就不摆，别让它以为有 */ }
    }
  }
  lines.push('## 父代产物（这是你的起点，不是参考）');
  lines.push(String(parentText || '').slice(0, 3000));
  lines.push('');
  lines.push('## 父代错在哪（世界真实跑出来的结果）');
  // feedback 现在是 {summary, failNames}；老调用方传字符串也照旧认（向后兼容，避免改一处崩一片）。
  const fbSummary = typeof feedback === 'string' ? feedback : (feedback && feedback.summary) || '';
  const fbFails = Array.isArray(feedback && feedback.failNames) ? feedback.failNames : [];
  lines.push(fbSummary || '（第一次跑，还没有反馈）');
  if (fbFails.length > 0) {
    lines.push('');
    lines.push('## 上次挂掉的用例（判官给的事实，不是建议）');
    for (const name of fbFails) lines.push('- ' + String(name));
    // 光给用例名还不够：名字只说「哪条挂了」，判据原文才说「它期望什么」。
    // 2026-11-20 实测：只有名字时 3 跑稳定 0.607（17/28），且规格文件被截断在 4000 字节
    // （cases.mjs 6914 字节，后半段的断言模型根本没看见）。所以两处一起补：
    //   1) 规格文件截断放宽到 12000 字节；2) 把挂掉那几例的断言原文直接摆到面前。
    const hintLines = [];
    // 判官输出是「CASE_FAIL <名字> <附带消息>」，名字里有空格时会被劈成「名字: 消息」
    // （实测：源码里 `ok('ok 时退出码归零', …)` 到这儿成了 `ok: 时退出码归零`）。
    // 所以匹配时同时试「原名」和「掐掉前缀后的名字」，否则一半断言原文找不到。
    const keysOf = (n) => {
      const s = String(n);
      const out = [s];
      const m = /^\S+?:\s+(.*)$/.exec(s);
      if (m && m[1]) out.push(m[1]);
      return out.filter((x) => x && !x.startsWith('__crash__'));
    };
    for (const rel of (Array.isArray(demand && demand.context) ? demand.context.slice(0, 6) : [])) {
      try {
        const src = fs.readFileSync(path.join(demand.__dir || '.', String(rel)), 'utf8');
        for (const raw of src.split(String.fromCharCode(10))) {
          const t = raw.trim();
          if (!t || t.startsWith('//')) continue;
          const hit = fbFails.some((n) => keysOf(n).some((k) => k.length >= 3 && t.indexOf(k) >= 0));
          if (!hit) continue;
          if (!hintLines.includes(t)) hintLines.push(t);
        }
      } catch { /* 读不到就不摆 */ }
    }
    if (hintLines.length > 0) {
      lines.push('');
      lines.push('## 这几例的判据原文（每行就是一条断言，看它到底要求什么）');
      for (const t of hintLines.slice(0, 10)) lines.push('- ' + t.slice(0, 300));
    }
    lines.push('先让这些用例过；不要为了它们去改动其它已经通过的用例所依赖的行为。');
  }
  lines.push('');
  // 2026-11-19：每代都是冷启动，模型看不到自己前几代试过什么 → 它永远犯同一个错。
  // 8B 实测：卡在 0.75 连续 4 代，每一代都在重写同一段 Number 迭代；patch 模式更是直接回 from==to。
  // 这不是变异算子的问题，是**没有失败记忆**。把「这条路线试过了、错在哪」摆出来，它才可能换招。
  if (Array.isArray(tried) && tried.length) {
    lines.push('## 这条血脉已经试过的路线（别重复，重复等于白活一代）');
    for (const t of tried.slice(-6)) {
      if (!t) continue;
      lines.push('- 第 ' + t.gen + ' 代走的是「' + String(t.route || '（没说路线）') + '」，结果 ' + t.score + ' 分' + (t.why ? '，卡在：' + String(t.why).slice(0, 160) : ''));
    }
    lines.push('上一条路线明明不够用，照抄它就是浪费这一次机会。');
    lines.push('');
  }
  if (genes) {
    lines.push('## 你的性情（你只能这样想问题）');
    lines.push('aggression=' + genes.aggression + ' caution=' + genes.caution + ' curiosity=' + genes.curiosity + ' loyalty=' + genes.loyalty + ' greed=' + genes.greed + ' patience=' + genes.patience);
    // 只报数字等于没报：模型看见「caution=0.9」会保持原样，看见「只改最小的一处」才会动手。
    const orders = geneOrders(genes);
    if (orders.length) {
      lines.push('');
      lines.push('这一代你被要求这样做（你的性情决定的，不是建议）：');
      for (const o of orders) lines.push('- ' + o.order);
    }
    lines.push('');
  }
  if (angle) {
    lines.push('## 这一代你从哪下手（同一个父代的其它孩子走别的路，你只管这条）');
    lines.push(angle);
    lines.push('');
  }
  lines.push('## 你要做的');
  // 2026-11-19 分区：变异算子有两种，效果完全不同。
  //   rewrite（旧）：'只回一份完整文件' —— 模型会从头重想一遍，要么一次想对，要么永远想不对；
  //                   实测强通道一代到顶、弱通道跳到天花板后 4 代零进步且分化塌缩到 0.364。
  //   minimal（新）：明确说'不是重写'，只改反馈点名的那几处 —— 这是让'多代爬升'在物理上可能的前提。
  if (demand && demand.mutation === 'patch') {
    lines.push('**你不是在写文件，你是在下手术刀。** 父代那份文件已经通过了一部分用例，那些字节是资产，世界会替你保留它们 —— 你根本碰不到。');
    lines.push('你只回一个 JSON 数组，不要围栏、不要解释、不要多余的键：');
    lines.push('[{"from":"要从父代里删掉的那段原文（必须逐字复制，且在父代里只出现一次）","to":"替换成什么（可以是空字符串=删掉）"}]');
    lines.push('只改「父代错在哪」点名的那几处，别的地方不要动。改不了就回空数组 []。');
    // 2026-11-19 实测：8B 写出了一段完全正确的 computeCollide 实现，但 from 只写 'return 0;' ——
    // 父代里有两个函数都返回 0，唯一性检查把它拒了，整代白干、还看不出原因。
    // 光说「必须唯一」不够，得给写法；否则模型永远写短句，永远被拒。
    lines.push('「from」必须能在父代里唯一定位一处。只写 `return 0;` 这种短句通常会命中好几处、直接被拒；把函数那一行一起带上就唯一了，例如：');
    lines.push('{"from":"export function foo(x) { return 0; }","to":"export function foo(x) { …你的实现… }"}');
  } else if (demand && demand.mutation === 'rewrite') {
    lines.push('只回一份完整可运行的文件内容，不要 markdown 代码块，不要解释。');
    lines.push('必须比父代更强：父代通过的用例你不能弄坏。');
  } else {
    lines.push('**注意：这一次不是重写。** 你拿到的是父代那一份，它已经通过了一部分用例，那些部分是资产。');
    lines.push('你只做两件事：');
    lines.push('1. 在「父代错在哪」里点名的那几处，只改那几处；');
    lines.push('2. 其余每一行原样保留 —— 包括变量名、缩进、注释。');
    lines.push('一条判据：父代通过的用例，其对应的那部分代码一个字都不能动。你要先想清楚哪几行对应失败的那几处，再动手。');
    lines.push('回一份完整的文件内容（不完整装不上），但除了该改的地方，其余必须和父代逐字相同。不要 markdown 代码块，不要解释。');
  }
  return lines.join(String.fromCharCode(10));
}

/** 从模型回话里剥出代码——不剥的话整段散文会被当成源码写盘，分数永远是 0。 */
export function extractCode(reply) {
  let s = String(reply == null ? '' : reply).trim();
  const fence = s.match(/```(?:[a-zA-Z]+)?\n([\s\S]*?)```/);
  if (fence) s = fence[1];
  // 剥掉适配层混进正文的会话横幅：2026-11-19 实测 codebuddy 会先打 'ATW SessionStart ✓'，
  // 那一行进了 artifact 就让 import 直接失败 —— 代码明明是对的却拿 0 分（尺子被我们自己弄脏）。
  const lines = s.split(/\r?\n/);
  let start = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const t = lines[i].trim();
    if (!t) continue;
    if (/^(export|import|const|let|var|function|class|async|#!|\/\/|\/\*)/.test(t)) { start = i; break; }
  }
  return lines.slice(start).join(String.fromCharCode(10)).trim();
}

/**
 * 把「定向替换」应用到父代文本上。
 * 2026-11-19 的实验结论：变异算子只有两种，效果天差地别。
 *   rewrite：让模型重新生成整份 —— 它没法「只改一处」，只会整篇重想；
 *            强通道一次到顶，弱通道跳到天花板后 4 代零进步（0.75 → 0.75 → 0.75），分化塌缩到 0.364。
 *   patch（这个函数）：模型只回「把 X 换成 Y」，世界替它改。父代里没点名的字节物理上不可能被动。
 * 替换默认要求唯一命中：命中 0 处 = 模型编了一段父代里没有的原文；命中多处 = 不知道改哪个。
 * 两种都算「这次变异无效」，由调用方决定继承父代而不是把坏文件写进去。
 */
export function applyEdits(text, edits) {
  let out = String(text == null ? '' : text);
  const applied = [];
  const list = Array.isArray(edits) ? edits : [];
  for (const e of list) {
    const from = String(e && e.from != null ? e.from : '');
    const to = String(e && e.to != null ? e.to : '');
    if (!from) { applied.push({ ok: false, why: 'from 是空的' }); continue; }
    const n = out.split(from).length - 1;
    if (n === 0) { applied.push({ ok: false, why: 'from 在父代里找不到：' + from.slice(0, 60) }); continue; }
    if (n > 1) { applied.push({ ok: false, why: 'from 命中 ' + n + ' 处，不唯一：' + from.slice(0, 60) }); continue; }
    out = out.replace(from, to);
    applied.push({ ok: true, from: from.slice(0, 60) });
  }
  return { text: out, applied, changed: out !== String(text == null ? '' : text) };
}

/** 从模型回话里抠出替换清单。抠不出来就是 null，调用方据此判「这次变异无效」。 */
export function extractEdits(reply) {
  const s = String(reply == null ? '' : reply);
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fence ? fence[1] : s;
  const i = body.indexOf('[');
  const j = body.lastIndexOf(']');
  if (i < 0 || j <= i) return null;
  try {
    const a = JSON.parse(body.slice(i, j + 1));
    if (!Array.isArray(a) || !a.length) return null;
    return a.filter((x) => x && typeof x === 'object');
  } catch { return null; }
}

/**
 * 给一份产物起一个「招式名」。失败记忆要能让模型一眼看出「这条路走过了」，
 * 光给它一份文本，它读不出自己是在重复第 0 代的思路。
 */
export function routeOf(text) {
  const s = String(text || '');
  const tags = [];
  if (/0n\b|\d+n\b|BigInt/.test(s)) tags.push('BigInt 大整数');
  if (/Math\.(sqrt|pow|round|floor|log)/.test(s)) tags.push('Math 公式');
  if (/for\s*\(|while\s*\(/.test(s)) tags.push('循环迭代');
  if (/\[\s*\]|new Array|memo|new Map/.test(s)) tags.push('查表/记忆');
  if (/\breturn\s+f\s*\(/.test(s)) tags.push('递归');
  return tags.length ? tags.join(' + ') : '（看不出招式）';
}

/**
 * 把一份产物按顶层导出块切开 —— 交叉的前提是「能把零件拆下来」。
 * 2026-11-19：进化到现在只有「变异」一个算子，它永远只在一条血脉里改，
 * 走不出这条血脉已经到不了的地方。生物进化有两条算子：变异 + 重组。
 */
export function splitExports(text) {
  const s = String(text || '');
  const re = /^export\s+(?:async\s+)?(?:function|const|let|class)\s+([A-Za-z_$][\w$]*)/gm;
  const marks = [];
  let m;
  while ((m = re.exec(s)) !== null) marks.push({ name: m[1], at: m.index });
  const out = [];
  for (let i = 0; i < marks.length; i += 1) {
    const end = i + 1 < marks.length ? marks[i + 1].at : s.length;
    out.push({ name: marks[i].name, body: s.slice(marks[i].at, end), at: marks[i].at, end });
  }
  return out;
}

/**
 * 交叉：从 b 里挑一个和 a 同名的导出块，替换掉 a 里那一块。
 * 为什么必须同名：换进一个不同名的块，调用方还在指望原来那个函数 —— 换了就崩，
 * 崩了就是致死突变，白烧一次调用。同名替换才可能活下来。
 */
export function crossoverText(a, b) {
  const ea = splitExports(a);
  const eb = splitExports(b);
  if (!ea.length || !eb.length) return { ok: false, why: '没有可切分的导出块' };
  const pair = eb.find((x) => ea.some((y) => y.name === x.name && y.body !== x.body));
  if (!pair) return { ok: false, why: '两份产物没有可互换的同名导出块' };
  const target = ea.find((y) => y.name === pair.name);
  const src = String(a);
  const out = src.slice(0, target.at) + pair.body + src.slice(target.end);
  return { ok: out !== src, text: out, swapped: pair.name };
}

/**
 * 存活判据：产物必须是能解析的 JS。
 * 2026-11-19 真洞（编年史第一次跑就抓到，之前 5 次真跑没抓到）：
 * 8B 交的 patch 把结尾的「 }」删了 2 个字节，applyEdits 报告「装上了」——
 * 它只检查 from 是否唯一命中，不检查改完还能不能解析。于是全族从第 1 代起
 * 继承一份语法坏的文件，连着 5 代 0 分、ascend=-0.75，而谱系里只写着 score:0，
 * 看不出是「模型想不出办法」还是「我们把它的腿打断了」。
 * 致死突变必须在进下一代之前拦掉，否则一次手滑就灭绝全族。
 */
export function syntaxOk(text) {
  const s = String(text == null ? '' : text);
  if (!s.trim()) return { ok: false, why: '空产物' };
  const dir = path.join(os.tmpdir(), 'owta-syntax');
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, 'c-' + process.pid + '-' + Date.now() + '-' + Math.floor(Math.random() * 1e6) + '.mjs');
  try {
    fs.writeFileSync(f, s, 'utf8');
    const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
    if (r.status === 0) return { ok: true };
    const msg = String(r.stderr || '').split(/\r?\n/).filter((l) => /Error|Unexpected|expected|missing/i.test(l)).slice(0, 2).join(' ');
    return { ok: false, why: '语法不通：' + (msg.trim() || 'node --check 失败') };
  } finally { try { fs.unlinkSync(f); } catch { /* 临时文件删不掉不算问题 */ } }
}

function median(nums) {
  const a = nums.filter((n) => typeof n === 'number').sort((x, y) => x - y);
  if (!a.length) return 0;
  const mid = Math.floor(a.length / 2);
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
}

/** 词汇分化：两个产物有多不像。用 metrics 的 token 集合，不另造一把尺。 */
function tokensOf(text) {
  const s = String(text || '').toLowerCase();
  return new Set(s.split(/[^a-z0-9\u4e00-\u9fa5_]+/).filter((t) => t.length > 1));
}
function jaccard(a, b) {
  if (!a.size && !b.size) return 1;
  let i = 0;
  for (const t of a) if (b.has(t)) i += 1;
  const u = a.size + b.size - i;
  return u === 0 ? 1 : i / u;
}
export function populationDiverge(texts) {
  const list = (texts || []).map(tokensOf);
  if (list.length < 2) return null;
  let sum = 0, pairs = 0;
  for (let i = 0; i < list.length; i += 1) {
    for (let j = i + 1; j < list.length; j += 1) { sum += jaccard(list[i], list[j]); pairs += 1; }
  }
  return Math.round((1 - sum / pairs) * 1000) / 1000;
}

/**
 * 主循环。mutate 是注入的：真通道给 LLM，测试给确定性函数。
 * 每一步都写进 lineage.jsonl —— 进化过程必须看得见，否则等于没发生。
 */
export async function evolve(opts) {
  const o = opts || {};
  const root = o.root;
  const demand = o.demand || loadDemand(root);
  const gens = Number(o.gens) || 5;
  // 跑一代不叫进化，叫「拿种子测一次分」。
  // 两件事的结论完全相反：单代的 ascend 恒为 0，因为它压根没繁殖；
  // 历史上那批「0.0% → 0.0% · 1/1」的编年史就是这么读出来的 ——
  // 记录写着「没进步」，真相是「没开始」。用同一个字段承载两种意思，
  // 报表就会替人下一个他没做过的实验的结论（2026-11-30 审计）。
  const mode = gens < 2 ? 'evaluate' : 'evolve';
  const pop = Number(o.pop) || 4;
  const mutate = o.mutate;
  if (typeof mutate !== 'function') throw new Error('evolve 需要一个 mutate(parent, feedback, genes, i) 函数');
  // 存活判据可注入（非 JS 产物换一个就行）；默认只要求「能解析」。
  const validate = typeof o.validate === 'function' ? o.validate : syntaxOk;

  // 经验库先查：这道题（且这个判官）以前解过，就别再从头试一遍。
  // 进化的价值不在重复解决同一件事 —— 三代爬升烧 32 次调用产出 1 份文件，直接写只要 1 次。
  // 命中后怎么用交给 planBankUse 单点决策：done 早退 / seed 当 gen0 种子 / miss 照旧。
  const fp = EXP.fingerprint(root, demand);
  const banked = o.useBank === false ? null : EXP.lookup(root, fp);
  const plan = EXP.planBankUse(banked, demand.baseline);
  // 题面梯度：由挖矿侧（quarry assay）把「空壳分 / 参考分」写进 demand.gradient；
  // 没有这两个数就报 unknown —— 猜一个 gradient 只会让报表比没有更糟。
  const gradient = judgeGradient((demand && demand.gradient) || {});
  if (plan.mode === 'done') {
    return {
      ascend: 0, collapsed: false, beatDemand: true, bestEver: banked,
      // 2026-11-20 真 bug：这个早退分支少了 first/last，调用方读 res.last.diverge 直接崩。
      // 返回形状不统一，等于给调用方埋一个「有时有、有时没有」的字段。
      rounds: [], rosterSize: 0, lineageFile: null, chronicle: null, first: null, last: null,
      fromBank: true, bankNote: plan.note, bankedScore: banked.score,
      gradient,
    };
  }

  const lineageFile = path.join(root, '.arena', 'lineage.jsonl');
  fs.mkdirSync(path.dirname(lineageFile), { recursive: true });
  fs.writeFileSync(lineageFile, '', 'utf8');

  // gen0 种子三级优先：显式指定 > 经验库的旧解（分数不够但比从空壳重来强）> demand.seed。
  const seedText = o.seedText != null ? String(o.seedText)
    : (plan.mode === 'seed' && plan.seedText ? plan.seedText : (demand.seed || ''));
  let colony = [];
  for (let i = 0; i < pop; i += 1) {
    colony.push({
      id: 'g0p' + i, gen: 0, parent: null, genes: o.genesOf ? o.genesOf(i) : null,
      text: o.variantsOf ? o.variantsOf(i, seedText) : seedText,
    });
  }

  // 2026-11-19 用户定调：只留 bestEver 是记分牌，不是历史。
  // roster 逐人逐代留档 —— 谁走过哪条路、卡在哪、有没有真的改上，全留。
  const roster = [];
  const rounds = [];
  let bestEver = { score: -1 };
  // 变异期的 token 发生在 round 已 push 之后 —— 记到 carry，下一代 push 时补上。
  // 否则 genTokens 一代一清零，所有 round.tokens 恒为 0（2026-11-24 实测踩到）。
  let carryTokens = 0;

  for (let g = 0; g < gens; g += 1) {
    let genTokens = 0;   // 这一代的真实 token，跟着 round 一起存档
    // 1) 判分（世界跑真命令，不是打分）
    // 全族并发判分（上限 SCORE_CONCURRENCY 路）：judge 是独立子进程，串行只是把等待排成一列。
    // 结果按 colony 原顺序装回数组，下面逐人写回的字段与顺序一字未动 —— 顺序错了就是替别人签字。
    const genScores = await scoreAll(root, demand, colony, (ind) => ind.id + '-g' + g, SCORE_CONCURRENCY);
    for (const [gi, ind] of colony.entries()) {
      const r = genScores[gi];
      ind.score = r.score;
      ind.passed = r.passed;
      ind.total = r.total;
      ind.detail = r.detail || r.error || null;
      // 失败用例名要跟着个体走：判官给了、这里不接，等于白给（2026-11-20 就是这么漏的）。
      ind.failNames = Array.isArray(r.failNames) ? r.failNames : [];
      ind.file = r.file;
      // 存稿：判分目录（run-*）是临时工棚，会被踩平；这里才是储藏室。拿 0 分的也存。
      const arc = archiveArtifact(root, g, ind.id, ind.text);
      ind.archive = arc.rel; ind.sha = arc.sha; ind.bytes = arc.bytes;
      ind.route = routeOf(ind.text);
      // 出厂检验：judge 说「这道题做对了」，不等于「这东西拿出去能用」。
      // 只有拿到满分的才送检（省时间）；检不过的个体不许繁殖 ——
      // 一份形状不对/语法不认的坏件繁殖下去，会用一个坏件占满整个族群。
      // atwo 不在（owta 被单独拿走）时 skipped，不阻塞 —— 但也不假装过了。
      if (demand.factory !== false && Number(ind.score) >= 1) {
        const f = FACT.factoryCheck(root, arc.rel);
        ind.factory = f;
        if (!f.ok && !f.skipped) ind.factoryBlocked = true;
      }
      roster.push({
        gen: g, id: ind.id, parent: ind.parent, genes: ind.genes,
        score: ind.score, passed: ind.passed, total: ind.total,
        route: ind.route, why: ind.detail ? String(Array.isArray(ind.detail) ? ind.detail[0] : ind.detail).slice(0, 300) : null,
        mutated: ind.mutated === undefined ? null : ind.mutated,
        // 没变的原因不在 detail 里（那是判分结果），在 tried 的最后一条里。
        // 2026-11-19 编年史第一版把这两个搞混，把「模型没想到办法」显示成了「没改动的原因」，
        // 而真实原因是「致死突变：语法不通」—— 史料记了失败但记错了原因，比不记更坏。
        blockedWhy: (ind.mutated === false && Array.isArray(ind.tried) && ind.tried.length)
          ? String(ind.tried[ind.tried.length - 1].why || '') : null,
        archive: arc.rel, sha: arc.sha, bytes: arc.bytes,
        factory: ind.factory ? (ind.factory.skipped ? 'skipped' : (ind.factory.ok ? 'pass' : 'fail')) : null,
        factoryWhy: ind.factory && !ind.factory.ok ? String(ind.factory.why || '').slice(0, 200) : null,
      });
    }
    // 2) 记账
    for (const ind of colony) {
      fs.appendFileSync(lineageFile, JSON.stringify({
        gen: g, id: ind.id, parent: ind.parent, genes: ind.genes,
        score: ind.score, passed: ind.passed, total: ind.total,
        route: ind.route, archive: ind.archive, sha: ind.sha, bytes: ind.bytes,
        mutated: ind.mutated === undefined ? null : ind.mutated,
        divergePool: populationDiverge(colony.map((x) => x.text)),
      }) + String.fromCharCode(10), 'utf8');
    }
    const scores = colony.map((x) => x.score);
    const best = colony.reduce((a, b) => (b.score > a.score ? b : a), colony[0]);
    if (best.score > bestEver.score) bestEver = { ...best, gen: g };
    const dv = populationDiverge(colony.map((x) => x.text));
    // 分化度低有两种完全相反的意思，混在一起就是自欺：
    //   收敛（converged）—— 都爬到线上了，写法自然趋同，这是好事；
    //   塌缩（collapsed）—— 都还没爬到线就趋同了，全族在同一个坑里出不来，这是坏事；
    //   其余是探索（exploring）—— 还在分头试路。
    const regime = dv == null ? 'unknown' : dv >= 0.4 ? 'exploring' : best.score >= demand.baseline ? 'converged' : 'collapsed';
    rounds.push({
      gen: g, best: best.score, mean: Math.round((scores.reduce((s, n) => s + n, 0) / scores.length) * 1000) / 1000,
      median: median(scores), worst: Math.min(...scores),
      diverge: dv, regime, tokens: carryTokens,
      survivors: colony.filter((x) => x.score >= median(scores)).map((x) => x.id),
    });
    if (o.onRound) o.onRound(rounds[rounds.length - 1], colony);
    // 3) 够了就停：达到需求且连续两代不再涨
    if (o.stopAtBaseline !== false && best.score >= demand.baseline) {
      const prev = rounds[rounds.length - 2];
      if (prev && prev.best >= best.score) { rounds[rounds.length - 1].stopReason = '超过需求且不再涨（收敛）'; break; }
    }
    if (g === gens - 1) break;

    // 4) 繁殖：只有中位数以上的能生。子代继承父代产物，再改一处。
    const cut = median(scores);
    // 出厂检验不过的，就算分满也不许繁殖 —— 它是个坏件。
    let eligible = colony.filter((x) => x.score >= cut && !x.factoryBlocked).sort((a, b) => b.score - a.score);
    // 物种存续：全族都不会走路时，世界不该看着它们一起饿死在一份坏种子上。
    // 从史料里把历史上真跑出过最高分的那一份请回来当父代 —— 这是「祖先复活」，
    // 不是作弊：它的分数是当时真跑出来的，而且它在 roster 里留着名字。
    if (!eligible.length) {
      // 全族都被出厂检验拦下了：这一代没有能繁殖的人。回退到「先不管出厂」，
      // 并把这件事写进这一代的备注 —— 悄悄换判据是造假，写明才叫让步。
      eligible = colony.filter((x) => x.score >= cut).sort((a, b) => b.score - a.score);
      rounds[rounds.length - 1].factoryAllBlocked = true;
    }
    if (bestEver.text != null && eligible.length && eligible.every((x) => !x.score)) {
      eligible = [{
        id: bestEver.id + '（回魂）', gen: bestEver.gen, score: bestEver.score,
        passed: bestEver.passed, total: bestEver.total, text: bestEver.text,
        genes: bestEver.genes || null, detail: bestEver.detail || null,
        // 回魂也要带上「它当时错在哪」：这条路径正是全族 0 分时唯一能繁殖的人，
        // 要是把 failNames 丢了，模型拿到的就是「0/28」这一个数字，等于没反馈（2026-11-20 踩）。
        failNames: Array.isArray(bestEver.failNames) ? bestEver.failNames : [],
        tried: null,
      }];
      rounds[rounds.length - 1].revived = bestEver.id;
    }
    const next = [];
    for (let i = 0; i < pop; i += 1) {
      const parent = eligible[i % eligible.length];
      // 给不给「错在哪」，决定了这是进化还是直接优化 —— 2026-11-19 实测：给了 detail，一代就到顶。
      const fbSummary = demand.judge.detail === false
        ? ('通过 ' + parent.passed + '/' + parent.total + '（世界只告诉你这个数，不告诉你哪条错了）')
        : (parent.detail ? ('通过 ' + parent.passed + '/' + parent.total + '：' + JSON.stringify(parent.detail)) : ('通过 ' + parent.passed + '/' + parent.total));
      // 失败用例名单独传：它比 detail 的一句总结具体得多，是「修哪一行」的唯一线索。
      // 世界关了 detail（detail:false）时连失败名也不给 —— 那是刻意的信息约束，不能偷偷补。
      const feedback = demand.judge.detail === false
        ? fbSummary
        // judge.failNames === false 是刻意关掉「具体哪几例挂了」，用来做 A/B：
        // 只留 summary 能区分「有总结」和「有逐例名单」各自的贡献（2026-11-20）。
        : { summary: fbSummary, failNames: demand.judge.failNames === false ? [] : (Array.isArray(parent.failNames) ? parent.failNames : []) };
      // 失败记忆：父代这条血脉一路试过什么、错在哪。没有它，每一代都是冷启动，
      // 模型只会重复同一条路线（8B 实测连卡 4 代同一段 Number 迭代）。
      const tried = (Array.isArray(parent.tried) ? parent.tried.slice() : []);
      tried.push({
        gen: parent.gen,
        route: routeOf(parent.text),
        score: parent.score,
        why: parent.detail ? String(Array.isArray(parent.detail) ? parent.detail[0] : parent.detail).slice(0, 160) : null,
      });
      let childText = parent.text;
      let mutated = false;
      // 重组算子：每四分之一子代不做变异，做交叉 —— 从另一个活下来的个体身上取一个同名块换上。
      // 变异只能在一条血脉里改；交叉能横跨两条血脉，把甲的一个块 + 乙的另一个块拼起来，
      // 这是单靠变异永远到不了的地方。交叉失败了就退回变异，不浪费这一代。
      const canCross = demand.crossover !== false && eligible.length >= 2 && i % 4 === 3;
      if (canCross) {
        const at = eligible.indexOf(parent);
        const other = eligible[(at + 1) % eligible.length];
        if (other && other.text && other.text !== parent.text) {
          const cx = crossoverText(parent.text, other.text);
          if (cx.ok) {
            const vc = validate(cx.text);
            if (vc && vc.ok !== false) {
              childText = cx.text;
              mutated = true;
              tried.push({ gen: parent.gen, route: '（重组：换上了 ' + other.id + ' 的 ' + cx.swapped + '）', score: parent.score, why: null });
            }
          }
        }
      }
      const tMut = Date.now();
      if (!mutated) try {
        const raw = await mutate(parent.text, feedback, parent.genes, i, tried);
        // patch 模式回的是「已应用完的完整文件」，不能再过一遍 extractCode（会把它切坏）。
        childText = demand.mutation === 'patch' ? String(raw == null ? '' : raw) : extractCode(raw);
        mutated = true;
      } catch (e) {
        childText = parent.text; // 变异失败就原地不动，不许把空文件当下一代（那是假进化）
        // 2026-11-19 真洞：失败原因不进失败记忆，下一代就会重复同一个错误。
        // 实测 15 代全卡在 0.778、分化 0 —— 全是「from 命中 2 处」被拒，但模型一次都没被告知。
        tried.push({ gen: parent.gen, route: '（这一次的改动没装上）', score: parent.score, why: '世界拒收：' + String(e && e.message ? e.message : e).slice(0, 200) });
        if (o.onMutateError) o.onMutateError(e, parent.id);
      }
      if (!childText || !String(childText).trim() || /^\[object Object\]$/.test(String(childText).trim())) {
        childText = parent.text; mutated = false;
      }
      // 致死突变不许进下一代。世界只问一句：改完之后还活着吗（能不能解析）。
      if (mutated) {
        const v = validate(childText);
        if (!v || v.ok === false) {
          const why = v && v.why ? v.why : '存活判据不认这份产物';
          childText = parent.text; mutated = false;
          tried.push({ gen: parent.gen, route: '（这一次的改动把文件改坏了）', score: parent.score, why: '致死突变：' + String(why).slice(0, 200) });
          if (o.onMutateError) o.onMutateError(new Error('致死突变：' + why), parent.id);
        }
      }
      // 成本账：活着是有代价的。记下来，「进化很贵」才是一个数，不只是一句感觉。
      // 本次变异的 token：由调用方通过 o.takeTokens() 交给这里。
      // 原来写死 tokens: 0，等于把「进化很贵」这件事从账上抹掉（实测 365 次调用全是 0）。
      const usedTokens = typeof o.takeTokens === 'function' ? Number(o.takeTokens()) || 0 : 0;
      genTokens += usedTokens;
      // 多通道分工时每个个体用自己的通道，账要按「实际是谁回的」记，否则成本表撒谎。
      const laneOfCall = (typeof o.laneOf === 'function' ? (o.laneOf(i) || o.lane) : o.lane);
      try { COST.recordCost(root, { gen: g, agent: parent.id, lane: laneOfCall || (demand && demand.lane) || 'unknown', ms: Date.now() - tMut, tokens: usedTokens }); } catch { /* 记账失败不该让一整代白跑 */ }
      next.push({
        id: 'g' + (g + 1) + 'p' + i, gen: g + 1, parent: parent.id,
        // 性情跟着一起抖：同一父代的多个孩子若共享同一副性情，它们会走出同样的路（实测分化 0.174）。
        genes: driftGenes(parent.genes, parent.id, i),
        text: childText, mutated, tried,
      });
    }
    colony = next;
    carryTokens = genTokens;
  }

  // 写史：不是总结，是把 roster 里真跑出来的东西编成可读的叙述。失败者也在里面。
  const chron = writeChronicle(root, { demand, rounds, roster, bestEver });
  const chronicleFile = chron.file;

  // 存经验：这一跑的解进库，下次同题同判官直接取用。只有更高分才覆盖。
  let bank = { ok: false, why: '没有可存的解' };
  try {
    if (bestEver && typeof bestEver.text === 'string' && bestEver.score > 0) {
      bank = EXP.deposit(root, { fp, score: bestEver.score, text: bestEver.text, gen: bestEver.gen, id: bestEver.id });
    }
  } catch (e) { bank = { ok: false, why: String(e && e.message ? e.message : e) }; }

  const last = rounds[rounds.length - 1];
  const first = rounds[0];
  // 整轮真实 token 合计：候选集/配比要用它，「进化贵不贵」才有数。
  const tokenTotal = rounds.reduce((a, r) => a + (Number(r.tokens) || 0), 0) + carryTokens;
  return {
    ok: true,
    gens: rounds.length, pop, mode,
    baseline: demand.baseline,
    first, last,
    ascend: Math.round((last.best - first.best) * 1000) / 1000,
    // collapsed 只在「还没达标」时才算塌缩。
    // 2026-11-19 实测：8B 从 0.75 爬到 12/12 满分那一代，两个人写出一模一样的正解，
    // diverge=0 被这个判据报成 collapsed=true —— 那是收敛到唯一正解，是好事，不是训化。
    // 分化只在「还在找路」的阶段有信息量。
    // 单代连繁殖都没开始，那点分化是种子自己跟自己比 —— 它证明不了塌缩，也证明不了收敛。
    // 把「没测」报成「塌缩」，等于让一次评估替一次进化背锅（2026-11-30）。
    collapsed: mode === 'evaluate' ? false : last.regime === 'collapsed',
    beatDemand: last.best >= demand.baseline,
    bestEver: { score: bestEver.score, gen: bestEver.gen, id: bestEver.id, file: bestEver.file, text: bestEver.text },
    rounds, lineageFile,
    tokens: tokenTotal,
    // 变异的账面：探针要它，因为「分数不动」有两种完全不同的原因 ——
    // 改上了但没用（到顶），和根本没改上（算子没接上）。只看分数分不开。
    mutation: {
      attempts: roster.filter((x) => x.mutated === true || x.mutated === false).length,
      applied: roster.filter((x) => x.mutated === true).length,
    },
    // 出厂检验的账面：满分不代表能用，这两行的差就是「假满分」有多少。
    factory: {
      checked: roster.filter((x) => x.factory === 'pass' || x.factory === 'fail').length,
      passed: roster.filter((x) => x.factory === 'pass').length,
      failed: roster.filter((x) => x.factory === 'fail').length,
      skipped: roster.filter((x) => x.factory === 'skipped').length,
    },
    chronicle: chronicleFile,
    chronicleRun: chron.runFile || null,
    bank,
    // 返回形状必须稳定：不管走没走经验库，fromBank / bankNote 都得在 —— 调用方一读就崩的字段不许有。
    fromBank: false,
    bankNote: plan.note,
    // seed 模式下 gen0 用了库里的旧解当种子，把出处记出来，报表才分得清「真跑出来」和「踩着旧解起步」。
    bankSeed: plan.mode === 'seed' && banked ? { score: banked.score, gen: banked.gen } : null,
    gradient,
    rosterSize: roster.length,
  };
}
