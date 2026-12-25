import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { EmptyState, ErrorState, Icon, Skeleton } from '@/components/ui';
import { api, downloadUrl } from '@/lib/api';
import { cx, fmtDateTime } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast } from '@/stores';
import { TRANSFER_STATUS_META, btnPrimary, btnSecondary, cardCls, Field, fieldCls, formatCell, openPrintWindow, reportTableHtml, useCompanyRole, type StockReport, type TransferStatus, type Warehouse } from './stockShared';

type ReportType = 'on_hand' | 'low_stock' | 'valuation' | 'movements' | 'transfers';

const REPORTS: { key: ReportType; icon: string; en: string; km: string; desc: string; dates?: boolean; landscape?: boolean }[] = [
  { key: 'on_hand', icon: 'inventory_2', en: 'Stock on hand', km: 'ស្តុកនៅសល់', desc: 'Every product in every warehouse with value and status.', landscape: true },
  { key: 'low_stock', icon: 'warning', en: 'Low & out of stock', km: 'ស្តុកទាប / អស់', desc: 'What to reorder or transfer, with the suggested quantity.', landscape: true },
  { key: 'valuation', icon: 'payments', en: 'Valuation by warehouse', km: 'តម្លៃស្តុកតាមឃ្លាំង', desc: 'Units, SKUs and value per warehouse.' },
  { key: 'movements', icon: 'swap_vert', en: 'Stock movements', km: 'ចលនាស្តុក', desc: 'Every receipt, sale, adjustment and transfer in a period.', dates: true, landscape: true },
  { key: 'transfers', icon: 'local_shipping', en: 'Transfers', km: 'ការផ្ទេរ', desc: 'Transfers with requested, received and short quantities.', dates: true, landscape: true },
];

const ON_HAND_STATUSES = ['Out of stock', 'Low stock', 'Healthy', 'Overstock'];
const MOVEMENT_TYPES = ['OPENING', 'RECEIPT', 'SALE_ISSUE', 'RETURN', 'SUPPLIER_RETURN', 'DAMAGED', 'ADJUSTMENT', 'TRANSFER'];

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function ReportsSection({ warehouses }: { warehouses: Warehouse[] }) {
  const { t, km } = useI18n();
  const { company } = useCompanyRole();
  const [type, setType] = useState<ReportType>('on_hand');
  const today = new Date();
  const [filters, setFilters] = useState({ warehouseId: '', status: '', movementType: '', q: '', from: ymd(new Date(today.getFullYear(), today.getMonth(), 1)), to: ymd(today) });
  const meta = REPORTS.find((r) => r.key === type)!;
  const query = useMemo(() => {
    const f: Record<string, string | undefined> = { warehouseId: filters.warehouseId || undefined, q: filters.q.trim() || undefined };
    if (type === 'on_hand' || type === 'transfers') f.status = filters.status || undefined;
    if (type === 'movements') f.movementType = filters.movementType || undefined;
    if (meta.dates) Object.assign(f, { from: filters.from || undefined, to: filters.to || undefined });
    return f;
  }, [filters, type, meta.dates]);

  const q = useQuery({
    queryKey: ['stock', 'report', company?.id, type, query],
    queryFn: () => api<{ report: StockReport; companyName: string }>(`/commerce/inventory/reports/${type}`, { query }),
    enabled: Boolean(company?.id),
  });
  const set = (k: keyof typeof filters, v: string) => setFilters((f) => ({ ...f, [k]: v }));
  const exportAs = (format: 'csv' | 'xlsx') => downloadUrl(`/commerce/inventory/reports/${type}`, { ...query, format });
  const print = () => {
    if (!q.data) return;
    const r = q.data.report;
    const ok = openPrintWindow({ title: r.title, companyName: q.data.companyName, subtitle: r.filtersLabel, bodyHtml: reportTableHtml(r), landscape: meta.landscape });
    if (!ok) toast.error(t('Allow pop-ups for this site to print.', 'សូមអនុញ្ញាត pop-up ដើម្បីបោះពុម្ព។'));
  };

  const report = q.data?.report;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="flex flex-wrap gap-1.5" role="tablist" aria-label={t('Report type', 'ប្រភេទរបាយការណ៍')}>
          {REPORTS.map((r) => (
            <button
              key={r.key}
              type="button"
              role="tab"
              aria-selected={type === r.key}
              title={r.desc}
              onClick={() => setType(r.key)}
              className={cx(
                'inline-flex h-9 items-center gap-1.5 rounded-full border px-3.5 text-[13px] font-semibold transition',
                type === r.key ? 'border-blue-600 bg-blue-600 text-white shadow-sm' : 'border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-blue-700',
              )}
            >
              <Icon name={r.icon} className="text-[17px]" /> {km ? r.km : r.en}
            </button>
          ))}
        </div>
      </div>

      <section className={cardCls}>
        <div className="flex flex-wrap items-end gap-3 border-b border-slate-100 p-4">
          <div className="w-48">
            <Field label={t('Warehouse', 'ឃ្លាំង')}>
              <select className={fieldCls} value={filters.warehouseId} onChange={(e) => set('warehouseId', e.target.value)}>
                <option value="">{t('All warehouses', 'ឃ្លាំងទាំងអស់')}</option>
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          {type === 'on_hand' && (
            <div className="w-40">
              <Field label={t('Status', 'ស្ថានភាព')}>
                <select className={fieldCls} value={filters.status} onChange={(e) => set('status', e.target.value)}>
                  <option value="">{t('Any', 'ទាំងអស់')}</option>
                  {ON_HAND_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
          )}
          {type === 'transfers' && (
            <div className="w-44">
              <Field label={t('Status', 'ស្ថានភាព')}>
                <select className={fieldCls} value={filters.status} onChange={(e) => set('status', e.target.value)}>
                  <option value="">{t('Any', 'ទាំងអស់')}</option>
                  {(Object.keys(TRANSFER_STATUS_META) as TransferStatus[]).map((s) => (
                    <option key={s} value={s}>
                      {km ? TRANSFER_STATUS_META[s].km : TRANSFER_STATUS_META[s].en}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
          )}
          {type === 'movements' && (
            <div className="w-44">
              <Field label={t('Movement type', 'ប្រភេទចលនា')}>
                <select className={fieldCls} value={filters.movementType} onChange={(e) => set('movementType', e.target.value)}>
                  <option value="">{t('Any', 'ទាំងអស់')}</option>
                  {MOVEMENT_TYPES.map((s) => (
                    <option key={s} value={s}>
                      {s.replace(/_/g, ' ').toLowerCase()}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
          )}
          {meta.dates && (
            <>
              <div className="w-40">
                <Field label={t('From', 'ពី')}>
                  <input className={fieldCls} type="date" value={filters.from} onChange={(e) => set('from', e.target.value)} />
                </Field>
              </div>
              <div className="w-40">
                <Field label={t('To', 'ដល់')}>
                  <input className={fieldCls} type="date" value={filters.to} onChange={(e) => set('to', e.target.value)} />
                </Field>
              </div>
            </>
          )}
          {type !== 'valuation' && (
            <div className="min-w-[180px] flex-1">
              <Field label={t('Search', 'ស្វែងរក')}>
                <input className={fieldCls} value={filters.q} onChange={(e) => set('q', e.target.value)} placeholder={t('Product, SKU, reference…', 'ផលិតផល SKU ឯកសារ…')} />
              </Field>
            </div>
          )}
          <div className="ml-auto flex flex-wrap gap-2">
            <button type="button" className={btnSecondary} disabled={!report} onClick={print}>
              <Icon name="print" className="text-[16px]" /> {t('Print / PDF', 'បោះពុម្ព / PDF')}
            </button>
            <button type="button" className={btnSecondary} disabled={!report} onClick={() => exportAs('csv')}>
              <Icon name="description" className="text-[16px]" /> CSV
            </button>
            <button type="button" className={btnPrimary} disabled={!report} onClick={() => exportAs('xlsx')}>
              <Icon name="table_view" className="text-[16px]" /> {t('Export Excel', 'នាំចេញ Excel')}
            </button>
          </div>
        </div>

        {q.isError ? (
          <div className="p-4">
            <ErrorState error={q.error} onRetry={() => q.refetch()} />
          </div>
        ) : !report ? (
          <div className="space-y-2 p-4">
            {[0, 1, 2, 3, 4].map((i) => (
              <Skeleton key={i} className="h-8" />
            ))}
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-baseline justify-between gap-2 px-4 pt-3">
              <div>
                <h2 className="text-base font-bold text-slate-900">{report.title}</h2>
                <p className="text-[12px] text-slate-500">{report.filtersLabel}</p>
              </div>
              <p className="text-[11px] text-slate-400">
                {report.rows.length.toLocaleString()} {t('rows', 'ជួរ')} · {t('generated', 'បង្កើត')} {fmtDateTime(report.generatedAt)}
                {q.isFetching && ` · ${t('refreshing…', 'កំពុងផ្ទុក…')}`}
              </p>
            </div>
            {report.rows.length === 0 ? (
              <EmptyState icon="summarize" title={t('No rows for these filters', 'គ្មានទិន្នន័យ')} />
            ) : (
              <div className="max-h-[60vh] overflow-auto p-4 pt-3">
                <table className="w-full text-[13px]">
                  <thead className="sticky top-0">
                    <tr className="bg-slate-100 text-left text-[11px] uppercase tracking-wide text-slate-600">
                      {report.columns.map((c) => (
                        <th key={c.key} className={cx('whitespace-nowrap px-2.5 py-2', c.type === 'int' || c.type === 'money' ? 'text-right' : '')}>
                          {c.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {report.rows.slice(0, 1000).map((row, i) => (
                      <tr key={i} className="border-t border-slate-100">
                        {report.columns.map((c) => (
                          <td key={c.key} className={cx('px-2.5 py-1.5', c.type === 'int' || c.type === 'money' ? 'text-right font-mono' : '', c.type === 'datetime' || c.type === 'date' ? 'whitespace-nowrap' : '')}>
                            {formatCell(c.type, row[c.key])}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                  {report.totals && (
                    <tfoot>
                      <tr className="border-t-2 border-slate-300 bg-slate-50 font-bold">
                        {report.columns.map((c, i) => (
                          <td key={c.key} className={cx('px-2.5 py-2', c.type === 'int' || c.type === 'money' ? 'text-right font-mono' : '')}>
                            {i === 0 ? t('Total', 'សរុប') : formatCell(c.type, report.totals![c.key])}
                          </td>
                        ))}
                      </tr>
                    </tfoot>
                  )}
                </table>
                {(report.rows.length > 1000 || report.truncated) && (
                  <p className="mt-2 text-[12px] text-amber-700">
                    {report.truncated
                      ? t('The report hit the 20,000-row limit — narrow the filters.', 'របាយការណ៍លើស 20,000 ជួរ — សូមកំណត់តម្រង។')
                      : t('The preview shows the first 1,000 rows; print and export include them all.', 'បង្ហាញ 1,000 ជួរដំបូង; បោះពុម្ព និងនាំចេញមានទាំងអស់។')}
                  </p>
                )}
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
