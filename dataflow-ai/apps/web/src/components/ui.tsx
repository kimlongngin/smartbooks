import { useEffect, useId, useRef, type ReactNode, type ButtonHTMLAttributes } from 'react';
import { ApiError, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { useToasts } from '@/stores';

/** Material Symbols Outlined icon (same icon font/names as the Stitch screens). */
export function Icon({ name, className, filled, label }: { name: string; className?: string; filled?: boolean; label?: string }) {
  return (
    <span className={cx('material-symbols-outlined', filled && 'filled', className)} aria-hidden={label ? undefined : true} aria-label={label} role={label ? 'img' : undefined}>
      {name}
    </span>
  );
}

type Variant = 'primary' | 'secondary' | 'destructive' | 'ghost' | 'teal';
const VARIANTS: Record<Variant, string> = {
  primary: 'bg-blue-600 text-white hover:bg-blue-700 border border-blue-600',
  secondary: 'bg-blue-50 text-blue-700 hover:bg-blue-100 border border-blue-200',
  destructive: 'bg-red-600 text-white border border-red-600 hover:bg-red-700',
  ghost: 'text-slate-700 hover:bg-slate-100 hover:text-slate-900 border border-transparent',
  teal: 'bg-emerald-600 text-white hover:bg-emerald-700 border border-emerald-600',
};

export interface BtnProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  icon?: string;
  loading?: boolean;
  size?: 'sm' | 'md';
}
export function Button({ variant = 'primary', icon, loading, size = 'md', className, children, disabled, ...rest }: BtnProps) {
  return (
    <button
      type="button"
      {...rest}
      disabled={disabled || loading}
      className={cx(
        'inline-flex items-center justify-center gap-2 font-semibold transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50',
        size === 'sm' ? 'h-9 rounded-lg px-3.5 text-[13px]' : 'h-10 rounded-xl px-[18px] text-sm',
        VARIANTS[variant],
        className,
      )}
    >
      {loading ? <Icon name="progress_activity" className="animate-spin text-[18px]" /> : icon ? <Icon name={icon} className="text-[18px]" /> : null}
      {children}
    </button>
  );
}

/**
 * A control that exists in the Stitch design but is not available in this release. It stays visible
 * (design fidelity), is disabled, and explains why (title + accessible description).
 */
export function UnavailableButton({ children, reason, icon, className }: { children: ReactNode; reason: string; icon?: string; className?: string }) {
  const id = useId();
  return (
    <span className="relative inline-flex group">
      <button
        type="button"
        disabled
        aria-describedby={id}
        title={reason}
        className={cx('inline-flex items-center gap-1.5 rounded-lg px-space-md py-1.5 font-body-sm text-body-sm font-semibold bg-surface-container text-outline cursor-not-allowed', className)}
      >
        {icon && <Icon name={icon} className="text-[18px]" />}
        {children}
      </button>
      <span id={id} role="tooltip" className="pointer-events-none absolute left-1/2 top-full z-50 mt-1 hidden w-64 -translate-x-1/2 rounded-lg bg-inverse-surface px-space-sm py-1.5 text-label-sm text-inverse-on-surface shadow-tier2 group-hover:block">
        {reason}
      </span>
    </span>
  );
}

export const STATUS_STYLES: Record<string, { cls: string; dot: string; label?: string; pulse?: boolean }> = {
  SUCCEEDED: { cls: 'bg-secondary-fixed text-on-secondary-fixed', dot: 'bg-secondary', label: 'Succeeded' },
  READY: { cls: 'bg-secondary-fixed text-on-secondary-fixed', dot: 'bg-secondary', label: 'Synced to Postgres' },
  PUBLISHED: { cls: 'bg-secondary-fixed text-on-secondary-fixed', dot: 'bg-secondary', label: 'Published' },
  COMMITTED: { cls: 'bg-secondary-fixed text-on-secondary-fixed', dot: 'bg-secondary', label: 'Committed' },
  VALID: { cls: 'bg-secondary-fixed text-on-secondary-fixed', dot: 'bg-secondary', label: 'Valid' },
  APPROVED: { cls: 'bg-secondary-fixed text-on-secondary-fixed', dot: 'bg-secondary', label: 'Approved' },
  APPLIED: { cls: 'bg-secondary-fixed text-on-secondary-fixed', dot: 'bg-secondary', label: 'Applied' },
  ACCEPTED: { cls: 'bg-secondary-fixed text-on-secondary-fixed', dot: 'bg-secondary', label: 'Accepted' },
  PARSED: { cls: 'bg-primary-fixed text-on-primary-fixed-variant', dot: 'bg-primary', label: 'Parsed' },
  PROFILED: { cls: 'bg-primary-fixed text-on-primary-fixed-variant', dot: 'bg-primary', label: 'Profiled' },
  ANALYZED: { cls: 'bg-primary-fixed text-on-primary-fixed-variant', dot: 'bg-primary', label: 'Analyzed' },
  RUNNING: { cls: 'bg-surface-container text-primary', dot: 'bg-primary', label: 'Running', pulse: true },
  PROCESSING: { cls: 'bg-surface-container text-primary', dot: 'bg-primary', label: 'Processing', pulse: true },
  QUEUED: { cls: 'bg-surface-container-high text-on-surface-variant', dot: 'bg-outline', label: 'Queued', pulse: true },
  PENDING: { cls: 'bg-surface-container-high text-on-surface-variant', dot: 'bg-outline', label: 'Pending' },
  DRAFT: { cls: 'bg-surface-container-high text-on-surface-variant', dot: 'bg-outline', label: 'Draft' },
  SUGGESTED: { cls: 'bg-surface-container-high text-on-surface-variant', dot: 'bg-outline', label: 'Suggested' },
  SKIPPED: { cls: 'bg-surface-container-high text-outline', dot: 'bg-outline-variant', label: 'Skipped' },
  SUPERSEDED: { cls: 'bg-surface-container-high text-outline', dot: 'bg-outline-variant', label: 'Superseded' },
  CANCELLED: { cls: 'bg-tertiary-fixed text-on-tertiary-fixed-variant', dot: 'bg-tertiary', label: 'Cancelled' },
  DEPRECATED: { cls: 'bg-tertiary-fixed text-on-tertiary-fixed-variant', dot: 'bg-tertiary', label: 'Deprecated' },
  WARNING: { cls: 'bg-amber-100 text-amber-800', dot: 'bg-warning', label: 'Warning' },
  FAILED: { cls: 'bg-error-container text-on-error-container', dot: 'bg-error', label: 'Failed' },
  BROKEN: { cls: 'bg-error-container text-on-error-container', dot: 'bg-error', label: 'Broken' },
  REJECTED: { cls: 'bg-error-container text-on-error-container', dot: 'bg-error', label: 'Rejected' },
  ERROR: { cls: 'bg-error-container text-on-error-container', dot: 'bg-error', label: 'Error' },
  BREAKING: { cls: 'bg-error-container text-on-error-container', dot: 'bg-error', label: 'Breaking' },
  SAFE: { cls: 'bg-secondary-fixed text-on-secondary-fixed', dot: 'bg-secondary', label: 'Safe' },
  INFO: { cls: 'bg-primary-fixed text-on-primary-fixed-variant', dot: 'bg-primary', label: 'Info' },
};

export function StatusPill({ status, label, className }: { status: string; label?: string; className?: string }) {
  const s = STATUS_STYLES[status] ?? { cls: 'bg-surface-container text-on-surface-variant', dot: 'bg-outline' };
  return (
    <span className={cx('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-space-sm py-0.5 font-code-mono text-label-sm font-semibold', s.cls, className)}>
      <span className={cx('h-1.5 w-1.5 rounded-full', s.dot, s.pulse && 'animate-pulse')} />
      {label ?? s.label ?? status}
    </span>
  );
}

export function Card({ children, className, as: As = 'section' }: { children: ReactNode; className?: string; as?: 'section' | 'div' | 'article' }) {
  return <As className={cx('rounded-xl border border-slate-200 bg-white', className)}>{children}</As>;
}

export function Spinner({ className }: { className?: string }) {
  return <Icon name="progress_activity" className={cx('animate-spin text-primary', className)} label="Loading" />;
}

export function PageLoader({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="flex min-h-[40vh] flex-col items-center justify-center gap-space-sm text-on-surface-variant" role="status" aria-live="polite">
      <Spinner className="text-[32px]" />
      <span className="font-body-sm text-body-sm">{label}</span>
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cx('animate-pulse rounded-lg bg-surface-container', className)} />;
}

export function ErrorState({ error, onRetry, title = 'Something went wrong' }: { error: unknown; onRetry?: () => void; title?: string }) {
  const status = error instanceof ApiError ? error.status : null;
  return (
    <div role="alert" className="flex flex-col items-center justify-center gap-space-sm rounded-xl bg-error-container/40 p-space-xl text-center">
      <Icon name={status === 404 ? 'search_off' : status === 403 ? 'block' : 'error'} className="text-[32px] text-error" />
      <h2 className="font-headline-sm text-headline-sm text-on-surface">{status === 404 ? 'Not found' : status === 403 ? 'Access denied' : title}</h2>
      <p className="max-w-md font-body-sm text-body-sm text-on-surface-variant">{errorMessage(error)}</p>
      {onRetry && (
        <Button variant="secondary" icon="refresh" onClick={onRetry}>
          Retry
        </Button>
      )}
    </div>
  );
}

export function EmptyState({ icon = 'inbox', title, description, action }: { icon?: string; title: string; description?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-space-sm p-space-xl text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-surface-container text-primary">
        <Icon name={icon} className="text-[26px]" />
      </div>
      <h3 className="font-headline-sm text-headline-sm text-on-surface">{title}</h3>
      {description && <p className="max-w-md font-body-sm text-body-sm text-on-surface-variant">{description}</p>}
      {action}
    </div>
  );
}

export function Pagination({ page, pageSize, total, onPage, label = 'records' }: { page: number; pageSize: number; total: number; onPage: (p: number) => void; label?: string }) {
  const { t } = useI18n();
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  return (
    <nav className="flex items-center justify-between gap-space-md" aria-label="Pagination">
      <span className="font-code-mono text-body-sm text-on-surface-variant">
        {from.toLocaleString()}–{to.toLocaleString()} {t('of', 'នៃ')} {total.toLocaleString()} {label}
      </span>
      <div className="flex items-center gap-1">
        <button type="button" className="inline-flex items-center gap-1 rounded-lg px-space-sm py-1 text-body-sm font-medium text-on-surface-variant transition-colors hover:bg-surface-container hover:text-on-surface disabled:opacity-40" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          <Icon name="chevron_left" className="text-[18px]" /> {t('Previous', 'មុន')}
        </button>
        <span className="px-space-sm font-code-mono text-body-sm text-on-surface">
          {t('Page', 'ទំព័រ')} {page} / {pages}
        </span>
        <button type="button" className="inline-flex items-center gap-1 rounded-lg px-space-sm py-1 text-body-sm font-medium text-on-surface-variant transition-colors hover:bg-surface-container hover:text-on-surface disabled:opacity-40" disabled={page >= pages} onClick={() => onPage(page + 1)}>
          {t('Next', 'បន្ទាប់')} <Icon name="chevron_right" className="text-[18px]" />
        </button>
      </div>
    </nav>
  );
}

/** Accessible modal dialog: focus moves inside once on open, Esc closes, background is inert to clicks. */
export function Modal({ open, onClose, title, children, footer, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const titleId = useId();
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const firstField =
      ref.current?.querySelector<HTMLElement>('input:not([type="hidden"]), select, textarea') ??
      ref.current?.querySelector<HTMLElement>('button, [href], [tabindex]:not([tabindex="-1"])');
    firstField?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onCloseRef.current();
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      prev?.focus();
    };
  }, [open]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/35 p-space-lg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby={titleId} className={cx('max-h-[90vh] w-full overflow-auto rounded-xl border border-slate-200 bg-white', wide ? 'max-w-4xl' : 'max-w-lg')}>
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
          <h2 id={titleId} className="text-base font-semibold text-slate-900">
            {title}
          </h2>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label="Close dialog">
            <Icon name="close" className="text-[18px]" />
          </button>
        </div>
        <div className="px-5 py-4">{children}</div>
        {footer && <div className="flex justify-end gap-2 border-t border-slate-100 bg-slate-50/70 px-5 py-3">{footer}</div>}
      </div>
    </div>
  );
}

export function Toaster() {
  const { toasts, dismiss } = useToasts();
  return (
    <div className="fixed bottom-24 right-space-lg z-[200] flex w-80 flex-col gap-space-sm" aria-live="polite">
      {toasts.map((t) => (
        <div
          key={t.id}
          role={t.kind === 'error' ? 'alert' : 'status'}
          className={cx(
            'flex items-start gap-space-sm rounded-xl px-space-md py-space-sm shadow-tier2 font-body-sm text-body-sm',
            t.kind === 'error' ? 'bg-error-container text-on-error-container' : t.kind === 'success' ? 'bg-secondary-fixed text-on-secondary-fixed' : 'bg-inverse-surface text-inverse-on-surface',
          )}
        >
          <Icon name={t.kind === 'error' ? 'error' : t.kind === 'success' ? 'check_circle' : 'info'} className="text-[18px]" />
          <span className="flex-1">{t.message}</span>
          <button type="button" onClick={() => dismiss(t.id)} aria-label="Dismiss notification">
            <Icon name="close" className="text-[16px]" />
          </button>
        </div>
      ))}
    </div>
  );
}

/** Banner used where a Stitch element depicts a capability that is not implemented yet. */
export function NotAvailableNote({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cx('flex items-start gap-space-sm rounded-lg bg-tertiary-fixed/60 px-space-md py-space-sm font-body-sm text-body-sm text-on-tertiary-fixed-variant', className)}>
      <Icon name="info" className="text-[18px]" />
      <span>{children}</span>
    </div>
  );
}

export function PageHeader({ eyebrow, title, actions }: { eyebrow?: ReactNode; title: ReactNode; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-col gap-space-md lg:flex-row lg:items-center lg:justify-between">
      <div className="flex flex-col gap-space-xs">
        {eyebrow && <div className="flex flex-wrap items-center gap-space-sm">{eyebrow}</div>}
        <h1 className="font-headline-lg text-headline-lg text-on-surface">{title}</h1>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-space-sm">{actions}</div>}
    </div>
  );
}
