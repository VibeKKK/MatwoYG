// lib/fanout.mjs —— 父会话 / 子会话：一个父派 N 个子干，子不看彼此，父逐个审。
// 设计约束（都是实测逼出来的，别改）：
//   1. 子会话必须独立上下文 —— 共享上下文等于一条会话，切了没有意义。
//   2. 父会话只做三件事：切分、审、汇总。父不代替子干活（父干活时子就白跑了）。
//   3. 审查结果必须是机器码（PASS / REVISE），不接受「看起来不错」这种人话。
//   4. 子产物先落盘再审 —— 内存里的东西审完就没了，无法复判。
import fs from 'node:fs';
import path from 'node:path';

export const VERDICT = { pass: 'PASS', revise: 'REVISE', none: 'unreviewed' };

/** 子任务描述：每个子会话只拿到自己那一条 + 共通约束，彼此不知道对方存在。 */

/**
 * 把文件读成「带行号的原文」，给读不到本仓库的通道用（ollama / GUI 三通道）。
 *
 * 为什么需要它：这些通道没有本仓的 Read 权，逼它写「文件:行号」只会得到编的行号 ——
 * 那样的锚比没有更坏。而机械闸门恰好只认行号。于是它们永远过不了闸门，永远只能当废物通道。
 * 解法不是放宽闸门（那是自欺），是**把该读的那几行替它读出来**：它负责判断，读文件这件事由有权限的一方做。
 *
 * 上限按总字符算，超了就把剩下的文件记进 truncated，并且在提示词里明说略过了几个 ——
 * 让它知道「我没看到全部」，而不是以为「没写的就是不存在」。
 */
export function inlineFiles(paths, opts = {}) {
  const cwd = opts.cwd || process.cwd();
  const cap = Number(opts.cap) || 12000;
  const out = [];
  let used = 0;
  let truncated = 0;
  let cut = 0;
  for (const rel of paths || []) {
    const clean = String(rel || '').replace(/\\/g, '/').trim();
    if (!clean) continue;
    let text = '';
    try { text = fs.readFileSync(path.resolve(cwd, clean), 'utf8'); } catch { truncated += 1; continue; }
    if (used + text.length > cap) {
      // 剩余额度够切头尾时不再整份丢：父审宁可看到残缺的原文，也不能把缺失当成不存在。
      const avail = cap - used;
      if (avail < 6000) { truncated += 1; continue; }
      const tailBudget = Math.max(3000, Math.floor(avail * 0.3));
      const headBudget = Math.max(3000, avail - tailBudget);
      const headEnd = text.lastIndexOf('\n', headBudget);
      const tailNl = text.indexOf('\n', text.length - tailBudget);
      if (headEnd <= 0 || tailNl < 0 || headEnd >= tailNl) { truncated += 1; continue; }
      const headText = text.slice(0, headEnd);
      const tailText = text.slice(tailNl + 1);
      const headLines = headText.split('\n').length;
      const tailLines = tailText ? tailText.split('\n').length : 0;
      const omittedLines = text.split('\n').length - headLines - tailLines;
      if (tailLines === 0 || omittedLines <= 0) { truncated += 1; continue; }
      const sliced = headText + '\n' + tailText;
      out.push({ path: clean, text: sliced, omitted: { afterLine: headLines, lines: omittedLines } });
      used += sliced.length;
      cut += 1;
      continue;
    }
    used += text.length;
    out.push({ path: clean, text });
  }
  // 数组上带一份计数：buildChildPrompt 拿到的是 files 本身，不是这个返回对象。
  out.truncated = truncated;
  out.cut = cut;
  return { files: out, truncated, cut, chars: used };
}
/**
 * PRD 里出现真实路径 → 子会话会把它当「要读的东西」而不是「要写的东西」，
 * 于是回一段「我看了这个文件，它大概是……」—— 交付物没了。
 * 2026-11-2x 实测多次：任务里带 `D:\ai project\ai team work\lib\x.mjs` 的子会话 4/4 只读不写。
 * 判据只用两件事：绝对路径形态（盘符 / /d/ 风格），或「这个相对路径在 cwd 下真的存在」。
 * 不靠猜关键词 —— 猜会把 `lib/foo.mjs` 这种「命名约定」也判死。
 */
const ABS_PATH_RE = /^(?:[A-Za-z]:(?!\/\/)[\\/]|\/[a-z]+\/)/i;
const PATHLIKE_RE = /[\\/]/;
// 带空格的绝对路径（`D:\ai project\ai team work\lib\x.mjs`）按空白切词会碎掉，
// 所以先按「盘符 + 直到某个扩展名」整段捞一次，再逐词补相对路径。
const ABS_PATH_INLINE_RE = /[A-Za-z]:(?!\/\/)[\\/][^\n"'`|<>]*?\.[A-Za-z0-9]{1,8}/g;
const URL_RE = /https?:\/\/[^\s`'"）)】]+/gi;

export function checkTaskPaths(task, { cwd = process.cwd(), exists = fs.existsSync, limit = 5, strict = false } = {}) {
  const hits = [];
  const seen = new Set();
  // URL 里也有 `x://` 与 `a/b`，先摘掉再判，否则 `https://example.com/a/b` 会被当成盘符路径。
  const text = String(task == null ? '' : task).replace(URL_RE, ' ');
  for (const m of text.match(ABS_PATH_INLINE_RE) || []) {
    const token = m.trim().replace(/[.。]+$/, '');
    if (!token || seen.has(token)) continue;
    seen.add(token);
    hits.push({ token, kind: 'absolute', suggest: 'PATH_A' });
  }
  const tokens = text.split(/[\s`'"（）()「」【】,，、：:；;]+/);
  for (const raw of tokens) {
    const token = raw.replace(/^[.]+/, '.').replace(/[.。]+$/, '').replace(/[)\]}>,]+$/, '');
    if (!token || token.length < 4 || seen.has(token)) continue;
    let kind = null;
    if (ABS_PATH_RE.test(token)) kind = 'absolute';
    else if (PATHLIKE_RE.test(token) && /\.[A-Za-z0-9]{1,8}$/.test(token)) {
      try { if (exists(path.join(cwd, token))) kind = 'existing'; } catch { /* 路径非法，当普通词 */ }
    }
    if (!kind) continue;
    seen.add(token);
    hits.push({ token, kind, suggest: path.basename(token) === token ? 'FILE_A' : 'PATH_A' });
    if (hits.length >= limit) break;
  }
  const trimmed = hits.slice(0, limit);
  // 2026-12-06 改语义：过去这里是硬拦（ok = 没命中）。查 .atw/jobs 发现 22 次 fanout
  // 失败里 7 次（32%）是它拦下的正常活 ——「改 lib/lock.mjs 的锁逻辑」这种任务本来就要
  // 点名文件，硬拦等于把最常见的用法判死。现在默认只提醒（ok 恒真），加 strict 才拦。
  const clean = trimmed.length === 0;
  const ok = strict ? clean : true;
  return {
    ok,
    clean,
    hits: trimmed,
    why: clean
      ? '任务文本里没有真实路径'
      : (strict
        ? '任务文本里有 ' + trimmed.length + ' 处真实路径，子会话会去读它而不是写它'
        : '任务文本里有 ' + trimmed.length + ' 处真实路径（提醒：子会话可能去读而不是写）'),
    hint: clean ? '' : '想让它明确「改这个文件」，就在任务里写「改 X，不要只读 X」；要恢复硬拦加 --strict-paths',
  };
}

export function buildChildPrompt(task, index, total, note, files, projectBrief) {
  return [
    `你在为一个父会话干活。这是第 ${index + 1} / ${total} 个子任务，你看不到其他子任务，也不需要问它们。`,
    '',
    '## 任务',
    task,
    ...(String(projectBrief || '').trim()
      ? ['', '## 这个仓库已经定了什么（跨模块契约，必须遵守）', String(projectBrief).trim(), '', '这些不是建议：上一批模块的接口已经按这个写完了。你要用它们，就按这里写的名字与签名用；要改它们，在 ANSWER 里写一行「建议改契约：<哪一条>、<为什么>」，不要自己动手改。']
      : []),
    ...(note ? ['', '## 上一轮被打回，父会话的理由（必须消除它，不要辩解）', String(note).trim(), '', '这一轮要求：关键结论必须自己去读源码核对，EVIDENCE 写出你实际读到的原文。'] : []),
    '',
    '## 输出格式（严格照抄标签，父会话按标签解析，格式不对等于没交）',
    'ANSWER:',
    '<结论，一到三行，能给数字就给数字>',
    'EVIDENCE:',
    '<你是从哪个文件的哪一行/跑了什么命令看出来的>',
    'FALSIFY:',
    '<如果我错了，最可能错在哪 —— 必须是一条别人能去查的具体断言>',
    '  该写的样子：明说「我赌的是某处某行的内容其实不是我以为的那样」，让人翻得到。',
    '  不该写的样子：「可能有理解偏差」「如有错误请指正」—— 这种话核不了，等于没写。',
    '  别抄上面尖括号里的字，也别照抄任务里出现的路径 —— 写你自己真核到的。',
    '',
    '## 硬要求：引用（2026-11-29 起强制）',
    '- EVIDENCE 或 FALSIFY 里，至少要有一处写成「文件路径 + 冒号 + 行号」的引用（格式示范：lib/your-file.mjs:104 —— 这只是形状，路径与行号必须是你自己核到的）。',
    '- 只写「某文件里」「相关代码」不算引用；没有行号的产物会被机械判据直接判重做，连父审都到不了。',
    '- 给了内联文件时，行号就写在左列，照着抄真实行号 —— 编一个行号比不写更糟，核对会当场发现文件里没那一行。',
    '- 实在拿不到行号（看不到文件、也没有内联原文），就在 ANSWER 写「不确定（原因）」，不要伪造引用。',
    '',
    ...(Array.isArray(files) && files.length ? [].concat(
      ['', '## 这几个文件已经替你读出来了（左列就是真实行号）',
        'EVIDENCE 里引用时，写「第 16 行」这样的说法即可（只有一个文件时不写文件名也算数）。',
        '不要照抄这两行说明文字，也不要把「路径」「行号」这些词写进答案 —— 照抄会被当成没读。', ''],
      files.flatMap((f) => {
        const lines = String(f.text || '').split('\n');
        const omitted = f.omitted;
        const rows = ['### ' + f.path];
        lines.forEach((line, i) => {
          if (omitted && i === omitted.afterLine) rows.push(' '.repeat(5) + ' | … 中间省略 ' + omitted.lines + ' 行 …');
          const n = i + 1 + (omitted && i >= omitted.afterLine ? omitted.lines : 0);
          rows.push(String(n).padStart(5) + ' | ' + line);
        });
        rows.push('');
        return rows;
      }),
      (files.truncated || files.cut) ? ['（有 ' + (files.truncated || 0) + ' 个文件因为体积被略过，别假装读过它们；另有 ' + (files.cut || 0) + ' 个太大，只给了头尾，中间没给）', ''] : [],
    ) : []),
    '## 纪律',
    '- 不确定就写「不确定（原因）」，不要编数字。编错的答案比不答更贵。',
    '- 只回答任务问的，不要顺手改代码、不要写文件。',
  ].join('\n');
}

/** 父会话的审查提示：拿到全部子产物，逐个判 PASS / REVISE。 */
export function buildReviewPrompt(task, children, note, refsText, impactText, opts = {}) {
  // 父审通道能不能读仓库，决定「核对」这件事在提示词里怎么写。
  // 2026-11-19：GUI / HTTP 通道的 Read 在它自己那个工作区，读不到本仓库；
  // 提示词却写着「你必须真的去读那一行」，于是它要么回「请提供文件」，要么凭印象认可。
  // 缺省 true = 维持原行为（CLI 通道），只有明确声明读不到时才走另一套措辞。
  const canRead = opts.canRead !== false;
  // 2026-11-28 实测事故：给了 --inline-files，子会话能引行号，父审却回「这一行没人替我读过，无法核对」
  // → 两个子会话都被降级成 unrevd。根因是内联原文只进了子会话提示词，父审一个字都没拿到。
  // 父审没有 Read 权时，内联原文就是它唯一的核对依据，必须一起给。
  const files = Array.isArray(opts.files) ? opts.files.filter((f) => f && f.path) : [];
  // 2026-12-07 实测事故：树/折叠表模式下父审手里是「核验结果表」（每行 ✓/✗ 由本地程序算的），
  // 提示词却仍走「没人替你读过原文」那一支 —— deepseek 父审把三条正确引文判成
  // 「没有任何引文被内联，无法核对」，三个子会话全 REVISE。表本身就是核对结论，
  // 不能再让它拿「没有原文」当理由，只能拿 ✗ 的行说话。
  const foldTable = opts.foldTable === true;
  // 读不到仓库 + 没有内联原文 = 这个审根本没料可核。
  // 这种时候必须让它说出来（判 REVISE / unreviewed），而不是拿「文件不存在」当理由糊过去。
  const hasRefs = String(refsText || '').trim().length > 0;
  // 编队后产物来自不同通道：云端高质与本地 8B 粗活的可信度不同，父审必须知道来源。
  const laneTag = (c) => {
    const l = c && c.lane;
    if (!l) return '';
    const weak = l === 'ollama' ? '，本地小模型，可信度低 → 重点核对 EVIDENCE' : '';
    return '（通道：' + l + weak + '）';
  };
  // 父审提示会被当作命令行参数或 stdio 传递，长到一定程度就既贵又超限（Windows 单条命令约 32767 字符）。
  // 只截「交付正文」，且明确写着截了多少字 —— 让父审知道有东西被截了，不要据此判 PASS。
  const CAP_ANSWER = 3000;
  const CAP_EVIDENCE = 2500;
  const cut = (s, cap) => {
    const x = String(s || '');
    if (x.length <= cap) return x;
    return x.slice(0, cap) + `\n…（此处截断，原文另有 ${x.length - cap} 字没显示；不要因为看不到就判 PASS）`;
  };
  const body = children.map((c, i) => [
    `### 子会话 #${i + 1}（id: ${c.id}）${laneTag(c)}`,
    'ANSWER: ' + (cut(c.answer, CAP_ANSWER) || '(空)'),
    'EVIDENCE: ' + (cut(c.evidence, CAP_EVIDENCE) || '(空)'),
  ].join('\n')).join('\n\n');
  return [
    '你是父会话，只做审查，不要重做任务。',
    '',
    '## 原始任务',
    task,
    '',
    '## 子会话交上来的东西',
    body,
    '',
    ...(String(refsText || '').trim()
      ? [
        '## 有人已经替你把被引用的行读好了（下方原文即真实文件内容）',
        '先拿 EVIDENCE 跟这里的原文比对：引用的行号下根本不是你声称的内容 = 证据捏造，直接 REVISE。',
        '这里面没列到的行，你仍然必须自己 Read 核对。',
        '但已经列在下面的行，不要再 Read —— 那是在重复劳动，直接比对即可（省下的时间就是验收带宽）。',
        '',
        String(refsText).trim(),
        '',
      ]
      : []),
    ...(files.length
      ? [
        '## 这几个文件已经替你读出来了（左列是真实行号，右边就是文件原文）',
        'EVIDENCE 里的行号必须与下面的原文逐字对得上；对不上的，就是证据捏造。',
        'reason 里的引用必须写成 `lib/x.mjs:16` 这种（文件名+冒号+行号），后面跟上你比对到的原文片段；',
        '只写「第 16 行」机械闸门认不出来，会被判成没引用（这是硬格式，不是建议）。',
        '',
      ].concat(
        files.flatMap((f) => ['### ' + f.path, ...String(f.text || '').split('\n').map((line, i) => String(i + 1).padStart(5) + ' | ' + line), '']),
        [''],
      )
      : []),
    ...(String(impactText || '').trim()
      ? [
        '## 这次改动波及谁（依赖图算出来的，不是模型猜的）',
        String(impactText).trim(),
        '',
        '判据：子会话如果动了上面某个文件，它必须说明「这些依赖点会不会被这次改动弄坏」。',
        '一个字都没提 = 影响面没交代，这是判 REVISE 的理由之一（不是唯一理由，也不是必判的理由）。',
        '',
      ]
      : []),
    // 仓库地图（2026-11-30 加，吸收 Aider 的做法）：
    // 没有 Read 权的父审（trae / workbuddy / doubao / ollama）手里只有子会话的自述，
    // 它连「这个文件在系统里是什么位置」都不知道，于是只能凭印象放行。
    // 地图补的是「结构」不是「代码」：几百 token，换一个能拿来判影响面的骨架。
    ...(String(opts.repoMap || '').trim()
      ? [
        '## 仓库地图（机器扫出来的结构，不是模型印象）',
        '文件后面的 ←N 是被依赖次数：越大表示越多东西靠它，改它的风险越高。',
        '判据：子会话动了高依赖（←10 以上）的文件却一句影响面都没交代 = 判 REVISE 的理由之一。',
        '注意：这张图按预算截断了，图里没有不等于文件不存在 —— 只能用「图里有」判影响面，不能用「图里没有」判捏造。',
        '',
        String(opts.repoMap).trim(),
        '',
      ]
      : []),
    ...(canRead ? [
      '## 你有核对权（必须用）',
      '你可以用 Read 工具读仓库文件（当前工作目录就是仓库根），但不能改任何文件 —— 只读。',
      'EVIDENCE 声称的「某文件某行」，你必须真的去读那一行再判，不许凭印象认可。',
      'reason 里要写出你实际读到的内容片段（例如 EXIT = { ok: 0, usage: 2, ... }），',
      '写不出实际读到的内容，或那一行根本对不上，就判 REVISE，理由必须写成「<文件>:<行> —— 我读到的是 …」。',
      '只写「证据未能核对」不带位置的票会被闸门降级成没结论（2026-11-28 实测：格式不合规 = 白审一遍）。',
      '',
      '## 你要判断的',
      '1. ANSWER 是否直接回答了任务问的东西；',
      '2. EVIDENCE 是否可核对 —— 判据是你自己读到了对得上的内容，不是它自称有行号；',
    ] : [
      '## 你没有工具，别假装有',
      '你读不到这个仓库：没有文件系统、没有命令、没有 Read 工具。它的代码在你的机器之外。',
      '所以不要回「请提供文件」「我无法访问仓库」「建议你自己核对」——这些话等于没投票，比投错票更没用。',
      ...(foldTable
        ? ['## 你手里的核验结果：本地程序逐字核对过（不是模型判断）',
          '子会话交上来的每一处引用，都已经由本地程序对着真实文件逐字核过一遍，结果就是上面那些行：',
          '  ✓ 「引文」 = 这一行真的存在，而且引文逐字就在这一行上 —— 已经核对完了，不是自称。',
          '  ✗ excerpt-elsewhere@N = 引文确实在文件里，但在第 N 行，不是它写的那个行号（行号写错）。',
          '  ✗ file-missing = 它引的文件不存在。',
          '  ✗ excerpt-missing = 引文在这个文件里找不到（可能是编的）。',
          '  ✗ cite-only = 只给位置没抄原文 —— 没东西可核。',
          '判据：',
          '  · ✓ 的行不许以「没人替我读过」「没有内联原文」为理由判 REVISE —— 那些行已经被程序核对完了；',
          '  · 要判 REVISE，必须指出哪一行是 ✗、错在哪（行号错 / 引文不在），或 ANSWER 根本没回答任务；',
          '  · 只写「这一行没人替我读过，无法核对」会被闸门降级成没结论，等于白审一遍。']
        : (hasRefs || files.length)
        ? ['你唯一的证据，就是上面内联的原文（「已经把被引用的行读好了」或「这几个文件已经替你读出来了」）—— 判断全部留在本提示词内。',
          files.length
            ? '这几个文件是完整内联的：对着左列行号逐字比对，能核对就判 PASS 或按真问题判 REVISE，不许以「没人替我读」为理由降级。'
            : '只内联了被引用的那几行：只按这几行判，没列到的行不要假装核对过。']
        : ['这一次连原文都没人替你读 —— 上面没有「有人已经替你读好了」那一段。',
          '也就是说：这些 EVIDENCE 一条都无法核对。真实情况就是这样，不要假装核对过。',
          '按下面第 2 条判，理由写清「没有任何引文被内联，无法核对」。']),
      '',
      '## 你要判断的',
      '1. ANSWER 是否直接回答了任务问的东西；',
      '2. EVIDENCE 是否可核对 —— 判据是这条引文逐字出现在上面的原文里，不是它自称有行号；',
      '   引的行没出现在原文里 → 判 REVISE，但理由必须从它引的那个「文件:行」写起，写清你拿到的是什么：',
      '   例：lib/x.mjs:15 —— 内联原文第 15 行是 const a = 1，不是它写的 init，这一行不存在。',
      '   只写「这一行没人替我读过，无法核对」会被闸门降级成没结论（这句话没有位置，落不了地核对）。',
      '   所以位置必须写上，再写不对在哪。不要猜它是对的；',
    ]),
    '3. 各子会话之间若互相矛盾，必定至少一方是错的：在矛盾的那几条里，谁的证据更强（带文件名+行号或命令输出）谁 PASS，证据弱的一方判 REVISE。',
    '   若产物标注了通道（例如 ollama），它来自本地小模型：证据必须比云端更硬才放过，宁可判 REVISE 让它重做。',
    '   —— 不要因为「存在矛盾」就把正确答案一起毙掉：把对的一起毙掉，等于这次分发白跑。',
    '',
    // 运行中追加的指令：人在/人在看的 AI 往 notes.md 里写一句，父审必须照办。
    // 这是「可转向」的唯一实现方式 —— 派活一旦发出去就收不回，只能让下一环吸收新要求。
    ...(String(note || '').trim()
      ? ['## 父批注（运行中追加，优先级高于原任务）', String(note).trim(), '']
      : []),
    '## 输出格式（只输出 JSON 数组，不要任何解释文字）',
    '[{"id":"子会话 id","verdict":"PASS 或 REVISE","reason":"一句话，指出问题在哪"}]',
  ].join('\n');
}

/** 解析子产物。标签缺失时退回整段文本 —— 宁可交给父会话看原始文本，也不要静默丢。 */
export function parseChildOutput(text) {
  const raw = String(text || '').trim();
  if (!raw) return { answer: '', evidence: '', malformed: true };
  // 只认行首的标签：2026-11-24 实测 8B 会在 EVIDENCE 里写「第 141 行用了 /^…\nFALSIFY:\s*(.+)$/m」，
  // 那个换行后的 FALSIFY: 被当成真标签 → 证据被从中间切断、后半截冒充成反证。
  const tagAt = (name) => { const m = raw.match(new RegExp('^[ \\t]*' + name + '\\s*[:：]', 'im')); return m ? m.index : -1; };
  const a = tagAt('ANSWER');
  const e = tagAt('EVIDENCE');
  const f = tagAt('FALSIFY');
  if (a >= 0 && e > a) {
    const at = (i) => raw.indexOf(raw.slice(i).match(/[:：]/)[0], i) + 1;
    const answer = raw.slice(at(a), e).trim().replace(/^$/, '');
    // FALSIFY 在 EVIDENCE 之后时，EVIDENCE 必须切到它之前 —— 否则反证会被当成
    // 证据的一部分，父会话读到的「证据」里混着自己的反驳。
    const evEnd = f > e ? f : raw.length;
    const evidence = raw.slice(at(e), evEnd).trim();
    const falsify = f > e ? raw.slice(at(f)).trim() : '';
    return { answer: clean(answer), evidence: clean(evidence), falsify: clean(falsify), falsifyEmpty: !clean(falsify), malformed: !answer };
  }
  return { answer: clean(raw).slice(0, 600), evidence: '', falsify: '', falsifyEmpty: true, malformed: true };
}

const clean = (s) => String(s).replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim();

/** 父会话回填 id 的方式五花八门（实测 glm 会回 "子会话 #2" 而不是 c2）。
 *  归一：精确 id → 序号（#N / 子会话 N）→ 子串包含。归不出来的一律 unreviewed。 */
function normId(raw, ids) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return null;
  const exact = ids.find((id) => s === String(id));
  if (exact) return exact;
  const num = s.match(/#\s*(\d+)/) || s.match(/第\s*(\d+)\s*个子会话/) || s.match(/^子会话\s*(\d+)$/);
  if (num) {
    const n = Number(num[1]);
    if (Number.isInteger(n) && n >= 1 && n <= ids.length) return ids[n - 1];
  }
  const lower = s.toLowerCase();
  return ids.find((id) => lower.includes(String(id).toLowerCase())) || null;
}

/** 一行文字里是否点了某个 id 的名（允许「child-1」「子会话 #1」「第 1 个子会话」三种写法）。
 * 2026-11-29 新增：原来判定「这条票是不是在回答这个 id」用的是 String(text).includes(id) 字面匹配，
 * 而 8B 会把 id 写成「子会话 #1」—— normId 能归一化、字面 includes 认不出，于是补票真的补到了
 * 却被全扔（实测 asked:4 / got:0，同一目录 REVIEW-RAW.md 里躺着 4 条合法 JSON 票）。
 * 这是本项目第 4 例「判据误杀正确输出」，所以这里的判据必须和 normId 用同一套写法认知。 */
function mentionsId(line, id) {
  const s = String(line == null ? '' : line);
  if (s.includes(String(id))) return true;
  const n = String(id).replace(/\D+/g, '');
  if (!n) return false;
  const esc = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp('(?:#\\s*' + esc + '(?![0-9])|子会话\\s*#?\\s*' + esc + '(?![0-9])|第\\s*' + esc + '\\s*个子会话)').test(s);
}

/** 原文里每个 id 各被点名几次（按 normId 归一化后计数）。
 * 用途：判断「补问回来的票是不是真的在回答这一条」。次数 === 1 才算一对一；
 * 归一化后两条撞到同一个 id（模型重复回答同一条）就记 2，那一律不收 —— 给错票比漏票更坏。 */
export function countIdHits(text, ids) {
  const raw = String(text || '');
  const hits = new Map((ids || []).map((id) => [id, 0]));
  const lo = raw.indexOf('[');
  const hi = raw.lastIndexOf(']');
  if (lo >= 0 && hi > lo) {
    try {
      const arr = JSON.parse(raw.slice(lo, hi + 1));
      if (Array.isArray(arr)) {
        for (const x of arr) {
          const id = normId(x && x.id, ids || []);
          if (id && hits.has(id)) hits.set(id, hits.get(id) + 1);
        }
        return hits;
      }
    } catch { /* 落到按行 */ }
  }
  for (const id of hits.keys()) {
    if (raw.split('\n').some((l) => mentionsId(l, id))) hits.set(id, 1);
  }
  return hits;
}

/** 解析父审查结果。只认机器码；认不出的一律 unreviewed，绝不默认 PASS。 */
export function parseReview(text, ids) {
  const raw = String(text || '');
  const lo = raw.indexOf('[');
  const hi = raw.lastIndexOf(']');
  if (lo >= 0 && hi > lo) {
    try {
      const arr = JSON.parse(raw.slice(lo, hi + 1));
      if (Array.isArray(arr)) {
        const taken = new Set();
        return ids.map((id) => {
          const hit = arr.find((x) => x && !taken.has(x) && normId(x.id, ids) === id);
          if (!hit) return { id, verdict: VERDICT.none, noVote: true, reason: '父会话没有对这条给票' };
          taken.add(hit);
          const v = String(hit.verdict || '').toUpperCase();
          const verdict = v === 'PASS' ? VERDICT.pass : v === 'REVISE' ? VERDICT.revise : VERDICT.none;
          return { id, verdict, reason: clean(hit.reason || '') };
        });
      }
    } catch { /* 落到下面按行兜底 */ }
  }
  return ids.map((id) => {
    const line = raw.split('\n').find((l) => mentionsId(l, id));
    if (!line) return { id, verdict: VERDICT.none, noVote: true, reason: '父会话没有对这条给票' };
    const v = /REVISE|驳回|重做/i.test(line) ? VERDICT.revise : /PASS|通过/i.test(line) ? VERDICT.pass : VERDICT.none;
    return { id, verdict: v, reason: clean(line) };
  });
}

/** 机器汇总：父会话的结论能不能放行，由这里算，不由父自己说。 */
export function summarizeFanout(reviews) {
  const counts = { PASS: 0, REVISE: 0, unreviewed: 0 };
  for (const r of reviews) {
    if (r.verdict === VERDICT.pass) counts.PASS++;
    else if (r.verdict === VERDICT.revise) counts.REVISE++;
    else counts.unreviewed++;
  }
  const value = counts.REVISE > 0 ? -1 : counts.unreviewed > 0 ? 0 : 1;
  return {
    value,
    state: value === 1 ? 'ACCEPT' : value === -1 ? 'REVISE' : counts.unreviewed === reviews.length ? 'unreviewed' : 'partial',
    counts,
    total: reviews.length,
  };
}

/** 降级票的说明（显示层用，判定一个字不动）。
 *
 * 2026-12-01 缘起：`.atw/jobs` 里那条真实日志 ——
 *   「父审判了 REVISE 但理由里没有可核对的「文件:行」，降级为没结论
 *     （原话：这一行没人替我读过，无法核对）」
 * 父审已经读了、也已经判了，只是它诚实地说「我核对不了」，于是被降级。
 * 而 summarizeFanout 把它和「父审压根没回」一起算进 unreviewed，
 * 屏幕上就成了「2 没票」—— 读者以为父审什么都没干。
 *
 * 降级票仍然不算数（noVote）、仍然会被补问，这点是对的，不动。
 * 这里只把已经存在的 downgraded 字段翻成人话。
 */
export function downgradedNote(reviews) {
  // 2026-12-06 改：REVISE 不再降级成「没结论」，改成 weak（弱证据，照常算重做）。
  // 老字段 downgraded 仍认，兼容旧账本复盘。
  const weak = (reviews || []).filter((r) => r && (r.weak || r.downgraded));
  if (!weak.length) return '';
  const kinds = [...new Set(weak.map((r) => r.weakWhy || r.downgraded))];
  return '（其中 ' + weak.length + ' 张是弱证据（父审说了但没给「文件:行」），仍然算重做：'
    + kinds.join(' / ') + '）';
}

/** 落盘：父目录 + 每个子会话一个文件，审完还要能复判。 */
export function writeFanout(dir, { task, children, reviews, summary, meta, merged, reviewRaw }) {
  fs.mkdirSync(dir, { recursive: true });
  const lines = [];
  lines.push('# fanout 记录', '', '- task: ' + task, '- 子会话数: ' + children.length, '- 汇总: ' + summary.state + '（' + JSON.stringify(summary.counts) + '）', '');
  // 谁审的必须是一眼看得到的字段，不能只躺在 meta JSON 里 —— 同源自审与异源评审
  // 的结论可信度差一个档，读产物的人不该靠解析 JSON 才知道这件事。
  if (meta && meta.reviewLane) {
    lines.push('- 父审: ' + meta.reviewLane + (meta.homogeneous === false ? '（异源）' : '（同源 —— 主力与评审是同一家）'), '');
    // 退回也要写：2026-11-18 之前「想异源但通道起不来」会静默退回主力 ask，
    // 而标签仍印着那条通道的名字 —— 读产物的人以为异源，实际是自审。
    if (meta.reviewFallback) lines.push('- 父审退回: 本想要 ' + (meta.reviewWanted || '?') + '，起不来（' + String(meta.reviewFallback).slice(0, 120) + '）→ 实际用 ' + meta.reviewLane + ' 主力通道，同源', '');
  // 静态猜的异源要标出来：没有实测记录时「异源」只是「换了一家」，别让人当成验过的。
  if (meta.reviewSource === 'static') lines.push('- 父审依据: 静态推测（台账里没有这条通道的实测记录；只等 90s，拿不到就退回主力自审并在下面留痕）', '');
  }
  // 重做账要印在人看得见的地方（2026-12-03）：一次通过率是这套东西唯一的生产力指标，
  // 只躺在 meta JSON 里等于没人会去算它 —— 而算不出来，就永远只能用「感觉快多了」回答。
  if (meta && meta.rework) {
    const rw = meta.rework;
    lines.push('- 重做: ' + rw.rounds + ' 轮 · 首轮过 ' + rw.firstPass + '/' + rw.total + ' → 末轮过 ' + rw.finalPass + '/' + rw.total
      + (rw.recovered.length ? ' · 救回 ' + rw.recovered.join(',') : ' · 一份没救回')
      + (rw.worsened.length ? ' · 改坏了 ' + rw.worsened.join(',') : ''), '');
  }
  if (meta) lines.push('- meta: ' + JSON.stringify(meta), '');
  // 父审错误必须落盘：2026-11-16 一次 6 片跑出 3 条「父审没给票」，因为原始输出没留，
  // 事后无法区分「父审漏答」「解析失败」「调用失败」—— 可观测性缺口比 bug 更贵。
  if (summary && summary.error) lines.push('- 父审错误: ' + summary.error, '');
  for (const c of children) {
    lines.push('## ' + c.id, '', '- verdict: ' + (reviews.find((r) => r.id === c.id) || {}).verdict,
      '- reason: ' + ((reviews.find((r) => r.id === c.id) || {}).reason || ''),
      '- elapsedMs: ' + c.elapsedMs,
      // 没给反证的一路，父会话必须自己去看原文 —— 这个信号要比「有没有结论」更显眼。
      '- FALSIFY: ' + (c.falsify ? '有' : '没给（这路得自己核原文）'),
      '', 'ANSWER:', c.answer || '(空)', '', 'EVIDENCE:', c.evidence || '(空)', '',
      'FALSIFY:', c.falsify || '(没给反证 —— 可信度只能靠证据本身撑)', '');
    fs.writeFileSync(path.join(dir, c.id + '.md'), ['# ' + c.id + (c.angle ? ' · 角度 ' + c.angle + (c.angleLabel ? '（' + c.angleLabel + '）' : '') : ''), '', 'ANSWER:', c.answer || '(空)', '', 'EVIDENCE:', c.evidence || '(空)', '', 'FALSIFY:', c.falsify || '(没给反证)', '', '--- raw ---', c.raw || ''].join('\n'), 'utf8');
  }
  if (merged && merged.text) {
    // 分片合订是机械拼装（不调 LLM）：谁说了什么原样保留，可复算。
    lines.push('## 机械拼装（分片合订 · 未调 LLM）', '', merged.text, '');
    fs.writeFileSync(path.join(dir, 'MERGED.md'), merged.text, 'utf8');
  }
  if (reviewRaw) {
    lines.push('## 父审原始输出', '', '见 REVIEW-RAW.md（原样保存，可复判）', '');
    fs.writeFileSync(path.join(dir, 'REVIEW-RAW.md'), String(reviewRaw), 'utf8');
  }
  fs.writeFileSync(path.join(dir, 'FANOUT.md'), lines.join('\n'), 'utf8');
  return path.join(dir, 'FANOUT.md');
}