import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * 打包 owta 成一个能被人拿走的目录。
 * 为什么不用 zip：owta 没有依赖，一个目录 + 一份 manifest 就够了 ——
 * 任何人 clone 仓库后 `node owta/owta.mjs` 就能跑，不需要解压步骤。
 * manifest 记每个文件的 sha256，是为了让拿到的人能验「这份和他手上的不一样」。
 */
const SRC = path.resolve(import.meta.dirname, '..');
const OUT = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(SRC, '..', 'dist', 'owta');
const SKIP = new Set(['.arena', '.swarm', 'o', 'node_modules', 'dist']);

function walk(dir, base) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const abs = path.join(dir, e.name);
    const rel = path.join(base, e.name).replace(/\\/g, '/');
    if (e.isDirectory()) out.push(...walk(abs, rel));
    else if (/\.(mjs|json|md)$/.test(e.name)) out.push({ abs, rel });
  }
  return out;
}

const files = walk(SRC, '');
fs.rmSync(OUT, { recursive: true, force: true });
const manifest = { at: new Date().toISOString(), files: [] };
for (const f of files) {
  const bytes = fs.readFileSync(f.abs);
  const dst = path.join(OUT, f.rel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, bytes);
  manifest.files.push({ path: f.rel, bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 16) });
}
fs.writeFileSync(path.join(OUT, 'MANIFEST.json'), JSON.stringify(manifest, null, 2), 'utf8');
console.log('打包完成 ' + OUT);
console.log('  ' + manifest.files.length + ' 个文件，' + manifest.files.reduce((s, f) => s + f.bytes, 0) + ' 字节');