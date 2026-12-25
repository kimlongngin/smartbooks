import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { EmptyState, ErrorState, Icon, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany } from '@/stores';
import { Chip, PageTitle, Panel, btnPrimary, btnSecondary, money, shortDate } from './shared';

interface Line {
  id: string;
  productId: string | null;
  productName: string;
  sku: string | null;
  quantity: number;
  fulfilledQty: number;
  need: number;
  onHand: number | null;
  canShip: number;
  tracked: boolean;
}
interface Order {
  id: string;
  orderNumber: string;
  orderDate: string;
  status: string;
  channel: string;
  customerName: string;
  customerPhone: string | null;
  total: number;
  paid: number;
  paymentStatus: string;
  readiness: 'READY' | 'PARTIAL' | 'WAITING';
  missingCost: boolean;
  lines: Line[];
}
interface Worksheet {
  orders: Order[];
  counts: { ready: number; partial: number; waiting: number };
  shortages: { productId: string; name: string; onHand: number; needed: number; toOrder: number }[];
}

/**
 * QuickBooks "Sales Order Fulfillment Worksheet": open orders whose stock is not out yet, and which can go now
 * with the stock on hand (oldest order first). Ship one or every ready order at once.
 */
export default function FulfillmentPage() {
  const { km, t } = useI18n();
  const company = useActiveCompany();
  const qc = useQueryClient();
  const [filter, setFilter] = useState<'ALL' | 'READY' | 'PARTIAL' | 'WAITING'>('ALL');
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const q = useQuery({
    queryKey: ['customer-tools', 'fulfillment', company?.id],
    queryFn: () => api<Worksheet>('/commerce/customer-tools/fulfillment'),
    enabled: Boolean(company?.id),
  });
  const d = q.data;
  const rows = useMemo(() => (d ? d.orders.filter((o) => filter === 'ALL' || o.readiness === filter) : []), [d, filter]);
  const ready = useMemo(() => (d ? d.orders.filter((o) => o.readiness === 'READY') : []), [d]);

  const shipOne = async (o: Order) => {
    if (o.status === 'PENDING') await api(`/commerce/orders/${o.id}/confirm`, { method: 'POST', body: { cutStock: true } });
    else await api(`/commerce/orders/${o.id}/cut-stock`, { method: 'POST', body: {} });
  };
  const ship = async (list: Order[]) => {
    if (!list.length) return;
    setBusy(list.length === 1 ? list[0].id : 'many');
    let ok = 0;
    const errors: string[] = [];
    for (const o of list) {
      try {
        await shipOne(o);
        ok += 1;
      } catch (e) {
        errors.push(`${o.orderNumber}: ${errorMessage(e)}`);
      }
    }
    setBusy(null);
    setPicked(new Set());
    if (ok) toast.success(t(`${ok} order(s) shipped — stock taken out`, `បានដឹក ${ok} ការបញ្ជាទិញ — ស្តុកបានកាត់`));
    if (errors.length) toast.error(errors.slice(0, 3).join('\n'));
    await qc.invalidateQueries({ queryKey: ['customer-tools'] });
    void qc.invalidateQueries({ queryKey: ['commerce'] });
    void qc.invalidateQueries({ queryKey: ['stock'] });
  };

  const READY_META = {
    READY: { tone: 'green' as const, icon: 'check_circle', en: 'Can ship now', km: 'អាចដឹកបានឥឡូវ' },
    PARTIAL: { tone: 'amber' as const, icon: 'timelapse', en: 'Part in stock', km: 'មានស្តុកខ្លះ' },
    WAITING: { tone: 'red' as const, icon: 'hourglass_empty', en: 'Waiting for stock', km: 'រង់ចាំស្តុក' },
  };

  return (
    <UserShell breadcrumb={t('Fulfillment worksheet', 'តារាងរៀបចំដឹកជញ្ជូន')}>
      <div className="flex flex-col gap-4 py-5" style={km ? { fontFamily: "'Kantumruy Pro', Inter, sans-serif" } : undefined}>
        <PageTitle
          icon="local_shipping"
          gradient="from-amber-500 to-orange-600"
          title={t('Fulfillment worksheet', 'តារាងរៀបចំដឹកជញ្ជូន')}
          subtitle={t('Orders waiting to go out, and which ones the stock on hand can cover (oldest order first). Ship a ready order to take its stock out.', 'ការបញ្ជាទិញដែលរង់ចាំដឹក និងមួយណាដែលស្តុកអាចគ្រប់ (ចាប់ពីចាស់បំផុត)។')}
          actions={
            <>
              <Link to="/app/stock?action=receive" className={btnSecondary}>
                <Icon name="add_box" className="text-[18px]" /> {t('Receive stock', 'ទទួលស្តុក')}
              </Link>
              <button type="button" disabled={!ready.length || Boolean(busy)} onClick={() => ship(picked.size ? ready.filter((o) => picked.has(o.id)) : ready)} className={btnPrimary}>
                <Icon name={busy === 'many' ? 'progress_activity' : 'local_shipping'} className={cx('text-[18px]', busy === 'many' && 'animate-spin')} />
                {picked.size ? t(`Ship ${picked.size} selected`, `ដឹក ${picked.size} ដែលបានជ្រើស`) : t(`Ship all ready (${ready.length})`, `ដឹកទាំងអស់ដែលរួចរាល់ (${ready.length})`)}
              </button>
            </>
          }
        />

        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : !d ? (
          <Skeleton className="h-96 rounded-2xl" />
        ) : (
          <div className="grid gap-4 xl:grid-cols-[1fr_300px]">
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    ['ALL', t('All open', 'ទាំងអស់'), d.orders.length, 'slate'],
                    ['READY', t('Can ship now', 'អាចដឹកបាន'), d.counts.ready, 'green'],
                    ['PARTIAL', t('Part in stock', 'មានខ្លះ'), d.counts.partial, 'amber'],
                    ['WAITING', t('Waiting for stock', 'រង់ចាំស្តុក'), d.counts.waiting, 'red'],
                  ] as const
                ).map(([k, label, n]) => (
                  <button key={k} type="button" onClick={() => setFilter(k)} className={cx('inline-flex h-9 items-center gap-1.5 rounded-xl px-3.5 text-[13px] font-semibold transition', filter === k ? 'bg-slate-900 text-white' : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50')}>
                    {label}
                    <span className={cx('rounded px-1.5 text-[11px]', filter === k ? 'bg-white/20' : 'bg-slate-100')}>{n}</span>
                  </button>
                ))}
              </div>

              {rows.length === 0 ? (
                <Panel>
                  <EmptyState icon="inventory" title={t('Nothing waiting to ship', 'គ្មានអ្វីរង់ចាំដឹក')} description={t('Orders whose stock is already out are done.', 'ការបញ្ជាទិញដែលកាត់ស្តុករួចបានបញ្ចប់។')} />
                </Panel>
              ) : (
                rows.map((o) => {
                  const m = READY_META[o.readiness];
                  const expanded = open[o.id] ?? o.readiness !== 'READY';
                  return (
                    <div key={o.id} className={cx('overflow-hidden rounded-2xl border bg-white', o.readiness === 'READY' ? 'border-emerald-200' : 'border-slate-200')}>
                      <div className="flex flex-wrap items-center gap-3 px-4 py-3">
                        {o.readiness === 'READY' && (
                          <input
                            type="checkbox"
                            className="h-4 w-4 accent-blue-600"
                            checked={picked.has(o.id)}
                            onChange={(e) => setPicked((s) => { const n = new Set(s); if (e.target.checked) n.add(o.id); else n.delete(o.id); return n; })}
                            aria-label={t('Select', 'ជ្រើស')}
                          />
                        )}
                        <button type="button" onClick={() => setOpen((x) => ({ ...x, [o.id]: !expanded }))} className="flex min-w-0 flex-1 items-center gap-3 text-left">
                          <Icon name={expanded ? 'expand_less' : 'expand_more'} className="text-[20px] text-slate-400" />
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-code-mono text-[13px] font-bold text-slate-900">{o.orderNumber}</span>
                              <Chip tone={m.tone} icon={m.icon}>{km ? m.km : m.en}</Chip>
                              {o.status === 'PENDING' && <Chip tone="slate">{t('Not confirmed', 'មិនទាន់បញ្ជាក់')}</Chip>}
                              {o.missingCost && <Chip tone="red" icon="error">{t('Cost price missing', 'គ្មានថ្លៃដើម')}</Chip>}
                            </div>
                            <div className="truncate text-[12px] text-slate-500">
                              {o.customerName} · {shortDate(o.orderDate, km)} · {o.lines.length} {t('lines', 'មុខ')} · {money(o.total)} {o.paymentStatus === 'PAID' ? `· ${t('paid', 'បានបង់')}` : ''}
                            </div>
                          </div>
                        </button>
                        {o.readiness === 'READY' ? (
                          <button type="button" disabled={Boolean(busy)} onClick={() => ship([o])} className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 text-[13px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">
                            <Icon name={busy === o.id ? 'progress_activity' : 'local_shipping'} className={cx('text-[17px]', busy === o.id && 'animate-spin')} /> {o.status === 'PENDING' ? t('Confirm & ship', 'បញ្ជាក់ & ដឹក') : t('Ship now', 'ដឹកឥឡូវ')}
                          </button>
                        ) : (
                          <Link to="/app/stock?action=receive" className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-200 px-3 text-[12px] font-semibold text-slate-600 hover:bg-slate-50">
                            <Icon name="add_box" className="text-[16px]" /> {t('Receive stock', 'ទទួលស្តុក')}
                          </Link>
                        )}
                      </div>
                      {expanded && (
                        <table className="w-full border-t border-slate-100 text-[13px]">
                          <thead>
                            <tr className="bg-slate-50 text-left text-[11px] uppercase tracking-wide text-slate-500">
                              <th className="px-4 py-1.5">{t('Product', 'ផលិតផល')}</th>
                              <th className="px-3 py-1.5 text-right">{t('To ship', 'ត្រូវដឹក')}</th>
                              <th className="px-3 py-1.5 text-right">{t('On hand', 'មានក្នុងស្តុក')}</th>
                              <th className="px-4 py-1.5 text-right">{t('Can ship', 'អាចដឹក')}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {o.lines.map((l) => (
                              <tr key={l.id} className="border-t border-slate-100">
                                <td className="px-4 py-1.5">
                                  <span className="font-semibold text-slate-800">{l.productName}</span> <span className="text-[11px] text-slate-400">{l.sku}</span>
                                </td>
                                <td className="px-3 py-1.5 text-right tabular-nums">{l.need}</td>
                                <td className="px-3 py-1.5 text-right tabular-nums text-slate-500">{l.tracked ? l.onHand : t('not tracked', 'មិនតាមដាន')}</td>
                                <td className={cx('px-4 py-1.5 text-right font-semibold tabular-nums', l.canShip >= l.need ? 'text-emerald-700' : l.canShip > 0 ? 'text-amber-700' : 'text-rose-600')}>
                                  {l.canShip}/{l.need}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            <Panel title={t('Stock to buy', 'ស្តុកត្រូវទិញបន្ថែម')} icon="shopping_bag" className="self-start">
              {d.shortages.length === 0 ? (
                <div className="py-6 text-center text-[13px] text-slate-400">{t('Enough stock for every open order', 'ស្តុកគ្រប់សម្រាប់ការបញ្ជាទិញទាំងអស់')}</div>
              ) : (
                <div className="flex flex-col gap-2.5">
                  {d.shortages.map((s) => (
                    <div key={s.productId} className="flex items-center justify-between gap-2 text-[13px]">
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-slate-800">{s.name}</div>
                        <div className="text-[11px] text-slate-400">
                          {t('needed', 'ត្រូវការ')} {s.needed} · {t('on hand', 'មាន')} {s.onHand}
                        </div>
                      </div>
                      <Chip tone="red">+{s.toOrder}</Chip>
                    </div>
                  ))}
                  <Link to="/app/accounting/ap" className="mt-1 text-[12px] font-semibold text-blue-700 hover:underline">
                    {t('Make a purchase bill →', 'បង្កើតវិក្កយបត្រទិញ →')}
                  </Link>
                </div>
              )}
            </Panel>
          </div>
        )}
      </div>
    </UserShell>
  );
}
