import fs from 'node:fs';
import crypto from 'node:crypto';
const p = process.argv[2] + '/.ground/chain.jsonl';
const rows = fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const sha = (s) => crypto.createHash('sha256').update(String(s), 'utf8').digest('hex');
const sigOf = (e) => sha([e.seq, e.prev, e.at, e.by || '', e.t, JSON.stringify(e.v === undefined ? null : e.v)].join('|'));
console.log('n =', rows.length);
rows.forEach((e, i) => console.log(' ', i, e.t, 'path=' + (e.v && e.v.path), e.sig === sigOf(e) ? 'SIG_OK' : 'SIG_MISMATCH'));