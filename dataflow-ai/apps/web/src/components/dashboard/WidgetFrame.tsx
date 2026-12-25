import type { ReactNode } from 'react';
import { Icon, Skeleton } from '@/components/ui';
import { cx } from '@/lib/format';

/** Card chrome shared by chart / table / quality widgets (Stitch: rounded-xl, p-space-lg, headline-sm title). */
export function WidgetFrame({
  title,
  subtitle,
  actions,
  footer,
  children,
  className,
  padded = true,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  className?: string;
  padded?: boolean;
}) {
  return (
    <section className={cx('flex h-full min-w-0 flex-col justify-between rounded-xl bg-surface-container-lowest shadow-sm', padded && 'p-space-lg', className)}>
      <div className={cx('mb-space-md flex flex-wrap items-start justify-between gap-space-sm', !padded && 'p-space-lg pb-0')}>
        <div className="min-w-0">
          <h2 className="font-headline-sm text-headline-sm text-on-surface">{title}</h2>
          {subtitle && <p className="font-body-sm text-body-sm text-on-surface-variant">{subtitle}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-space-sm font-body-sm text-body-sm">{actions}</div>}
      </div>
      <div className="min-h-0 flex-1">{children}</div>
      {footer && <div className={cx('mt-space-md flex flex-wrap items-center justify-between gap-space-sm pt-space-xs font-body-sm text-body-sm text-outline', !padded && 'px-space-lg pb-space-lg')}>{footer}</div>}
    </section>
  );
}

/** Inline widget error (e.g. a broken binding) — never breaks the rest of the page. */
export function WidgetError({ title, error, brokenRefs }: { title?: string; error: string; brokenRefs?: string[] }) {
  return (
    <div role="alert" className="flex h-full min-h-[120px] flex-col justify-center gap-space-xs rounded-xl bg-error-container/40 p-space-lg">
      <div className="flex items-center gap-space-xs text-on-error-container">
        <Icon name="report" className="text-[20px] text-error" />
        <span className="font-body-sm text-body-sm font-semibold">{title ? `${title}: ` : ''}widget could not be rendered</span>
      </div>
      <p className="font-body-sm text-body-sm text-on-surface-variant">{error}</p>
      {brokenRefs && brokenRefs.length > 0 && (
        <p className="font-code-mono text-label-sm text-on-error-container">Broken references: {brokenRefs.join(', ')}</p>
      )}
    </div>
  );
}

export function WidgetSkeleton({ kind }: { kind: 'kpi' | 'chart' | 'table' }) {
  if (kind === 'kpi')
    return (
      <div className="flex h-full flex-col gap-space-sm rounded-xl bg-surface-container-lowest p-space-md shadow-sm" aria-busy="true">
        <Skeleton className="h-3 w-24" />
        <Skeleton className="h-8 w-36" />
        <Skeleton className="h-3 w-28" />
      </div>
    );
  return (
    <div className="flex h-full flex-col gap-space-md rounded-xl bg-surface-container-lowest p-space-lg shadow-sm" aria-busy="true">
      <Skeleton className="h-5 w-48" />
      <Skeleton className="h-3 w-64" />
      <Skeleton className={kind === 'table' ? 'h-80 w-full' : 'h-64 w-full'} />
    </div>
  );
}

export function SourceTag({ source }: { source?: string }) {
  if (!source) return null;
  return (
    <span className="inline-flex items-center gap-1 font-code-mono text-label-sm text-outline" title="Query source">
      <Icon name="database" className="text-[14px]" />
      {source}
    </span>
  );
}
