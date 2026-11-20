export function fmtMs(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '-';

  if (ms < 1000) return `${Math.floor(ms)}ms`;

  if (ms < 60000) {
    const tenths = Math.floor(ms / 100);
    return `${(tenths / 10).toFixed(1)}s`;
  }

  const minutes = Math.floor(ms / 60000);
  const seconds = Math.floor((ms % 60000) / 1000);
  return `${minutes}m${String(seconds).padStart(2, '0')}s`;
}