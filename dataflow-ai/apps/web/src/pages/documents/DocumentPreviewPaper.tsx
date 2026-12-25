import { Icon } from '@/components/ui';
import { useState } from 'react';
import { cx } from '@/lib/format';

export type DocumentReportStyle = 'modern' | 'classic' | 'corporate' | 'minimal';

export const DOCUMENT_REPORT_STYLES: { key: DocumentReportStyle; label: string; badge?: string }[] = [
  { key: 'modern', label: 'Modern', badge: 'Default' },
  { key: 'classic', label: 'Classic Official' },
  { key: 'corporate', label: 'Corporate Navy' },
  { key: 'minimal', label: 'Minimal B&W' },
];

export function useDocumentReportStyle() {
  const [style, setStyleState] = useState<DocumentReportStyle>(() => {
    const saved = window.localStorage.getItem('nexora-doc-report-style');
    return saved === 'classic' || saved === 'corporate' || saved === 'minimal' ? saved : 'modern';
  });
  const setStyle = (next: DocumentReportStyle) => {
    setStyleState(next);
    window.localStorage.setItem('nexora-doc-report-style', next);
  };
  return [style, setStyle] as const;
}

export function DocumentStylePicker({
  value,
  onChange,
}: {
  value: DocumentReportStyle;
  onChange: (next: DocumentReportStyle) => void;
}) {
  return (
    <div className="inline-flex flex-wrap items-center gap-1 rounded-full bg-white p-1 shadow-2xs ring-1 ring-outline-variant/20">
      <span className="px-2 text-[10px] font-bold uppercase tracking-wider text-outline">Style:</span>
      {DOCUMENT_REPORT_STYLES.map((s) => (
        <button
          key={s.key}
          type="button"
          onClick={() => onChange(s.key)}
          className={cx(
            'rounded-full px-2.5 py-1 text-[11px] font-bold transition-colors',
            value === s.key ? 'bg-primary text-white shadow-2xs' : 'text-on-surface-variant hover:bg-surface-container-low',
          )}
        >
          {s.label}
          {s.badge ? ` (${s.badge})` : ''}
        </button>
      ))}
    </div>
  );
}

export interface DocBlock {
  id: string;
  type: 'HEADER' | 'IMAGE' | 'TEXT' | 'KEY_VALUE_GRID' | 'ITEMS_TABLE' | 'TOTALS_BOX' | 'QR_CODE' | 'BARCODE' | 'SIGNATURE_ROW' | 'DIVIDER' | 'FOOTER';
  title?: string;
  content?: string;
  align?: 'left' | 'center' | 'right';
  fontSize?: number;
  color?: string;
  bold?: boolean;
  imageUrl?: string | null;
  logoSize?: number;
  logoPosition?: 'left' | 'right' | 'top';
  showLogo?: boolean;
  fields?: { label: string; value: string }[];
  columns?: { key: string; label: string; align?: 'left' | 'right' }[];
  qrValue?: string;
  signatures?: string[];
}

export interface DocLayout {
  marginMm: number;
  fontFamily: string;
  accentColor: string;
  showPageNumbers: boolean;
  logoUrl?: string | null;
  blocks: DocBlock[];
}

function resolveVars(str: string | undefined, data: Record<string, unknown>): string {
  if (!str) return '';
  return str.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_m, path: string) => {
    const parts = path.split('.');
    let cur: unknown = data;
    for (const p of parts) {
      if (cur && typeof cur === 'object' && p in (cur as Record<string, unknown>)) {
        cur = (cur as Record<string, unknown>)[p];
      } else {
        return `{{${path}}}`;
      }
    }
    return cur === null || cur === undefined ? '' : String(cur);
  });
}

export const SAMPLE_PREVIEW_DATA: Record<string, unknown> = {
  company: { name: 'AutoBooks SME Co., Ltd', tin: 'K001-902345678', phone: '+855 23 888 999', address: 'Phnom Penh, Cambodia', currency: 'USD', exchangeRateKhr: 4100 },
  customer: { name: 'Sokha Trading Co.', phone: '+855 12 345 678', address: 'St. 271, Phnom Penh' },
  invoice: { number: 'INV-202611-0001', date: new Date().toISOString().slice(0, 10), due_date: new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10), total: '$264.00', currency: 'USD' },
  payment: { method: 'Bakong KHQR', reference: 'KHQR-992841', received: 264, change: 0 },
  receipt: { branch: 'Phnom Penh HQ', cashier: 'Dara Chan' },
  student: { name: 'Chan Sreypov', id: 'STU-2026-0142', grade: 'Grade 10-A', registration_date: new Date().toISOString().slice(0, 10), guardian: 'Chan Sophea' },
  report: { title: 'Executive Sales & Profit Report', period: 'Q4 2026', dataset: 'Sale Report Data', rows: '9,648', author: 'Workspace Admin' },
  items: [
    { name: 'Premium Arabica Coffee 1kg', quantity: 4, unit_price: 25, total: 100 },
    { name: 'Organic Matcha Tin 500g', quantity: 2, unit_price: 70, total: 140 },
  ],
};

export function DocumentPreviewPaper({
  layout,
  paperSize,
  orientation,
  data,
  totals,
  status,
  reportStyle = 'modern',
  selectedBlockId,
  onSelectBlock,
}: {
  layout: DocLayout;
  paperSize: string;
  orientation: string;
  data?: Record<string, unknown>;
  totals?: { subtotal: number; discountAmount: number; taxAmount: number; totalAmount: number; paidAmount: number; currency: string; paymentStatus?: string };
  status?: string;
  reportStyle?: DocumentReportStyle;
  selectedBlockId?: string | null;
  onSelectBlock?: (id: string) => void;
}) {
  const rawCtx = data ?? SAMPLE_PREVIEW_DATA;
  const compObj = (rawCtx.company && typeof rawCtx.company === 'object' ? rawCtx.company : {}) as Record<string, unknown>;
  const ordObj = (rawCtx.order && typeof rawCtx.order === 'object' ? rawCtx.order : {}) as Record<string, unknown>;
  const rcpObj = (rawCtx.receipt && typeof rawCtx.receipt === 'object' ? rawCtx.receipt : {}) as Record<string, unknown>;
  const ctx: Record<string, unknown> = {
    ...rawCtx,
    receipt: {
      branch: rcpObj.branch || compObj.name || 'Main Branch',
      cashier: rcpObj.cashier || ordObj.seller || 'Cashier',
      ...rcpObj,
    },
  };
  const items = Array.isArray(ctx.items) ? (ctx.items as Record<string, unknown>[]) : [];
  const isThermal = paperSize === 'THERMAL_58MM' || paperSize === 'THERMAL_80MM';
  const rawAccent = layout.accentColor || '#4F46E5';
  const accent = reportStyle === 'minimal' ? '#0F172A' : reportStyle === 'classic' ? '#1E3A5F' : rawAccent;
  const t = totals ?? { subtotal: 240, discountAmount: 0, taxAmount: 24, totalAmount: 264, paidAmount: 264, currency: 'USD', paymentStatus: 'PAID' };
  const sym = t.currency === 'KHR' ? '៛' : '$';
  const rate = Number((ctx.company as Record<string, unknown> | undefined)?.exchangeRateKhr ?? 4100) || 4100;

  const widthClass =
    paperSize === 'THERMAL_58MM'
      ? 'max-w-[260px]'
      : paperSize === 'THERMAL_80MM'
        ? 'max-w-[330px]'
        : paperSize === 'A5'
          ? 'max-w-[520px]'
          : orientation === 'LANDSCAPE'
            ? 'max-w-[920px]'
            : 'max-w-[700px]';

  return (
    <div
      className={cx(
        'relative mx-auto w-full rounded-2xl bg-white text-slate-900 shadow-lg ring-1 ring-slate-200 transition-all print:max-w-none print:rounded-none print:shadow-none print:ring-0',
        widthClass,
        isThermal ? 'p-4 text-[11px]' : 'p-8 text-xs',
      )}
      style={{ fontFamily: "'Kantumruy Pro', 'Inter', sans-serif" }}
    >
      {status === 'VOIDED' && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <span className="-rotate-12 rounded-xl border-4 border-rose-500/40 px-6 py-2 text-4xl font-black tracking-widest text-rose-500/30">
            VOIDED
          </span>
        </div>
      )}

      <div className="space-y-4">
        {(layout.blocks ?? []).map((blk) => {
          const isSel = selectedBlockId === blk.id;
          const wrapCls = onSelectBlock
            ? cx(
                'cursor-pointer rounded-xl p-1.5 transition-all',
                isSel ? 'bg-indigo-50/60 ring-2 ring-primary' : 'hover:bg-slate-50/80 hover:ring-1 hover:ring-slate-300',
              )
            : '';

          return (
            <div key={blk.id} className={wrapCls} onClick={() => onSelectBlock?.(blk.id)}>
              {blk.type === 'IMAGE' && (
                <div
                  className={cx(
                    'flex',
                    blk.align === 'center' ? 'justify-center' : blk.align === 'right' ? 'justify-end' : 'justify-start',
                  )}
                >
                  {blk.imageUrl || layout.logoUrl ? (
                    <img
                      src={(blk.imageUrl || layout.logoUrl) ?? ''}
                      alt={blk.title || 'Logo'}
                      style={{ maxHeight: `${blk.logoSize ?? 64}px` }}
                      className="max-w-full rounded-lg object-contain"
                    />
                  ) : (
                    <div className="flex h-16 w-36 items-center justify-center rounded-xl border border-dashed border-slate-300 bg-slate-50 text-[11px] font-semibold text-slate-400">
                      Upload Logo / Image
                    </div>
                  )}
                </div>
              )}

              {blk.type === 'HEADER' && (() => {
                const activeLogo = blk.showLogo === false ? null : blk.imageUrl || layout.logoUrl || (typeof compObj.logoUrl === 'string' ? compObj.logoUrl : null);
                const lSize = blk.logoSize ?? 48;
                const lPos = blk.logoPosition ?? 'left';
                const logoEl = activeLogo ? (
                  <img
                    src={activeLogo}
                    alt="Company logo"
                    style={{ height: `${lSize}px`, maxWidth: `${lSize * 2.5}px` }}
                    className={cx(
                      'shrink-0 rounded-lg object-contain',
                      reportStyle === 'corporate' && !isThermal && 'bg-white p-1',
                      lPos === 'top' && (blk.align === 'center' ? 'mx-auto mb-2' : blk.align === 'right' ? 'ml-auto mb-2' : 'mb-2'),
                    )}
                  />
                ) : null;
                const textEl = (
                  <div className="min-w-0 flex-1">
                    <div
                      className={cx('font-black tracking-tight', isThermal ? 'text-sm' : 'text-xl')}
                      style={{ color: reportStyle === 'corporate' && !isThermal ? '#FFFFFF' : blk.color || accent, fontSize: blk.fontSize ? `${blk.fontSize}px` : undefined }}
                    >
                      {resolveVars(blk.title, ctx)}
                    </div>
                    {blk.content && (
                      <div className={cx('mt-0.5 text-[11px]', reportStyle === 'corporate' && !isThermal ? 'text-slate-300' : 'text-slate-500')}>
                        {resolveVars(blk.content, ctx)}
                      </div>
                    )}
                  </div>
                );
                const body =
                  lPos === 'top' || !logoEl ? (
                    <>
                      {logoEl}
                      {textEl}
                    </>
                  ) : (
                    <div className={cx('flex items-center gap-3.5', lPos === 'right' && 'flex-row-reverse')}>
                      {logoEl}
                      {textEl}
                    </div>
                  );

                return reportStyle === 'corporate' && !isThermal ? (
                  <div className={cx('rounded-xl bg-[#141B2D] px-5 py-4 text-white', blk.align === 'center' ? 'text-center' : blk.align === 'right' ? 'text-right' : 'text-left')}>
                    {body}
                  </div>
                ) : (
                  <div
                    className={cx(
                      'pb-3',
                      reportStyle === 'classic' ? 'border-b-4 border-double' : reportStyle === 'minimal' ? 'border-b' : 'border-b-2',
                      blk.align === 'center' ? 'text-center' : blk.align === 'right' ? 'text-right' : 'text-left',
                    )}
                    style={{ borderColor: accent }}
                  >
                    {body}
                  </div>
                );
              })()}

              {blk.type === 'DIVIDER' && <hr className="border-dashed border-slate-300" />}

              {blk.type === 'TEXT' && (
                <p
                  className={cx(blk.bold && 'font-bold', blk.align === 'center' ? 'text-center' : blk.align === 'right' ? 'text-right' : 'text-left')}
                  style={{ color: blk.color, fontSize: blk.fontSize ? `${blk.fontSize}px` : undefined }}
                >
                  {resolveVars(blk.content || blk.title, ctx)}
                </p>
              )}

              {blk.type === 'KEY_VALUE_GRID' && blk.fields && (
                <div>
                  {blk.title && <div className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-500">{blk.title}</div>}
                  <div className={cx('grid gap-2', isThermal ? 'grid-cols-1' : 'grid-cols-2')}>
                    {blk.fields.map((f, i) => (
                      <div
                        key={i}
                        className={cx(
                          'px-2.5 py-1.5',
                          reportStyle === 'modern' && 'rounded-lg bg-slate-50/80',
                          reportStyle === 'classic' && 'border border-slate-300 bg-white',
                          reportStyle === 'corporate' && 'rounded-lg border border-slate-200 bg-slate-50/50',
                          reportStyle === 'minimal' && 'border-b border-slate-200 px-0',
                          isThermal && 'flex items-center justify-between',
                        )}
                      >
                        <div className="text-[10px] text-slate-500">{f.label}</div>
                        <div className="font-semibold text-slate-900">{resolveVars(f.value, ctx) || '—'}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {blk.type === 'ITEMS_TABLE' && (
                <div>
                  {blk.title && <div className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-500">{blk.title}</div>}
                  <table className={cx('w-full border-collapse text-left', reportStyle === 'classic' && 'border border-slate-300')}>
                    <thead>
                      <tr
                        className={cx(
                          'text-[10px] uppercase',
                          reportStyle === 'corporate'
                            ? 'bg-slate-800 text-white'
                            : reportStyle === 'minimal'
                              ? 'border-b-2 border-slate-900 bg-white text-slate-900'
                              : 'bg-slate-100 text-slate-600',
                        )}
                      >
                        {(blk.columns ?? [{ key: 'name', label: 'Item' }, { key: 'quantity', label: 'Qty', align: 'right' }, { key: 'total', label: 'Total', align: 'right' }]).map((c) => (
                          <th key={c.key} className={cx('px-2 py-1.5 font-bold', c.align === 'right' && 'text-right')}>
                            {c.label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {items.map((it, idx) => (
                        <tr key={idx}>
                          {(blk.columns ?? [{ key: 'name', label: 'Item' }, { key: 'quantity', label: 'Qty', align: 'right' }, { key: 'total', label: 'Total', align: 'right' }]).map((c) => {
                            const v = it[c.key];
                            const formatted =
                              typeof v === 'number' && (c.key === 'unit_price' || c.key === 'total')
                                ? `${sym}${v.toLocaleString(undefined, { minimumFractionDigits: 2 })}`
                                : String(v ?? '—');
                            return (
                              <td key={c.key} className={cx('px-2 py-1.5', c.align === 'right' && 'text-right font-code-mono')}>
                                {formatted}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {blk.type === 'TOTALS_BOX' && (
                <div className={cx('ml-auto space-y-1 rounded-xl bg-slate-50 p-3', isThermal ? 'w-full' : 'w-64')}>
                  <div className="flex justify-between text-slate-600">
                    <span>Subtotal</span>
                    <span className="font-code-mono">{sym}{t.subtotal.toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
                  </div>
                  {t.discountAmount > 0 && (
                    <div className="flex justify-between text-slate-600">
                      <span>Discount</span>
                      <span className="font-code-mono">-{sym}{t.discountAmount.toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
                    </div>
                  )}
                  {t.taxAmount > 0 && (
                    <div className="flex justify-between text-slate-600">
                      <span>Tax / VAT</span>
                      <span className="font-code-mono">{sym}{t.taxAmount.toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
                    </div>
                  )}
                  <div className="flex justify-between border-t border-slate-200 pt-1.5 text-sm font-black" style={{ color: accent }}>
                    <span>TOTAL</span>
                    <span className="font-code-mono">{sym}{t.totalAmount.toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
                  </div>
                  {t.currency === 'USD' && (
                    <div className="flex justify-between text-[10px] text-slate-500">
                      <span>KHR Equivalent</span>
                      <span className="font-code-mono">{Math.round(t.totalAmount * rate).toLocaleString()} ៛</span>
                    </div>
                  )}
                  {t.paidAmount > 0 && (
                    <div className="flex justify-between text-[11px] font-bold text-emerald-700">
                      <span>Paid ({t.paymentStatus ?? 'PAID'})</span>
                      <span className="font-code-mono">{sym}{t.paidAmount.toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
                    </div>
                  )}
                </div>
              )}

              {blk.type === 'QR_CODE' && (
                <div className={cx('flex items-center gap-3', isThermal && 'flex-col text-center')}>
                  <div className="flex h-16 w-16 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-800">
                    <Icon name="qr_code_2" className="text-[46px]" />
                  </div>
                  <div className="text-[10px] text-slate-500">
                    <div className="font-bold text-slate-700">{blk.title || 'Verification QR'}</div>
                    <div className="font-code-mono">{resolveVars(blk.qrValue, ctx)}</div>
                  </div>
                </div>
              )}

              {blk.type === 'SIGNATURE_ROW' && blk.signatures && !isThermal && (
                <div className="grid gap-6 pt-6" style={{ gridTemplateColumns: `repeat(${blk.signatures.length}, minmax(0, 1fr))` }}>
                  {blk.signatures.map((s, i) => (
                    <div key={i} className="text-center">
                      <div className="mx-auto mb-1.5 h-10 border-b border-slate-400" />
                      <div className="text-[10px] font-semibold text-slate-600">{s}</div>
                    </div>
                  ))}
                </div>
              )}

              {blk.type === 'FOOTER' && (
                <div className="border-t border-slate-100 pt-2 text-center text-[10px] text-slate-500">
                  {resolveVars(blk.content, ctx)}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
