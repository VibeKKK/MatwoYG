/**
 * 引文能不能落地：父审写「lib/x.mjs:244」时，那一行到底存不存在。
 *
 * 为什么值得单独一个模块：机械闸门原先只检查「理由里有没有文件:行 的形状」，
 * 于是编造行号也能过 —— 形状对、内容假。这一步只需读文件、比行数，成本微秒级，
 * 却能挡住最省事的一种编造（对着形状写一个看起来合理的行号）。
 *
 * 边界：只验「这一行存在」，不验「这一行的内容与你的说法一致」——后者必须读语义，
 * 属于父审/人工的事。宁可只做能确定的那一半，也不要假装验了全部。
 */
import fs from 'node:fs';
import path from 'node:path';

/** 取文本里第一个「文件:行」形状的引用。没有就返回 null。 */
const CITE = /([\w./-]+\.(?:mjs|js|cjs|ts|tsx|json|md|py|ya?ml|txt))(?::(\d+))?/;

export function firstCite(text) {
  // 先把反斜杠归一：Windows 路径与 Markdown 转义都爱用 \，正则里不该为此再写一套分支。
  const norm = String(text || '').split(String.fromCharCode(92)).join('/');
  const m = CITE.exec(norm);
  if (!m) return null;
  return { file: m[1].replace(/^[a-zA-Z]:[\\/]/, '').replace(/\\/g, '/').replace(/^\.\//, ''), line: m[2] ? Number(m[2]) : 0 };
}

/**
 * 检查一个引用是否落地。
 * @returns {{ ok: boolean, why?: string, lines?: number }}
 *   why: 'file-missing' 文件不在仓库里 / 'line-out-of-range' 行号超出文件长度
 *        / 'not-a-cite' 文本里没有引用
 */
export function checkCite(cwd, text, cache, extra = {}) {
  const files = Array.isArray(extra.files) ? extra.files.filter((f) => f && f.path) : [];
  let cite = firstCite(text);
  // 2026-11-28 实测：父审照着「左列是真实行号」的内联原文写「第 8 行是 …」，
  // 机械闸门只认「文件:行」，于是真核对过的理由被判成没引用。
  // 只有内联文件正好一份时，「第 N 行」才是唯一所指 —— 那时才替它补文件名。
  if (!cite) {
    const m = /第\s*(\d+)\s*行/.exec(String(text || ''));
    if (m && files.length === 1) cite = { file: files[0].path, line: Number(m[1]) };
  }
  if (!cite) return { ok: false, why: 'not-a-cite' };
  // 裸文件名（check.mjs）不该直接判「文件不存在」：先按内联清单的 basename 对，再试 lib/ 前缀。
  const cands = [cite.file];
  if (!cite.file.includes('/')) {
    for (const f of files) if (String(f.path).split('/').pop() === cite.file) cands.unshift(f.path);
    cands.push('lib/' + cite.file);
  }
  let lines = null;
  let abs = null;
  for (const cand of cands) {
    const a = path.resolve(cwd || process.cwd(), cand);
    if (cache && cache.has(a)) {
      const v = cache.get(a);
      if (v >= 0) { lines = v; abs = a; break; }
      continue;
    }
    try {
      // 去掉末尾换行再数，否则「文件实际 115 行」会被算成 116 —— 于是引用 :116 判通过。
      // 2026-12-04 实测：lib/check.mjs 的 wc -l = 115，split 得 116，`atwo audit "…check.mjs:116"`
      // 返回「✓ 过」，而这正是本模块该抓的那类错。trimEnd 后两者一致。
      lines = fs.readFileSync(a, 'utf8').trimEnd().split(/\r?\n/).length;
      if (cache) cache.set(a, lines);
      abs = a;
      break;
    } catch {
      if (cache) cache.set(a, -1);
    }
  }
  if (lines == null) return { ok: false, why: 'file-missing' };
  if (cite.line && cite.line > lines) return { ok: false, why: 'line-out-of-range', lines };
  return { ok: true, lines, file: abs ? path.relative(cwd || process.cwd(), abs).replace(/\\/g, '/') : cite.file };
}

/** 给提示/日志用的一句话解释。 */
export function explainCiteMiss(why, text) {
  const cite = firstCite(text);
  const at = cite ? cite.file + (cite.line ? ':' + cite.line : '') : '（文本里没有文件引用）';
  if (why === 'file-missing') return '理由里引用的文件不存在：' + at;
  if (why === 'line-out-of-range') return '理由里引用的行号超出文件长度：' + at;
  return '理由里没有可核对的「文件:行」：' + at;
}
