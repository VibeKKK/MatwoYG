// lib/task-split.mjs —— 把一个任务按「点名的文件」切成一串单文件任务。
// 实测：一个 patch 任务塞 2 个文件必超 Max turns (24)，单文件 43–156s 全过。
// 「一个任务一个文件」不能只靠人记，这里把它变成可复算的纯函数：
// 不读文件、不碰 cwd、不 import 项目里别的模块，同一份任务文本永远得到同一份切分。

// 扩展名白名单与 lib/fanout-run.mjs 的 CITE_RE 一致。
// 目录层级可为 0（根目录文件），右边界避免把 lib/a.mjs 的后半截 a.mjs 也算一个。
const PATH_RE = /(?:^|[\s（(「"'、,，])((?:[\w.@-]+\/)*[\w.@-]+\.(?:mjs|js|cjs|ts|json|md|py|yml|yaml))(?![\w.\/])/g;

export function planTaskSplit(task) {
  const text = typeof task === 'string' ? task : String(task == null ? '' : task);

  PATH_RE.lastIndex = 0;
  const found = [];
  for (const m of text.matchAll(PATH_RE)) {
    if (!found.includes(m[1])) found.push(m[1]);
  }
  // 后缀去重：a.mjs 是 lib/a.mjs 的后缀时只留长的那个。
  const paths = found.filter((p) => !found.some((q) => q !== p && q.length > p.length && q.endsWith(p)));

  if (paths.length <= 1) {
    return {
      split: false,
      why: paths.length ? '只点了 1 个文件：' + paths[0] : '没点名具体文件，无从拆',
      parts: [task],
    };
  }

  const n = paths.length;
  const parts = paths.map((p) =>
    '【本次只改这一个文件：' + p + '】' + '\n' +
    text + '\n' +
    '【范围约束】只允许改 ' + p + '。别的文件一个字节都不要动 —— 其它文件由另外的 ' + (n - 1) + ' 个任务分别负责。' + '\n' +
    '如果你认为必须改别的文件才能完成，就停下来在回答里说清楚「要改哪个文件、为什么」，不要动它。'
  );

  return { split: true, why: '点了 ' + n + ' 个文件：' + paths.join(', '), parts };
}

export function summarizeSplit(plan) {
  if (!plan || !plan.split) return '不拆：' + ((plan && plan.why) || '');
  const paths = String(plan.why || '').replace(/^点了 \d+ 个文件：/, '').split(', ');
  return '拆成 ' + plan.parts.length + ' 个任务（' + paths.join(' / ') + '）—— 各自只改一个文件';
}
