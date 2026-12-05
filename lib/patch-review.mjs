// 补丁的独立审阅：合之前先派另一条通道读 diff，PASS 才放行。
//
// 为什么要审 diff 而不是审文件：
//   1. diff 天生带「文件:行号」（@@ -171,6 +171,8 @@），不需要模型自己找
//   2. 审全文件等于让它重读一遍整个项目，它会把早就存在的老问题当成本次的错
//   3. 内联整份文件会撞 12000 字符上限被截断，而截断后的判断「不算数」
//      —— 2026-12-01 那次误判就是这么来的：父审读的是片段，不是完整文件
//
// 判据只有两种：
//   PASS                  —— 可以合
//   REVISE: 文件:行 理由  —— 不合，让写手按这条重做一轮
// 认不出来（空回答 / 只说了「看起来不错」）一律算没票 —— 没票不合。
// 宁可卡住让人看，也不放一份没人读过的补丁进主仓库。

// 24000 字符约等于 6000 token，超过这个数审阅模型会开始丢细节。
const MAX_DIFF_CHARS = 24000;

// 两种判据：PASS 与 REVISE；第三种（认不出）一律算没票。
// 只有两种判据；第三种一律算没票，宁可卡住也不放过。
export const REVIEW_MARKS = { PASS: 'PASS', REVISE: 'REVISE' };

// 超了就明说超了多少，不静默丢 —— 静默丢是这个项目里最常见的假绿来源。
/** 把补丁文件内容截到可读长度，超了明说截了多少 —— 不要静默丢。 */
function clipDiff(diffText) {
  const text = String(diffText == null ? '' : diffText);
  if (text.length <= MAX_DIFF_CHARS) return { text, truncated: false, omitted: 0 };
  return {
    text: text.slice(0, MAX_DIFF_CHARS),
    truncated: true,
    omitted: text.length - MAX_DIFF_CHARS,
  };
}

/** 审阅提示词：只让它判断这份 diff，不许它重写。 */
export function buildReviewPrompt(task, diffText) {
  const clipped = clipDiff(diffText);
  const L = [];
  L.push('你在审一份准备合入的补丁。只判断，不要重写代码，不要给完整文件。');
  L.push('');
  L.push('## 任务原本要做什么');
  L.push(String(task == null ? '' : task));
  L.push('');
  L.push('## 这份补丁做了什么');
  L.push('```diff');
  L.push(clipped.text);
  L.push('```');
  if (clipped.truncated) {
    L.push('');
    L.push('（diff 太长，后面还有 ' + clipped.omitted + ' 个字符没给你看。只根据你看到的部分判断；'
      + '如果你认为没看到的部分可能有问题，就回 REVISE 并说明要人补看哪一段。）');
  }
  L.push('');
  L.push('## 怎么回答（只有这两种，不要别的话）');
  L.push('PASS');
  L.push('或者');
  L.push('REVISE: <文件>:<行号> <一句话理由>');
  L.push('');
  L.push('要求：');
  L.push('- 判 PASS 的条件是「这份 diff 没做错事」，不是「它做得漂亮」。');
  L.push('- 判 REVISE 必须给出「文件:行号」，行号要能在 diff 的 @@ 行里对得上。给不出具体位置就别判 REVISE，改判 PASS 并在下一行写「存疑：<什么没说清>」。');
  L.push('- 不要评论代码风格、命名、注释详略。只看：它有没有真的实现任务要求、有没有改坏别的地方、有没有引入明显的错。');
  return L.join('\n');
}

/** 解析回答。三种结果：pass / revise / novote。 */
export function parseReviewVerdict(text) {
  const raw = String(text == null ? '' : text).trim();
  if (!raw) return { verdict: 'novote', reason: '空回答', at: null };
  const first = raw.split(/\r?\n/).map((x) => x.trim()).filter(Boolean)[0] || '';
  if (/^PASS\b/i.test(first)) {
    const doubt = raw.split(/\r?\n/).map((x) => x.trim()).find((x) => /^存疑[:：]/.test(x));
    return { verdict: 'pass', reason: null, at: null, doubt: doubt ? doubt.replace(/^存疑[:：]\s*/, '') : null };
  }
  const m = first.match(/^REVISE\b[:：]?\s*(.*)$/i);
  if (m) {
    const body = m[1] || '';
    // 文件:行 —— 允许 path/to/x.mjs:171 这种
    const cite = body.match(/([\w./\\-]+\.[A-Za-z0-9]+):(\d+)/);
    if (!cite) return { verdict: 'novote', reason: '判了 REVISE 但没给「文件:行号」', at: null, raw: body.slice(0, 160) };
    return { verdict: 'revise', reason: body.replace(cite[0], '').trim() || null, at: { file: cite[1], line: Number(cite[2]) } };
  }
  return { verdict: 'novote', reason: '第一行既不是 PASS 也不是 REVISE', at: null, raw: first.slice(0, 160) };
}

/**
 * 派一路通道审 diff。
 * ask 由调用方注入（resolveAsk(lane) 返回的函数，签名 ask(prompt, opts)）。
 * 审阅失败（通道报错 / 超时 / 无回答）一律返回 novote —— 不合，但要说清是通道的问题。
 */
export async function reviewDiff({ ask, task, diffText, timeoutMs = 180000 } = {}) {
  if (typeof ask !== 'function') return { verdict: 'novote', reason: '没有可用的审阅通道', ms: 0 };
  const prompt = buildReviewPrompt(task, diffText);
  const t0 = Date.now();
  let answer = '';
  let err = null;
  try {
    const r = await ask(prompt, { timeoutMs });
    // 通道返回的形状不统一：字符串 / {text} / {answer} / {addedText}
    // addedText 是 codebuddy CLI 那一支实际返回的字段 —— 2026-12-05 实测返回
    // {"ok":true,"addedText":"收到","elapsedMs":11335,...}；只认 text/answer 时
    // 第一次真跑报「空回答」（补丁照样合了，因为那时 review 检查插错了位置）。
    answer = typeof r === 'string'
      ? r
      : (r && (r.addedText || r.text || r.answer || r.output || '')) || '';
  } catch (e) {
    err = (e && e.message) || String(e);
  }
  const ms = Date.now() - t0;
  if (err) return { verdict: 'novote', reason: '审阅通道报错：' + String(err).slice(0, 160), ms, answer: answer.slice(0, 400) };
  const parsed = parseReviewVerdict(answer);
  return { ...parsed, ms, answer: answer.slice(0, 400) };
}
