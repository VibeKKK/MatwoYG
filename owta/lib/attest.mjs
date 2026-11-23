import { readFileSync, existsSync, mkdirSync, appendFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';

const ATTEST_DIR = '.arena';
const ATTEST_FILE = 'attest.jsonl';

function fileInfo(file) {
  if (!existsSync(file)) return { exists: false, sha256: null, bytes: 0 };
  const buf = readFileSync(file);
  return {
    exists: true,
    sha256: createHash('sha256').update(buf).digest('hex'),
    bytes: buf.length,
  };
}

function attestPath(root) {
  return join(root, ATTEST_DIR, ATTEST_FILE);
}

export function recordAttest(root, opts = {}) {
  const { productFile, judgeFile, score, meta } = opts;
  const product = fileInfo(productFile);
  const judge = fileInfo(judgeFile);
  const rec = {
    at: new Date().toISOString(),
    productFile,
    judgeFile,
    score,
    meta: meta === undefined ? null : meta,
    product: product,
    judge: judge,
  };
  const file = attestPath(root);
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, JSON.stringify(rec) + '\n', 'utf8');
  return rec;
}

export function checkAttest(root) {
  const file = attestPath(root);
  if (!existsSync(file)) return { total: 0, ok: 0, stale: [] };
  const lines = readFileSync(file, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  const stale = [];
  let ok = 0;
  let total = 0;
  for (const line of lines) {
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      total++;
      stale.push({ at: null, reason: 'bad-json' });
      continue;
    }
    total++;
    const reasons = [];
    if (rec.productFile) {
      const cur = fileInfo(rec.productFile);
      if (!cur.exists) reasons.push('product-missing');
      else if (rec.product && cur.sha256 !== rec.product.sha256) reasons.push('product-hash-mismatch');
    }
    if (rec.judgeFile) {
      const cur = fileInfo(rec.judgeFile);
      if (!cur.exists) reasons.push('judge-missing');
      else if (rec.judge && cur.sha256 !== rec.judge.sha256) reasons.push('judge-hash-mismatch');
    }
    if (reasons.length > 0) {
      stale.push({ at: rec.at, productFile: rec.productFile, judgeFile: rec.judgeFile, score: rec.score, reasons });
    } else {
      ok++;
    }
  }
  return { total, ok, stale };
}

export function formatAttestReport(r) {
  const lines = [];
  lines.push('=== 存证报告 ===');
  lines.push(`总记录: ${r.total}`);
  lines.push(`有效: ${r.ok}`);
  lines.push(`失效: ${r.stale.length}`);
  if (r.stale.length > 0) {
    lines.push('--- 失效明细 ---');
    for (const s of r.stale) {
      const reasons = (s.reasons || [s.reason || 'unknown']).join('、');
      lines.push(`[${s.at || '?'}] score=${s.score ?? '?'} 原因: ${reasons}`);
      if (s.productFile) lines.push(`  product: ${s.productFile}`);
      if (s.judgeFile) lines.push(`  judge:   ${s.judgeFile}`);
    }
  }
  return lines.join('\n');
}
