import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';

function safeReadJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function listDirs(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  } catch {
    return [];
  }
}

function dirBytes(dir) {
  let total = 0;
  try {
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isFile()) {
        try {
          total += statSync(p).size;
        } catch {
          /* ignore */
        }
      } else if (e.isDirectory()) {
        total += dirBytes(p);
      }
    }
  } catch {
    return 0;
  }
  return total;
}

function checkLand(root) {
  // 地长在世界的里面：<root>/o/land/l1..l6（world.mjs:120）。不是 <root>/land。
  const landDir = join(root, 'o', 'land');
  if (!existsSync(landDir)) {
    // 空世界没有地是正常的，不是病。审计只报「有东西但不对」，不把「还没有」当失败。
    return { name: 'land-used', ok: true, skipped: true, detail: '还没有地（世界尚未圈地）' };
  }
  const plots = listDirs(landDir);
  if (plots.length === 0) {
    return { name: 'land-used', ok: true, detail: 'land/ 下无地块' };
  }
  const bad = [];
  for (const name of plots) {
    const dir = join(landDir, name);
    // 占用量记在 <地>/.used 里（world.mjs:128 landUsedFile），不是 plot.json —— 没有 plot.json 这个东西。
    // 第一版按 plot.json 读，于是每块地都报 used=0 实际大于 0：审计自己造假 FAIL。
    let used = 0;
    try { used = Number(readFileSync(join(dir, '.used'), 'utf8').trim()) || 0; } catch { used = 0; }
    // 消耗量只算长在地里的东西，.used 这个秤本身不算（否则每块地恒定差 1 字节）。
    let actual = 0;
    try {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (!e.isFile() || e.name === '.used') continue;
        try { actual += statSync(join(dir, e.name)).size; } catch { /* 读不到就跳过 */ }
      }
    } catch { actual = 0; }
    if (used !== actual) bad.push(`${name}: used=${used} 实际=${actual}`);
  }
  return {
    name: 'land-used',
    ok: bad.length === 0,
    detail: bad.length === 0 ? `${plots.length} 块地一致` : bad.join('; '),
  };
}

function checkSlots(root) {
  const slotsFile = join(root, '.swarm', 'slots.json');
  if (!existsSync(slotsFile)) {
    return { name: 'swarm-slots', ok: true, skipped: true, detail: '还没有票（没人动过手）' };
  }
  const data = safeReadJson(slotsFile);
  if (data === null) {
    return { name: 'swarm-slots', ok: false, detail: '.swarm/slots.json 解析失败' };
  }
  let taken = [];
  if (Array.isArray(data)) taken = data;
  else if (Array.isArray(data.slots)) taken = data.slots;
  else if (data.slots && typeof data.slots === 'object') taken = Object.values(data.slots);
  const agentsDir = join(root, 'o', 'agents');
  const agentDirs = new Set(listDirs(agentsDir));
  const bad = [];
  for (const slot of taken) {
    if (!slot || typeof slot !== 'object') continue;
    const occupied = slot.agent || slot.owner || slot.by || (slot.taken ? slot.id : null);
    if (!occupied) continue;
    if (!agentDirs.has(String(occupied))) bad.push(`${slot.id ?? '?'} -> ${occupied} 无 agent 目录`);
  }
  return {
    name: 'swarm-slots',
    ok: bad.length === 0,
    detail: bad.length === 0 ? `${taken.length} 个票全部有归属` : bad.join('; '),
  };
}

function countAnswers(ledger, id) {
  if (!Array.isArray(ledger)) return 0;
  let n = 0;
  for (const e of ledger) {
    if (!e || typeof e !== 'object') continue;
    const who = e.agent || e.by || e.id;
    const kind = e.type || e.kind || e.event || e.action;
    // credits 只在答对时 +1（land.mjs:169 的 answerTask）。所以这里数的必须是「答对」，不是「答过」。
    if (String(who) === String(id) && kind === 'answer' && e.right === true) n++;
  }
  return n;
}

function checkCredits(root) {
  const agentsDir = join(root, 'o', 'agents');
  if (!existsSync(agentsDir)) {
    // 世界还没被碰过时 o/agents 不存在是正常的 —— 审计只报「有东西但不对」，不把「还没有」当失败。
    return { name: 'agent-credits', ok: true, skipped: true, detail: '还没有人（世界尚未被碰过）' };
  }
  // 真账本就是这一份：<root>/o/ledger/history.log（world.mjs:160）。
  // 别去猜 ledger.jsonl —— 猜错路径的审计比没有审计更坏，它会报一个假的 FAIL。
  const ledgerPath = join(root, 'o', 'ledger', 'history.log');
  if (!existsSync(ledgerPath)) {
    return { name: 'agent-credits', ok: true, skipped: true, detail: '还没有账（没人答过题）' };
  }
  let ledgerRaw = null;
  const text = readFileSync(ledgerPath, 'utf8');
  if (ledgerPath.endsWith('.jsonl')) {
    ledgerRaw = text
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter((x) => x !== null);
  } else {
    const parsed = safeReadJson(ledgerPath);
    if (Array.isArray(parsed)) ledgerRaw = parsed;
    else if (parsed && Array.isArray(parsed.entries)) ledgerRaw = parsed.entries;
    else ledgerRaw = [];
  }
  const bad = [];
  const ids = listDirs(agentsDir);
  for (const id of ids) {
    const vital = safeReadJson(join(agentsDir, id, 'vital.json'));
    if (!vital) {
      bad.push(`${id}: vital.json 缺失或非法`);
      continue;
    }
    const credits = typeof vital.credits === 'number' ? vital.credits : 0;
    const expected = countAnswers(ledgerRaw, id);
    if (credits !== expected) bad.push(`${id}: credits=${credits} 账本 answer=${expected}`);
  }
  return {
    name: 'agent-credits',
    ok: bad.length === 0,
    detail: bad.length === 0 ? `${ids.length} 个 agent 一致` : bad.join('; '),
  };
}

export function doctorWorld(root) {
  const checks = [checkLand(root), checkSlots(root), checkCredits(root)];
  return { ok: checks.every((c) => c.ok), checks };
}

export function formatDoctor(r) {
  const lines = [];
  lines.push(`=== 世界体检 ${r.ok ? 'OK' : 'FAIL'} ===`);
  for (const c of r.checks) {
    lines.push(`${c.ok ? '[通过]' : '[失败]'} ${c.name}: ${c.detail}`);
  }
  return lines.join('\n');
}
