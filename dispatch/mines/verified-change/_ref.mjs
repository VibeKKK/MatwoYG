const VALID = (e) => e && typeof e === 'object' && typeof e.task === 'string' && e.task.trim() !== ''
  && Number.isInteger(e.cases) && e.cases >= 1;
const EXT = (e) => (typeof e.ext === 'string' && e.ext.trim() !== '' ? e.ext : 'unknown');
export function f(entries) {
  const list = Array.isArray(entries) ? entries : [];
  const valid = list.filter(VALID);
  let cases = 0; for (const e of valid) cases += e.cases;
  const fam = {};
  for (const e of valid) {
    const k = EXT(e);
    if (!fam[k]) fam[k] = { changes: 0, cases: 0 };
    fam[k].changes += 1; fam[k].cases += e.cases;
  }
  const families = {};
  for (const k of Object.keys(fam).sort()) families[k] = fam[k];
  let lastAt = null;
  for (const e of valid) {
    if (typeof e.at !== 'string' || e.at.trim() === '') continue;
    if (lastAt === null || e.at > lastAt) lastAt = e.at;
  }
  return { total: { changes: valid.length, cases }, families, lastAt };
}
