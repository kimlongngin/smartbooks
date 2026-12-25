const nf0 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const nf2 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

export const fmtInt = (n: number | null | undefined) => (n === null || n === undefined || Number.isNaN(n) ? '—' : nf0.format(n));
export const fmtNum = (n: number | null | undefined, digits = 2) =>
  n === null || n === undefined || Number.isNaN(n) ? '—' : new Intl.NumberFormat('en-US', { maximumFractionDigits: digits }).format(n);

/** Compact: 1.2K, 3.4M */
export const fmtCompact = (n: number | null | undefined) =>
  n === null || n === undefined || Number.isNaN(n) ? '—' : new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n);

export const fmtCurrency = (n: number | null | undefined, compact = false) =>
  n === null || n === undefined || Number.isNaN(n)
    ? '—'
    : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: compact ? 'compact' : 'standard', maximumFractionDigits: compact ? 2 : 2 }).format(n);

/** ratio (0.1234) -> "12.34%" */
export const fmtPercent = (r: number | null | undefined, digits = 1) => (r === null || r === undefined || Number.isNaN(r) ? '—' : `${(r * 100).toFixed(digits)}%`);

export const fmtDelta = (r: number | null | undefined, digits = 1) => (r === null || r === undefined ? null : `${r >= 0 ? '+' : ''}${(r * 100).toFixed(digits)}%`);

export function fmtBytes(b: number | null | undefined) {
  if (b === null || b === undefined) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = b;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${i === 0 ? v : nf2.format(v)} ${u[i]}`;
}

export function fmtDuration(ms: number | null | undefined) {
  if (ms === null || ms === undefined || Number.isNaN(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${Math.round(s % 60)}s`;
}

export function durationBetween(a?: string | null, b?: string | null) {
  if (!a) return null;
  return (b ? new Date(b).getTime() : Date.now()) - new Date(a).getTime();
}

export function fmtDateTime(d: string | Date | null | undefined) {
  if (!d) return '—';
  return new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}
export function fmtDate(d: string | Date | null | undefined) {
  if (!d) return '—';
  const s = typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(`${d}T00:00:00`) : new Date(d);
  return s.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

export function relativeTime(d: string | Date | null | undefined) {
  if (!d) return '—';
  const diff = Date.now() - new Date(d).getTime();
  const s = Math.round(diff / 1000);
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min${m === 1 ? '' : 's'} ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hr${h === 1 ? '' : 's'} ago`;
  const days = Math.round(h / 24);
  if (days < 30) return `${days} day${days === 1 ? '' : 's'} ago`;
  return fmtDate(d);
}

/** "2022-03" -> "Mar 2022" */
export function fmtMonth(ym: string) {
  const [y, m] = ym.split('-').map(Number);
  if (!y || !m) return ym;
  return new Date(y, m - 1, 1).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
}

export function formatMetric(v: number | null | undefined, format?: string) {
  switch (format) {
    case 'currency':
      return fmtCurrency(v);
    case 'percent':
      return fmtPercent(v, 2);
    case 'integer':
      return fmtInt(v);
    default:
      return fmtNum(v);
  }
}

export const cx = (...c: (string | false | null | undefined | 0)[]) => c.filter(Boolean).join(' ');
