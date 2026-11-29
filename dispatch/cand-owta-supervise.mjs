export function parseLines(text) {
  if (typeof text !== 'string') throw new TypeError('parseLines expects a string');
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const parts = normalized.split('\n');
  const rest = parts.pop();
  return { lines: parts, rest };
}

export function progressLine({ elapsedMs, text }) {
  const ms = Number(elapsedMs);
  const safeMs = Number.isFinite(ms) && ms > 0 ? ms : 0;
  const seconds = (safeMs / 1000).toFixed(1);
  const padded = seconds.padStart(6, ' ');
  const body = typeof text === 'string' ? text.trim() : '';
  return body ? `[${padded}s] ${body}` : `[${padded}s]`;
}

export function classifyLine(line) {
  const s = typeof line === 'string' ? line : String(line == null ? '' : line);
  if (/0\s*字符/.test(s)) return 'channel-dead';
  if (/已返回/.test(s)) return 'channel-ok';
  if (/评审/.test(s)) return 'review';
  if (/形状/.test(s)) return 'accept';
  return 'noise';
}

export function decideAbort(state) {
  const st = state && typeof state === 'object' ? state : {};
  const elapsedMs = Number(st.elapsedMs) || 0;
  const deadlineMs = Number(st.deadlineMs) || 0;
  const channels = Array.isArray(st.channels) ? st.channels : [];
  const expectedChannels = Number(st.expectedChannels) || 0;
  const sawReview = Boolean(st.sawReview);
  const lastLine = typeof st.lastLine === 'string' ? st.lastLine : '';

  if (deadlineMs > 0 && elapsedMs >= deadlineMs) {
    return { abort: true, exitCode: 5, reason: '超时' };
  }

  const total = channels.length;
  const okCount = channels.filter((c) => c && c.ok).length;

  if (total > 0 && okCount === 0 && total >= expectedChannels && expectedChannels > 0) {
    return { abort: true, exitCode: 5, reason: '全部通道失败' };
  }

  if (sawReview && okCount === 0) {
    return { abort: true, exitCode: 5, reason: '没有可用产物，评审无意义' };
  }

  if (total === 1 && okCount === 0 && expectedChannels === 1) {
    return { abort: true, exitCode: 5, reason: '唯一通道已失败' };
  }

  if (total === 0 && expectedChannels === 1 && /ok=false/.test(lastLine)) {
    return { abort: true, exitCode: 5, reason: '唯一通道已失败' };
  }

  return { abort: false, exitCode: 0, reason: '' };
}

export function summarizeRun(state) {
  const st = state && typeof state === 'object' ? state : {};
  const channels = Array.isArray(st.channels) ? st.channels : [];
  const elapsedMs = Number(st.elapsedMs) || 0;
  const total = channels.length;
  const okCount = channels.filter((c) => c && c.ok).length;
  const seconds = (Math.max(0, elapsedMs) / 1000).toFixed(1);
  const ok = total > 0 && okCount === total;

  let text = `${okCount}/${total} 路成功 · 用时 ${seconds}s`;
  const failed = channels.filter((c) => c && !c.ok);
  if (failed.length) {
    const details = failed.map((c) => {
      const name = c && c.name != null ? String(c.name) : '?';
      const reason = c && c.reason != null ? String(c.reason) : '';
      return reason ? `${name} ${reason}` : name;
    });
    text += ` · ${details.join('，')}`;
  }

  return { ok, text };
}