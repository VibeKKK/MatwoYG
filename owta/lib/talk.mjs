import { readFileSync, existsSync, mkdirSync, appendFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';

function mailDir(root) {
  return join(root, 'o', 'mail');
}

function mailFile(root, id) {
  return join(mailDir(root), `${id}.jsonl`);
}

function readDir(root, id) {
  return join(mailDir(root), '.read');
}

function readCursorFile(root, id) {
  return join(readDir(root, id), `${id}.json`);
}

function readMessages(root, id) {
  const file = mailFile(root, id);
  if (!existsSync(file)) return [];
  const text = readFileSync(file, 'utf8');
  const out = [];
  let idx = 0;
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    idx += 1;
    try {
      const rec = JSON.parse(t);
      if (typeof rec.seq !== 'number') rec.seq = idx;
      out.push(rec);
    } catch {
      /* skip bad line */
    }
  }
  return out;
}

function readCursor(root, id) {
  const file = readCursorFile(root, id);
  if (!existsSync(file)) return { seq: 0 };
  try {
    const c = JSON.parse(readFileSync(file, 'utf8'));
    return { seq: typeof c.seq === 'number' ? c.seq : 0 };
  } catch {
    return { seq: 0 };
  }
}

function writeCursor(root, id, seq) {
  const file = readCursorFile(root, id);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ seq, at: new Date().toISOString() }) + '\n', 'utf8');
}

export function send(root, from, to, text) {
  if (typeof to !== 'string' || to.length === 0) {
    throw new Error('send: 收件人 to 不能为空');
  }
  const file = mailFile(root, to);
  mkdirSync(dirname(file), { recursive: true });
  const existing = readMessages(root, to);
  let maxSeq = 0;
  for (const m of existing) {
    if (typeof m.seq === 'number' && m.seq > maxSeq) maxSeq = m.seq;
  }
  const rec = {
    from,
    to,
    text,
    at: new Date().toISOString(),
    seq: maxSeq + 1,
  };
  appendFileSync(file, JSON.stringify(rec) + '\n', 'utf8');
  return rec;
}

export function inbox(root, id, opts = {}) {
  const messages = readMessages(root, id);
  const cursor = readCursor(root, id);
  const unread = messages.filter((m) => (typeof m.seq === 'number' ? m.seq : 0) > cursor.seq);
  if (opts && opts.mark === true) {
    let maxSeq = cursor.seq;
    for (const m of messages) {
      if (typeof m.seq === 'number' && m.seq > maxSeq) maxSeq = m.seq;
    }
    writeCursor(root, id, maxSeq);
  }
  return unread;
}

export function broadcast(root, from, text) {
  const agentsDir = join(root, 'o', 'agents');
  if (!existsSync(agentsDir)) return 0;
  let ids;
  try {
    ids = readdirSync(agentsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  } catch {
    return 0;
  }
  let n = 0;
  for (const id of ids) {
    send(root, from, id, text);
    n += 1;
  }
  return n;
}
