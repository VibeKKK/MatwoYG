// atwo cost —— 读 memory/cost.jsonl 的每任务账。
import { readCost, summarizeCost, formatCost, formatOtel, COST_CONTRACT } from './taskcost.mjs';
import { summarizeCost as reportSummarize, formatReport } from '../tools/ledger-report.mjs';

export function makeCostVerb({ EXIT, RESULT, HERE, die }) {
  return async function cmdCost(argv) {
    const sinceIdx = argv.indexOf('--since');
    const since = sinceIdx >= 0 ? String(argv[sinceIdx + 1] || '') : '';
    const r = readCost(HERE);
    if (!r.ok) die('读不到账本：' + r.reason, EXIT.precondition);
    // --otel：输出 OTel GenAI 语义的 ndjson。不改账本本身，只换「谁能读它」。
    if (argv.includes('--otel')) {
      const rows = since ? r.records.filter((x) => String(x.at || x.endedAt || '') >= since) : r.records;
      RESULT.data = { contract: COST_CONTRACT, otel: rows.length, since: since || null };
      process.stdout.write(formatOtel(rows) + String.fromCharCode(10));
      return EXIT.ok;
    }
    // --report：跨通道/跨天/跨动作的报表（m05118 ③）。它和逐任务账的区别是：
    // 逐任务账回答「这一次花了多少」，报表回答「这一个月谁在花、哪条通道最慢、这账可信到什么程度」。
    if (argv.includes('--report')) {
      const daysIdx = argv.indexOf('--days');
      const days = Number(argv[daysIdx + 1]) || 14;
      const rep = reportSummarize(r.records, { days });
      RESULT.data = { contract: COST_CONTRACT, report: rep };
      console.log(formatReport(rep));
      return EXIT.ok;
    }
    const s = summarizeCost(r.records, since ? { since } : {});
    RESULT.data = { contract: COST_CONTRACT, corrupt: r.corrupt, since: since || null, summary: s };
    console.log(formatCost(s));
    if (r.corrupt) console.log('（坏行 ' + r.corrupt + ' 条已跳过）');
    return EXIT.ok;
  };
}
