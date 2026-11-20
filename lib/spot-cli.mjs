// `atwo spot` 动词：随机挑通道真发一句话，看它到底活没活。
//
// 为什么是一个动词而不是藏进 go 里：抽查要能被人工按需跑（「我现在就想知道这几条通不通」），
// 也要能被定时任务跑（每几小时自己验一遍）。go 里的抽查只在派活时顺带，覆盖不到「今天没派活」的日子。
import { shouldSpot, pickSpot, runSpot, recordSpot, readSpots, summarizeSpots, formatSpots } from './spotcheck.mjs';

export function makeSpotVerb({ cwd, EXIT, resolveAsk, laneIds, alert }) {
  return async function cmdSpot(args = [], RESULT = { data: {} }) {
    const asJson = args.includes('--json');
    let picked = null;
    for (let i = 0; i < args.length; i += 1) {
      if (args[i] === '--agent' || args[i] === '-a') picked = args[i + 1];
    }
    const all = laneIds();
    let lanes;
    if (picked) {
      lanes = String(picked).split(',').map((x) => x.trim()).filter(Boolean);
      const bad = lanes.filter((x) => !all.includes(x));
      if (bad.length) {
        console.log('--agent 只支持 ' + all.join(' / ') + '（收到 ' + bad.join(',') + '）');
        return EXIT.usage;
      }
    } else if (args.includes('--all')) {
      lanes = all.slice();
    } else {
      // 不指定就跑一条随机通道 —— 抽查的意义是「抽样」，不是「每次都全查一遍」。
      const one = pickSpot(all);
      lanes = one ? [one] : [];
    }
    if (!lanes.length) {
      console.log('没有可抽查的通道。');
      return EXIT.precondition;
    }

    const maxMs = Number(process.env.ATWO_SPOT_MS || 0) || 180000;
    const recs = [];
    for (const lane of lanes) {
      let ask;
      try {
        ask = await resolveAsk(lane);
      } catch (e) {
        const rec = { lane, ok: false, ms: 0, reason: '拿不到这个通道的入口：' + String((e && e.message) || e).slice(0, 100), at: new Date().toISOString() };
        recordSpot(cwd, rec);
        recs.push(rec);
        if (!asJson) console.log('✗ ' + lane + '  ' + rec.reason);
        continue;
      }
      const rec = await runSpot(lane, ask, { maxMs });
      recordSpot(cwd, rec);
      recs.push(rec);
      if (!asJson) {
        const sec = rec.ms >= 1000 ? (rec.ms / 1000).toFixed(1) + 's' : rec.ms + 'ms';
        console.log((rec.ok ? '✓ ' : '✗ ') + lane + '  ' + sec + (rec.ok ? '' : '  ' + rec.reason));
      }
    }

    const byLane = summarizeSpots(readSpots(cwd));
    const failed = recs.filter((r) => !r.ok);
    RESULT.data.spot = { recs, summary: byLane, failed: failed.length };

    if (asJson) {
      console.log(JSON.stringify({ ok: failed.length === 0, verb: 'spot', exitCode: failed.length ? EXIT.channel : EXIT.ok, data: RESULT.data, log: '' }));
    } else {
      for (const line of formatSpots(byLane)) console.log(line);
      if (failed.length) console.log('（' + failed.length + ' 条没过：抽查只记录与告警，不拦派活）');
    }
    // 抽查失败要留痕到告警通道：不然「通道哑了」这件事永远只有翻 jsonl 才发现。
    if (failed.length && typeof alert === 'function') {
      try {
        alert('通道抽查没过：' + failed.map((r) => r.lane).join('、'), failed.map((r) => r.lane + '：' + r.reason).join('；'), { cwd, level: 'warn' });
      } catch { /* 告警坏了不该改变抽查结论 */ }
    }
    return failed.length ? EXIT.channel : EXIT.ok;
  };
}
