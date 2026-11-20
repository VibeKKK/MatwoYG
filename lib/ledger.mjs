export function ledgerLine({ task, entry, code } = {}) {
  const title = (task && task.title) || '（未命名任务）';
  const args = ['add', '--phase', '派活', '--task', title];
  let mark = null;
  let abnormal = false;

  if (!entry) {
    mark = 'needs-you';
    abnormal = true;
    args.push('--result', '日志里一条记录都没有，派活可能没真正开跑，请人工确认');
    args.push('--evidence', 'memory/log.jsonl 最后一条');
  } else if (entry.ok === false) {
    mark = 'needs-you';
    args.push('--result', '通道报告 ok=false，原因见 memory/log.jsonl，本行不做成败判定');
    args.push('--evidence', 'memory/log.jsonl 最后一条');
  } else if (code !== 0 && code !== undefined && code !== null) {
    mark = 'needs-you';
    args.push('--result', `命令返回 ${code}，成败以 memory/log.jsonl 最后一条为准`);
    args.push('--evidence', 'memory/log.jsonl 最后一条');
  } else {
    args.push('--result', '派活已记录，成败以 memory/log.jsonl 最后一条为准');
    args.push('--evidence', 'memory/log.jsonl 最后一条');
  }

  return { args, mark, abnormal };
}