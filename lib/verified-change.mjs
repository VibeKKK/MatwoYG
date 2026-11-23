// 由 owta 进化产出（mine: dispatch/mines/verified-change，deepseek 通道，3 代 2 个体，9.1s，gen1 满分）。
// 独立复核：dispatch/mines/verified-change/judge.mjs → 16/16，连判 3 次一致。
// 口径：verified change = 通过外部真值的一次改动；脏数据宁可少记，绝不乱记。
export function f(entries) {
  const list = Array.isArray(entries) ? entries : [];
  let totalChanges = 0;
  let totalCases = 0;
  const famMap = new Map();
  let lastAt = null;

  for (const entry of list) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const task = entry.task;
    if (typeof task !== 'string' || task.length === 0) continue;
    const cases = entry.cases;
    if (typeof cases !== 'number' || !Number.isInteger(cases) || cases < 1) continue;

    totalChanges += 1;
    totalCases += cases;

    let ext = entry.ext;
    if (typeof ext !== 'string' || ext.length === 0) ext = 'unknown';

    let fam = famMap.get(ext);
    if (!fam) {
      fam = { changes: 0, cases: 0 };
      famMap.set(ext, fam);
    }
    fam.changes += 1;
    fam.cases += cases;

    const at = entry.at;
    if (typeof at === 'string' && at.trim() !== '') {
      if (lastAt === null || at > lastAt) lastAt = at;
    }
  }

  const families = {};
  const keys = Array.from(famMap.keys()).sort();
  for (const k of keys) {
    families[k] = famMap.get(k);
  }

  return {
    total: { changes: totalChanges, cases: totalCases },
    families,
    lastAt,
  };
}