// 真值登记：matwoYG 里「Ground 的第一个外部真值」的最小可运行形态。
//
// 病是什么：owta 的 .ground/chain.jsonl 里每一条都是它自己算的 —— 自己写测试、自己核引文、
// 自己算 sha256。闭环自证能测出「自洽」，测不出「对」。
//
// 这一层不制造真值，只做两件事：
// 1) 让人把「结论 + 怎么核」立成一条标准（by: human）。AI 不许立标准，只能提交候选。
// 2) 让机器真去跑那条核法，把结果原样记进证词链（by: external）。
//
// 判据刻意窄：expect 是 stdout 里必须出现的一段字面量。窄判据能机器复核，宽判据只能人看着点头。
export const TRUTH_CONTRACT = 'atwo-truth/1';
export const MIN_CLAIM = 6;
export const RUN_TIMEOUT_MS = 120000;

export function validateTruth(a) {
  const x = a || {};
  const key = String(x.key || '').trim();
  const claim = String(x.claim || '').trim();
  const check = String(x.check || '').trim();
  const by = String(x.by || 'ai');
  if (!key) return { ok: false, reason: '要给一个 key —— 以后 run 和 latest 都靠它认人' };
  if (!/^[A-Za-z0-9_.-]{2,64}$/.test(key)) return { ok: false, reason: 'key 只能是字母数字与 _ . -，2–64 字（收到「' + key + '」）' };
  if (claim.length < MIN_CLAIM) return { ok: false, reason: '结论至少 ' + MIN_CLAIM + ' 字 —— 太短的结论没法被核，只能被信' };
  if (!check) return { ok: false, reason: '要给一条核法（--check）—— 没有核法的结论只是主张' };
  if (by !== 'human') return { ok: false, reason: '真值只能由人立（--by human）—— AI 立的「标准」是它自己的偏好，不是真值' };
  return { ok: true, truth: { key, claim, check, expect: String(x.expect == null ? '' : x.expect), by } };
}

// 跑完一条核法之后怎么判。窄到只剩两条：命令成不成、stdout 里有没有那段字面量。
export function judgeRun(t, r) {
  const x = r || {};
  const expect = String((t && t.expect) || '');
  const out = String(x.stdout == null ? '' : x.stdout);
  const errTail = String(x.stderr == null ? '' : x.stderr).trim().split(String.fromCharCode(10)).slice(-1)[0] || '';
  if (x.timedOut) return { ok: false, why: '命令超时（' + (x.timeoutMs || RUN_TIMEOUT_MS) + 'ms）' };
  if (Number(x.exitCode) !== 0) return { ok: false, why: '命令自己失败了 exit ' + x.exitCode + (errTail ? '：' + errTail.slice(0, 120) : '') };
  if (!expect) return { ok: true, why: '命令成功（这条没有登记期望输出，只算跑通）' };
  if (out.includes(expect)) return { ok: true, why: '期望输出出现了' };
  const actual = out.trim().split(String.fromCharCode(10)).slice(0, 1)[0] || '（stdout 是空的）';
  return { ok: false, why: '命令成功，但 stdout 里没有「' + expect.slice(0, 60) + '」—— 实际第一行是「' + actual.slice(0, 80) + '」' };
}

export function formatTruthList(rows) {
  if (!rows.length) return '还没有人立过真值。第一条：atwo truth add --key K --claim "结论" --check "命令" --expect "期望输出" --by human';
  const out = ['已登记的真值 ' + rows.length + ' 条（最后结果 / 谁立的）：'];
  for (const r of rows) {
    const v = r.v || {};
    const last = r.last ? (r.last.ok ? '✓ 上次通过' : '✗ ' + String(r.last.why || '').slice(0, 40)) : '· 还没跑过';
    out.push('  ' + v.key + '  ' + last + '  · ' + (r.by || '?') + '  「' + String(v.claim || '').slice(0, 50) + '」');
  }
  return out.join(String.fromCharCode(10));
}

export function formatRun(r) {
  const rows = r.results || [];
  if (!rows.length) return '没有可跑的真值。';
  const out = [];
  for (const x of rows) {
    out.push('  ' + (x.ok ? '✓' : '✗') + ' ' + x.key + '  ' + x.why);
  }
  const pass = rows.filter((x) => x.ok).length;
  out.push('真值核对：' + pass + ' / ' + rows.length + ' 通过' + (r.brokenChain ? '  ⚠ 证词链在写之前就断了：' + r.brokenChain : ''));
  return out.join(String.fromCharCode(10));
}
