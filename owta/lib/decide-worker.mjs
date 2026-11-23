// owta/lib/decide-worker.mjs —— 一个只负责「问」的进程。
//
// 它不写世界：抢票、占地、记账全在主进程串行做（并发落地会造出两个人抢到同一格）。
// 它做的是「一批决策」，不是「一次决策」—— 因为一个进程里串行问 N 次，
// 吞吐等于 1/单次耗时（deepseek 约 1 次/秒），比单进程真并发还差。
// 所以：主进程把 plan 切片，每片交给一个 worker，worker 在自己进程内再并发。
//
// 为什么要多进程（2026-11-21）：
//   1) sleep 在世界里是忙等（world.mjs 的 while(Date.now()-t0<ms)），单进程下它把全场卡住；
//   2) 快照构造要读几十个文件 + 算 sha256，这些 CPU 时间会插进别人的 IO 等待中间；
//   3) 一个个体抛未捕获异常，不该让整场实验归零。
import { liveDecide } from './real-lane.mjs';

async function poolMap(items, limit, fn) {
  const list = Array.from(items || []);
  const out = new Array(list.length);
  const conc = Math.max(1, Math.min(Number(limit) || 1, list.length));
  let next = 0;
  async function runner() {
    for (;;) {
      const i = next; next += 1;
      if (i >= list.length) return;
      try { out[i] = await fn(list[i], i); }
      catch (e) { out[i] = { ok: false, err: String((e && e.message) || e) }; }
    }
  }
  await Promise.all(Array.from({ length: conc }, () => runner()));
  return out;
}

process.on('message', async (job) => {
  if (!job || job.cmd !== 'batch') return;
  const t0 = Date.now();
  const items = Array.isArray(job.items) ? job.items : [];
  const conc = Math.max(1, Number(job.conc) || 1);
  const results = await poolMap(items, conc, async (it) => {
    const t1 = Date.now();
    try {
      const d = await liveDecide(job.root, it.id, it.lane, it.opts || {});
      return { ok: true, id: it.id, d, workerMs: Date.now() - t1 };
    } catch (e) {
      return { ok: false, id: it.id, err: String((e && e.message) || e).slice(0, 400), workerMs: Date.now() - t1 };
    }
  });
  process.send({ cmd: 'done', batchId: job.batchId, results, workerMs: Date.now() - t0, pid: process.pid });
});

process.on('disconnect', () => process.exit(0));
process.send({ cmd: 'ready', pid: process.pid });