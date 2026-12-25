import type { DashboardFilters } from '@/components/dashboard';

/** URL <-> filters. Dates: ?from=YYYY-MM-DD&to=YYYY-MM-DD ; categories: repeated ?f_<field>=value. */
export function filtersFromParams(sp: URLSearchParams, multiFields: string[], hasDate: boolean): DashboardFilters {
  const f: DashboardFilters = {};
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  if (hasDate) {
    const from = sp.get('from');
    const to = sp.get('to');
    if (from && iso.test(from)) f.dateFrom = from;
    if (to && iso.test(to)) f.dateTo = to;
  }
  const cats: Record<string, string[]> = {};
  for (const field of multiFields) {
    const v = sp.getAll(`f_${field}`).filter(Boolean);
    if (v.length) cats[field] = Array.from(new Set(v));
  }
  if (Object.keys(cats).length) f.categories = cats;
  return f;
}

export function paramsFromFilters(current: URLSearchParams, f: DashboardFilters): URLSearchParams {
  const sp = new URLSearchParams();
  // keep unrelated params
  current.forEach((v, k) => {
    if (k !== 'from' && k !== 'to' && !k.startsWith('f_')) sp.append(k, v);
  });
  if (f.dateFrom) sp.set('from', f.dateFrom);
  if (f.dateTo) sp.set('to', f.dateTo);
  for (const [field, values] of Object.entries(f.categories ?? {})) for (const v of values) sp.append(`f_${field}`, v);
  return sp;
}

const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

export interface DatePreset {
  key: string;
  label: string;
  from?: string;
  to?: string;
}

/** Presets computed from the data's own date bounds (never relative to today — data may be historical). */
export function datePresets(min: string | null, max: string | null): DatePreset[] {
  if (!min || !max) return [];
  const [maxY, maxM] = max.split('-').map(Number);
  const [minY] = min.split('-').map(Number);
  const out: DatePreset[] = [{ key: 'all', label: 'Full range' }];
  const monthsBack = (n: number) => {
    const d = new Date(Date.UTC(maxY, maxM - 1 - (n - 1), 1));
    const from = ymd(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
    return { from: from < min ? min : from, to: ymd(maxY, maxM, lastDay(maxY, maxM)) };
  };
  out.push({ key: 'l12', label: 'Last 12 months of data', ...monthsBack(12) });
  out.push({ key: 'l3', label: 'Last 3 months of data', ...monthsBack(3) });
  for (let y = maxY; y >= minY && y > maxY - 6; y--) out.push({ key: `y${y}`, label: `Year ${y}`, from: ymd(y, 1, 1), to: ymd(y, 12, 31) });
  return out;
}

export function presetMatching(presets: DatePreset[], from?: string, to?: string) {
  return presets.find((p) => (p.from ?? undefined) === from && (p.to ?? undefined) === to);
}
