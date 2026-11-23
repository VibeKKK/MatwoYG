// owta/lib/multiproc.mjs —— 多进程决策池。
//
// 为什么要有它（2026-11-21 实测）：deepseek 200 并发零失败、107.8 次/秒、单次延迟几乎不变
// （818ms → 1038ms），400 起撞 429。也就是说通道能吃 200 路，单进程 Node 的事件循环也扛得住。
// 多进程解决的是另外三件事：忙等的 sleep 卡全场、快照构造的 CPU 抢占、单点崩溃带走整场。
//
// 分片规则：items 按 procs 均分（有余数的前几片多一个），每片交一个空闲 worker，
// worker 在自己进程内再并发 conc 路。这样 procs × conc 才是真并发数。
// 返回值顺序与 items 一致 —— 落地顺序不能依赖「谁先答完」，否则同一组参数跑两次世界会不一样。
import { fork } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const WORKER_PATH = path.join(HERE, 'decide-worker.mjs');
export const MULTIPROC_CONTRACT = 'owta-multiproc/1';

/** 不带子进程的并发池：一路完成立刻补一路（不是分波等最慢的）。返回顺序与 items 一致。 */
export async function poolMap(items, limit, fn) {
  const list = Array.from(items || []);
  const n = list.length;
  const out = new Array(n);
  const conc = Math.max(1, Math.min(Number(limit) || 1, n || 1));
  let next = 0;
  async function runner() {
    for (;;) {
      const i = next; next += 1;
      if (i >= n) return;
      try { out[i] = await fn(list[i], i); }
      catch (e) { out[i] = { __poolError: String((e && e.message) || e) }; }
    }
  }
  await Promise.all(Array.from({ length: conc }, () => runner()));
  return out;
}

/** 把 items 均分成 procs 片（每片长度差不超过 1）。 */
export function sliceFor(items, procs) {
  const list = Array.from(items || []);
  const k = Math.max(1, Math.min(Number(procs) || 1, list.length || 1));
  const out = [];
  const base = Math.floor(list.length / k);
  const rest = list.length % k;
  let at = 0;
  for (let i = 0; i < k; i += 1) {
    const take = base + (i < rest ? 1 : 0);
    out.push({ offset: at, items: list.slice(at, at + take) });
    at += take;
  }
  return out;
}

/** 起 N 个 worker 进程。procs=0 → 一个都不起，调用方应退回 poolMap。 */
export function startPool(opts = {}) {
  const procs = Math.max(0, Math.floor(Number(opts.procs) || 0));
  const workerPath = opts.workerPath || WORKER_PATH;
  const workers = [];
  const idle = [];
  const waiting = [];
  let batchSeq = 0;
  let closed = false;

  function spawnOne() {
    const child = fork(workerPath, [], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'], env: process.env });
    const w = { child, busy: null, pid: child.pid, died: false };
    child.on('message', (msg) => {
      if (!msg) return;
      if (msg.cmd === 'ready') { idle.push(w); flush(); return; }
      if (msg.cmd === 'done' && w.busy) {
        const job = w.busy;
        w.busy = null;
        job.resolve(msg);
        idle.push(w);
        flush();
      }
    });
    child.on('exit', (code, signal) => {
      w.died = true;
      const i = idle.indexOf(w);
      if (i >= 0) idle.splice(i, 1);
      if (w.busy) {
        const job = w.busy; w.busy = null;
        job.resolve({ cmd: 'done', batchId: job.batchId, results: job.items.map((it) => ({ ok: false, id: it.id, err: 'worker 崩了（exit ' + code + (signal ? '/' + signal : '') + '）' })) });
      }
      if (!closed && waiting.length) workers.push(spawnOne());
    });
    return w;
  }

  function flush() {
    while (waiting.length && idle.length) {
      const w = idle.shift();
      const job = waiting.shift();
      w.busy = job;
      try {
        w.child.send({ cmd: 'batch', batchId: job.batchId, root: job.root, items: job.items, conc: job.conc });
      } catch (e) {
        w.busy = null;
        job.resolve({ cmd: 'done', batchId: job.batchId, results: job.items.map((it) => ({ ok: false, id: it.id, err: '发给 worker 失败：' + String((e && e.message) || e) })) });
        idle.push(w);
      }
    }
  }

  for (let i = 0; i < procs; i += 1) workers.push(spawnOne());

  return {
    contract: MULTIPROC_CONTRACT,
    procs,
    pids: () => workers.filter((w) => !w.died).map((w) => w.pid),
    /** 一批活：切片 → 分发 → 按原顺序拼回结果。 */
    async runBatch({ root, items, conc }) {
      const list = Array.from(items || []);
      if (closed || !procs) return list.map((it) => ({ ok: false, id: it.id, err: '池子不可用' }));
      const slices = sliceFor(list, procs).filter((s) => s.items.length);
      const got = await Promise.all(slices.map((s) => {
        batchSeq += 1;
        const batchId = 'b' + batchSeq;
        return new Promise((resolve) => {
          waiting.push({ batchId, root, items: s.items, conc, resolve });
          flush();
        });
      }));
      const out = new Array(list.length);
      slices.forEach((s, i) => {
        const msg = got[i] || {};
        const rs = Array.isArray(msg.results) ? msg.results : [];
        for (let j = 0; j < s.items.length; j += 1) {
          out[s.offset + j] = rs[j] || { ok: false, id: s.items[j].id, err: '空回包' };
        }
      });
      return out;
    },
    async close() {
      closed = true;
      for (const w of workers) { try { w.child.kill(); } catch {} }
      await new Promise((r) => setTimeout(r, 40));
    },
  };
}

export function formatPool(p) {
  return p && p.procs ? ('多进程池：' + p.procs + ' 个 worker（pid ' + p.pids().join(' ') + '）') : '多进程池：没起（单进程）';
}