import type { ReactNode } from 'react';
import { Icon } from '@/components/ui';
import { useBranding } from '@/lib/branding';

/** Split-screen auth layout using the Stitch palette (navy rail + indigo accents). */
export function AuthLayout({ title, subtitle, children, footer }: { title: string; subtitle?: string; children: ReactNode; footer?: ReactNode }) {
  const { companyName } = useBranding();
  return (
    <div className="grid min-h-screen bg-surface lg:grid-cols-[1fr_520px]">
      <section className="relative hidden overflow-hidden bg-inverse-surface p-12 text-inverse-on-surface lg:flex lg:flex-col lg:justify-between">
        <div className="pointer-events-none absolute -right-24 -top-24 h-96 w-96 rounded-full bg-primary-container/30 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-24 left-24 h-80 w-80 rounded-full bg-secondary-fixed-dim/10 blur-2xl" />
        <div className="relative flex items-center gap-space-sm">
          <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary-container">
            <Icon name="hub" className="text-[24px] text-on-primary" />
          </span>
          <span className="flex flex-col">
            <span className="font-headline-md text-headline-md text-surface-bright">AutoBooks</span>
            <span className="font-label-md text-label-md uppercase tracking-wider text-tertiary-fixed-dim">{companyName}</span>
          </span>
        </div>
        <div className="relative max-w-xl space-y-space-lg">
          <h2 className="font-headline-xl text-headline-xl text-surface-bright">One click of a sale. Every report generated automatically.</h2>
          <p className="font-body-lg text-body-lg text-tertiary-fixed-dim">
            Run Customer, Stock, Vendor, Invoice, HR &amp; Payroll, and double-entry accounting in one SAP-style ERP — with Social, AI &amp; Manual Sales and bank-grade data security.
          </p>
          <ol className="grid grid-cols-2 gap-space-sm font-code-mono text-code-mono text-tertiary-fixed">
            {['1-Click Sale → Auto Reports', 'Social, AI & Manual Sales', 'Customer & Invoice Center', 'Multi-Warehouse Stock', 'Vendor & 3-Way Match', 'HR, Payroll & Voice AI'].map((s, i) => (
              <li key={s} className="flex items-center gap-space-sm rounded-lg bg-on-background/30 px-space-md py-space-sm">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-primary-container text-[10px] text-on-primary">{i + 1}</span>
                {s}
              </li>
            ))}
          </ol>
        </div>
        <p className="relative font-code-mono text-label-sm text-outline-variant">AutoBooks Enterprise ERP · AES-256 Encrypted · Web, iPhone &amp; iPad</p>
      </section>
      <section className="flex items-center justify-center p-space-xl">
        <div className="w-full max-w-sm space-y-space-xl">
          <div className="space-y-space-xs">
            <div className="flex items-center gap-space-sm lg:hidden">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary-container">
                <Icon name="hub" className="text-[20px] text-on-primary" />
              </span>
              <span className="font-headline-sm text-headline-sm">AutoBooks</span>
            </div>
            <span className="font-label-md text-label-md uppercase tracking-wider text-primary">{companyName} workspace</span>
            <h1 className="font-headline-lg text-headline-lg text-on-surface">{title}</h1>
            {subtitle && <p className="font-body-md text-body-md text-on-surface-variant">{subtitle}</p>}
          </div>
          {children}
          {footer}
        </div>
      </section>
    </div>
  );
}

export function Field({ label, error, children, htmlFor }: { label: string; error?: string; children: ReactNode; htmlFor: string }) {
  return (
    <div className="space-y-1">
      <label htmlFor={htmlFor} className="font-label-md text-label-md uppercase tracking-wider text-on-surface-variant">
        {label}
      </label>
      {children}
      {error && (
        <p role="alert" className="font-body-sm text-body-sm text-error">
          {error}
        </p>
      )}
    </div>
  );
}

export const inputCls =
  'h-10 w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-space-md font-body-md text-body-md text-on-surface placeholder:text-outline focus:border-primary-container focus:outline-none focus:ring-[3px] focus:ring-primary-container/15';
