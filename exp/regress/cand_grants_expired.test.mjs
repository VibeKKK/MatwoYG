// 候选判官：为 3ccc5811（fix(grants): until 不再是个装饰）补行为级断言。
// 那条 commit 之前，授权书里的 until 从不校验 —— 写着到 12-01，过了这天照样放行。
import assert from 'node:assert';
import { isExpired } from '../../lib/grants.mjs';

// 纯日期：到当天 23:59:59 为止，第二天零点零一分就是过期
assert.equal(isExpired({ until: '2026-12-01' }, Date.parse('2026-12-01T23:59:59')), false);
assert.equal(isExpired({ until: '2026-12-01' }, Date.parse('2026-12-02T00:00:01')), true);

// 完整 ISO 直接解析
assert.equal(isExpired({ until: '2026-12-01T10:00:00' }, Date.parse('2026-12-01T10:00:01')), true);

// 格式怪不能误伤（解析不出来 = 不判过期，否则一句写错就把人锁死）
assert.equal(isExpired({ until: '不是日期' }, Date.now()), false);
assert.equal(isExpired({}, Date.now()), false);
assert.equal(isExpired(null, Date.now()), false);
