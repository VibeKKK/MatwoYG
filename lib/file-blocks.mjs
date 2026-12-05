/**
 * 从 AI 回答的文本里捞「带路径标记的代码块」。
 *
 * 为什么需要它：GUI 通道（trae / workbuddy / doubao）只能把答案当文本回给我们，
 * 它们自己没有改文件的能力。要让它们当写手，就得从回答里把「路径 + 完整内容」
 * 抠出来，再由我们自己写进 worktree —— 否则每一份产出都只能人肉复制粘贴。
 *
 * 边界：只认 ```file:<路径> 这一种显式标记；解析是纯字符串处理（不读环境变量、
 * 不碰 cwd），落盘留给 applyFileBlocks，且必须落在传入的 worktree 根之内。
 */
import fs from 'node:fs';
import path from 'node:path';

const FILE_FENCE = '```file:';
const HEAD_MAX = 160;

/** 按 \n 切行，同时记下每行的起止位置，供原样切片内容用。 */
function splitLines(src) {
  const out = [];
  let start = 0;
  for (;;) {
    const nl = src.indexOf('\n', start);
    if (nl === -1) {
      out.push({ start, nl: src.length, raw: src.slice(start) });
      return out;
    }
    out.push({ start, nl, raw: src.slice(start, nl).replace(/\r$/, '') });
    start = nl + 1;
  }
}

/** 一行是不是收尾围栏：只允许前后空白。 */
function isClose(line) {
  return line.raw.trim() === '```';
}

/** 一块内容前若干字符压成单行，作为 rejected 里的定位线索。 */
function headOf(src, openLine, contentEnd) {
  return src
    .slice(openLine.start, contentEnd)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, HEAD_MAX);
}

/** 路径校验；通过返回 null，不通过返回具体原因。顺序即优先级。 */
function validatePath(p) {
  if (!p) return '路径为空';
  if (/^[\\/]/.test(p)) return '不接受绝对路径';
  if (p.split(/[\\/]/).includes('..')) return '不接受 .. 跳出仓库';
  if (p.includes(':')) return '路径里不许有冒号';
  if (/[\u0000-\u001f\u007f]/.test(p)) return '路径含控制字符';
  return null;
}

/**
 * 抽出文本里所有 ```file:<路径> 代码块。
 * @param {string} text AI 的回答全文
 * @returns {{ files: { path: string, content: string }[], rejected: { reason: string, head: string }[] }}
 */
export function extractFileBlocks(text) {
  const src = text == null ? '' : String(text);
  const lines = splitLines(src);
  const found = [];
  const rejected = [];

  for (let i = 0; i < lines.length; i++) {
    const open = lines[i].raw.trim();
    if (!open.startsWith('```')) continue;

    let closeAt = -1;
    for (let j = i + 1; j < lines.length; j++) {
      if (isClose(lines[j])) { closeAt = j; break; }
    }
    // 没有收尾就说明从这里起整段都不可信，停止，避免把半块当完整文件。
    if (closeAt === -1) break;

    const contentStart = lines[i].nl + 1;
    let contentEnd = lines[closeAt].start;
    if (contentEnd > contentStart && src[contentEnd - 1] === '\n') contentEnd -= 1;
    if (contentEnd > contentStart && src[contentEnd - 1] === '\r') contentEnd -= 1;
    const content = src.slice(contentStart, contentEnd);
    const head = headOf(src, lines[i], contentEnd);

    if (open.startsWith(FILE_FENCE)) {
      const filePath = open.slice(FILE_FENCE.length).trim();
      const why = validatePath(filePath);
      if (why) rejected.push({ reason: why, head, order: lines[i].start });
      else found.push({ path: filePath, content, head, order: lines[i].start });
    } else {
      rejected.push({ reason: '没有路径标记', head, order: lines[i].start });
    }

    i = closeAt;
  }

  // 同一路径多份：最后一份进 files，前面的按原顺序记 rejected。
  const lastOrder = new Map();
  for (const f of found) lastOrder.set(f.path, f.order);
  const files = [];
  for (const f of found) {
    if (lastOrder.get(f.path) === f.order) files.push({ path: f.path, content: f.content });
    else rejected.push({ reason: '同一路径给了多份，取最后一份', head: f.head, order: f.order });
  }

  rejected.sort((a, b) => a.order - b.order);
  return { files, rejected: rejected.map(({ reason, head }) => ({ reason, head })) };
}

/**
 * 把 files 写进 dir（worktree 根）之下。
 * @param {string} dir worktree 根
 * @param {{ path: string, content: string }[]} files
 * @returns {{ written: string[], failed: { path: string, reason: string }[] }}
 */
export function applyFileBlocks(dir, files) {
  const written = [];
  const failed = [];
  const list = Array.isArray(files) ? files : [];
  if (!list.length) return { written, failed };

  const root = path.resolve(String(dir));
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;

  for (const f of list) {
    const rel = f && typeof f.path === 'string' ? f.path : '';
    if (!rel) {
      failed.push({ path: rel, reason: '路径为空' });
      continue;
    }

    let target;
    try {
      target = path.resolve(root, rel);
    } catch (e) {
      failed.push({ path: rel, reason: (e && e.message) || String(e) });
      continue;
    }

    if (!target.startsWith(prefix)) {
      failed.push({ path: rel, reason: '目标路径越出目录' });
      continue;
    }

    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, f.content == null ? '' : String(f.content), 'utf8');
      written.push(rel);
    } catch (e) {
      failed.push({ path: rel, reason: (e && e.message) || String(e) });
    }
  }

  return { written, failed };
}
