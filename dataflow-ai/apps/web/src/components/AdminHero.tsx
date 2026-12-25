import type { ReactNode } from 'react';
import { Icon } from './ui';
import { cx } from '@/lib/format';

export interface HeroStat {
  icon: string;
  label: string;
  value: ReactNode;
  color?: string;
}

/** Flat, crisp white page header bar — larger readable typography, colorful buttons, and clean KPI chips. */
export function AdminHero({
  icon,
  title,
  actions,
  stats,
}: {
  icon: string;
  title: string;
  badge?: ReactNode;
  actions?: ReactNode;
  stats?: HeroStat[];
}) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white px-5 py-4 text-slate-900 sm:px-6">
      <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
        <div className="flex min-w-0 flex-col gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-600 text-white">
              <Icon name={icon} className="text-[22px]" />
            </span>
            <h1 className="text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">{title}</h1>
          </div>
          {actions && <div className="flat-hero-actions flex flex-wrap items-center gap-2.5">{actions}</div>}
        </div>

        {stats && stats.length > 0 && (
          <div className={cx('grid shrink-0 gap-2.5', stats.length <= 2 ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-4')}>
            {stats.map((s) => (
              <div key={s.label} className="flex items-center gap-3 rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-blue-600">
                  <Icon name={s.icon} className="text-[20px]" />
                </span>
                <div className="min-w-0">
                  <div className="font-metric-display text-base font-bold leading-none text-slate-900 sm:text-lg">{s.value}</div>
                  <div className="mt-1 whitespace-nowrap text-xs font-medium text-slate-500">{s.label}</div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
