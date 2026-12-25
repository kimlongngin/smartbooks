import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Area, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { UserShell } from '@/components/shells';
import { EmptyState, ErrorState, Icon, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { cx, fmtDateTime, fmtInt } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { useActiveCompany } from '@/stores';

/* ───────────────────────── Types (GET /commerce/reports/sales) ───────────────────────── */

interface Kpis {
  revenue: number;
  netSales: number;
  orders: number;
  avgOrder: number;
  itemsSold: number;
  customers: number;
  discounts: number;
  tax: number;
  collected: number;
  outstanding: number;
  grossProfit: number;
  marginPct: number;
  costCoveragePct: number;
}
interface SalesReport {
  period: { from: string; to: string; days: number; granularity: 'day' | 'month'; previous: { from: string; to: string } };
  exchangeRateKhr: number;
  kpis: Kpis & { newCustomers: number; returningCustomers: number; refunds: number; pending: { orders: number; value: number }; cancelled: { orders: number; value: number } };
  previous: Kpis;
  trend: { key: string; label: string; revenue: number; orders: number; profit: number; prevRevenue: number }[];
  heatmap: { revenue: number[][]; orders: number[][] };
  channels: { channel: string; revenue: number; orders: number; share: number }[];
  paymentMethods: { method: string; amount: number }[];
  paymentStatus: { status: string; revenue: number; orders: number; outstanding: number }[];
  products: { productId: string | null; sku: string | null; name: string; nameKm: string | null; imageUrl: string | null; category: string | null; qty: number; revenue: number; orders: number; cost: number | null; profit: number | null; marginPct: number | null; avgPrice: number; share: number }[];
  categories: { category: string; revenue: number; orders: number; qty: number; share: number }[];
  customers: { customerId: string | null; name: string; phone: string | null; revenue: number; orders: number; outstanding: number; avgOrder: number; lastOrder: string }[];
  sellers: { sellerId: string | null; name: string; revenue: number; orders: number; items: number; profit: number; avgOrder: number; share: number }[];
  orders: { id: string; orderNumber: string; orderDate: string; customerName: string; channel: string; sellerName: string | null; items: number; total: number; paid: number; status: string; paymentStatus: string; counted: boolean }[];
  ordersTruncated: boolean;
  filterOptions: { sellers: { id: string; name: string }[] };
}

/* ───────────────────────── Helpers ───────────────────────── */

const SERIES = '#257de0'; // categorical slot 1 (validated reference palette)
const PREV = '#a3a3a3'; // previous period: neutral, dashed
const money = (n: number | null | undefined, digits = 2) =>
  n === null || n === undefined ? '—' : `$${n.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
const moneyShort = (n: number) => (Math.abs(n) >= 10_000 ? `$${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k` : `$${Math.round(n).toLocaleString()}`);
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const change = (now: number, before: number) => (before ? ((now - before) / Math.abs(before)) * 100 : now ? null : 0);

type Preset = 'today' | 'yesterday' | '7d' | '30d' | 'month' | 'lastMonth' | 'quarter' | 'year' | 'custom';
function presetRange(p: Preset): { from: string; to: string } {
  const t = new Date();
  const today = new Date(t.getFullYear(), t.getMonth(), t.getDate());
  switch (p) {
    case 'today':
      return { from: ymd(today), to: ymd(today) };
    case 'yesterday':
      return { from: ymd(addDays(today, -1)), to: ymd(addDays(today, -1)) };
    case '7d':
      return { from: ymd(addDays(today, -6)), to: ymd(today) };
    case '30d':
      return { from: ymd(addDays(today, -29)), to: ymd(today) };
    case 'lastMonth':
      return { from: ymd(new Date(today.getFullYear(), today.getMonth() - 1, 1)), to: ymd(new Date(today.getFullYear(), today.getMonth(), 0)) };
    case 'quarter':
      return { from: ymd(new Date(today.getFullYear(), Math.floor(today.getMonth() / 3) * 3, 1)), to: ymd(today) };
    case 'year':
      return { from: ymd(new Date(today.getFullYear(), 0, 1)), to: ymd(today) };
    case 'month':
    default:
      return { from: ymd(new Date(today.getFullYear(), today.getMonth(), 1)), to: ymd(today) };
  }
}

const CHANNEL: Record<string, { en: string; km: string; icon: string }> = {
  POS: { en: 'Shop counter (POS)', km: 'បញ្ជរ (POS)', icon: 'point_of_sale' },
  MANUAL: { en: 'Manual / invoice', km: 'បញ្ចូលដោយដៃ / វិក្កយបត្រ', icon: 'edit_note' },
  FACEBOOK: { en: 'Facebook', km: 'Facebook', icon: 'thumb_up' },
  INSTAGRAM: { en: 'Instagram', km: 'Instagram', icon: 'photo_camera' },
  TELEGRAM: { en: 'Telegram', km: 'Telegram', icon: 'send' },
  TIKTOK: { en: 'TikTok', km: 'TikTok', icon: 'music_note' },
  PUBLIC_LINK: { en: 'Order link', km: 'តំណបញ្ជាទិញ', icon: 'link' },
  SMART_FORM: { en: 'Smart form', km: 'ទម្រង់ឆ្លាតវៃ', icon: 'dynamic_form' },
  WEB_CHAT: { en: 'Web chat (AI)', km: 'ជជែកលើវេប (AI)', icon: 'smart_toy' },
  QR_TABLE: { en: 'Table QR', km: 'QR តុ', icon: 'table_restaurant' },
  CRM: { en: 'CRM / quotation', km: 'CRM / សម្រង់តម្លៃ', icon: 'handshake' },
  FACEBOOK_MESSENGER: { en: 'Messenger', km: 'Messenger', icon: 'chat' },
};
const channelLabel = (c: string, km: boolean) => (CHANNEL[c] ? (km ? CHANNEL[c].km : CHANNEL[c].en) : c.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (x) => x.toUpperCase()));
const METHOD: Record<string, { en: string; km: string; icon: string }> = {
  CASH: { en: 'Cash', km: 'សាច់ប្រាក់', icon: 'payments' },
  BANK_TRANSFER: { en: 'Bank transfer', km: 'ផ្ទេរតាមធនាគារ', icon: 'account_balance' },
  KHQR: { en: 'KHQR', km: 'KHQR', icon: 'qr_code_2' },
  CARD: { en: 'Card', km: 'កាត', icon: 'credit_card' },
};
// Status colours carry an icon + label, never colour alone.
const PAY_STATUS: Record<string, { en: string; km: string; icon: string; bar: string; chip: string }> = {
  PAID: { en: 'Paid', km: 'បានបង់', icon: 'check_circle', bar: 'bg-emerald-500', chip: 'bg-emerald-50 text-emerald-700' },
  PARTIAL: { en: 'Part paid', km: 'បង់ខ្លះ', icon: 'timelapse', bar: 'bg-amber-400', chip: 'bg-amber-50 text-amber-800' },
  UNPAID: { en: 'Unpaid', km: 'មិនទាន់បង់', icon: 'error', bar: 'bg-rose-500', chip: 'bg-rose-50 text-rose-700' },
  REFUNDED: { en: 'Refunded', km: 'បានសងវិញ', icon: 'undo', bar: 'bg-slate-400', chip: 'bg-slate-100 text-slate-600' },
};
const ORDER_STATUS: Record<string, { en: string; km: string; chip: string }> = {
  PENDING: { en: 'Pending', km: 'រង់ចាំ', chip: 'bg-slate-100 text-slate-600' },
  CONFIRMED: { en: 'Confirmed', km: 'បានបញ្ជាក់', chip: 'bg-blue-50 text-blue-700' },
  SENT: { en: 'Sent', km: 'បានផ្ញើ', chip: 'bg-indigo-50 text-indigo-700' },
  RECEIVED: { en: 'Received', km: 'បានទទួល', chip: 'bg-teal-50 text-teal-700' },
  NOT_RECEIVED: { en: 'Not received', km: 'មិនបានទទួល', chip: 'bg-amber-50 text-amber-800' },
  COMPLETED: { en: 'Completed', km: 'បានបញ្ចប់', chip: 'bg-emerald-50 text-emerald-700' },
  CANCELLED: { en: 'Cancelled', km: 'បានបោះបង់', chip: 'bg-rose-50 text-rose-700' },
  REFUNDED: { en: 'Refunded', km: 'បានសងវិញ', chip: 'bg-slate-100 text-slate-600' },
};
const WEEKDAYS_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEKDAYS_KM = ['អាទិត្យ', 'ចន្ទ', 'អង្គារ', 'ពុធ', 'ព្រហ', 'សុក្រ', 'សៅរ៍'];

function downloadCsv(name: string, header: string[], rows: (string | number | null)[][]) {
  const esc = (v: string | number | null) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = '﻿' + [header, ...rows].map((r) => r.map(esc).join(',')).join('\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

/* ───────────────────────── Small building blocks ───────────────────────── */

function Delta({ now, before, invert = false, km }: { now: number; before: number; invert?: boolean; km: boolean }) {
  const c = change(now, before);
  if (c === null) return <span className="text-[11px] font-semibold text-slate-400">{km ? 'ថ្មី' : 'new'}</span>;
  const up = c > 0.05;
  const down = c < -0.05;
  const good = invert ? down : up;
  const bad = invert ? up : down;
  return (
    <span className={cx('inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] font-bold', good ? 'bg-emerald-50 text-emerald-700' : bad ? 'bg-rose-50 text-rose-700' : 'bg-slate-100 text-slate-500')}>
      <Icon name={up ? 'trending_up' : down ? 'trending_down' : 'trending_flat'} className="text-[14px]" />
      {c > 0 ? '+' : ''}
      {c.toFixed(Math.abs(c) < 10 ? 1 : 0)}%
    </span>
  );
}

function Kpi({ icon, tone, label, value, sub, delta }: { icon: string; tone: string; label: string; value: string; sub?: ReactNode; delta?: ReactNode }) {
  return (
    <div className="flex flex-col gap-2 rounded-2xl border border-slate-200 bg-white p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[12px] font-semibold text-slate-500">
          <span className={cx('flex h-7 w-7 items-center justify-center rounded-lg', tone)}>
            <Icon name={icon} className="text-[17px]" />
          </span>
          {label}
        </div>
        {delta}
      </div>
      <div className="font-metric-display text-[24px] font-bold leading-none tracking-tight text-slate-900">{value}</div>
      {sub && <div className="text-[12px] text-slate-500">{sub}</div>}
    </div>
  );
}

function Card({ title, icon, right, children, className }: { title: string; icon: string; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx('flex flex-col rounded-2xl border border-slate-200 bg-white', className)}>
      <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
        <h2 className="flex items-center gap-2 text-[15px] font-bold text-slate-900">
          <Icon name={icon} className="text-[19px] text-blue-600" /> {title}
        </h2>
        {right}
      </div>
      <div className="flex-1 p-4">{children}</div>
    </section>
  );
}

/** A labelled row with a thin bar showing its share. */
function ShareRow({ icon, label, value, share, sub }: { icon?: string; label: ReactNode; value: string; share: number; sub?: string }) {
  return (
    <div className="group" title={`${share.toFixed(1)}%`}>
      <div className="flex items-center justify-between gap-3 text-[13px]">
        <span className="flex min-w-0 items-center gap-2 font-semibold text-slate-800">
          {icon && <Icon name={icon} className="text-[17px] text-slate-400" />}
          <span className="truncate">{label}</span>
        </span>
        <span className="shrink-0 font-semibold tabular-nums text-slate-900">
          {value}
          <span className="ml-1.5 text-[11px] font-medium text-slate-400">{share.toFixed(0)}%</span>
        </span>
      </div>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-100">
        <div className="h-full rounded-full transition-all group-hover:brightness-110" style={{ width: `${Math.max(2, Math.min(100, share))}%`, background: SERIES }} />
      </div>
      {sub && <div className="mt-1 text-[11px] text-slate-400">{sub}</div>}
    </div>
  );
}

type Col<T> = { key: string; label: string; align?: 'right'; sort?: (r: T) => number | string; render: (r: T, i: number) => ReactNode; className?: string };
function DataTable<T>({ rows, cols, initialSort, empty }: { rows: T[]; cols: Col<T>[]; initialSort: string; empty: string }) {
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 }>({ key: initialSort, dir: -1 });
  const sorted = useMemo(() => {
    const col = cols.find((c) => c.key === sort.key);
    if (!col?.sort) return rows;
    const get = col.sort;
    return [...rows].sort((a, b) => {
      const x = get(a);
      const y = get(b);
      return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))) * sort.dir;
    });
  }, [rows, cols, sort]);
  if (!rows.length) return <div className="py-10 text-center text-[13px] text-slate-400">{empty}</div>;
  return (
    <div className="max-h-[560px] overflow-auto">
      <table className="w-full text-[13px]">
        <thead className="sticky top-0 z-[1] bg-white">
          <tr className="border-b border-slate-200 text-[11px] uppercase tracking-wide text-slate-500">
            {cols.map((c) => (
              <th key={c.key} className={cx('whitespace-nowrap px-3 py-2 font-semibold', c.align === 'right' ? 'text-right' : 'text-left')}>
                {c.sort ? (
                  <button
                    type="button"
                    onClick={() => setSort((s) => ({ key: c.key, dir: s.key === c.key ? (s.dir === 1 ? -1 : 1) : -1 }))}
                    className={cx('inline-flex items-center gap-0.5 uppercase hover:text-slate-900', sort.key === c.key && 'text-blue-700')}
                  >
                    {c.label}
                    <Icon name={sort.key === c.key ? (sort.dir === -1 ? 'arrow_downward' : 'arrow_upward') : 'unfold_more'} className="text-[14px]" />
                  </button>
                ) : (
                  c.label
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((r, i) => (
            <tr key={i} className="border-b border-slate-100 last:border-0 hover:bg-slate-50/70">
              {cols.map((c) => (
                <td key={c.key} className={cx('px-3 py-2', c.align === 'right' && 'text-right tabular-nums', c.className)}>
                  {c.render(r, i)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ───────────────────────── Page ───────────────────────── */

type Detail = 'products' | 'categories' | 'customers' | 'sellers' | 'orders';
type Metric = 'revenue' | 'orders' | 'profit';

export default function SalesReportPage() {
  const { km, t } = useI18n();
  const company = useActiveCompany();
  const [preset, setPreset] = useState<Preset>('month');
  const [range, setRange] = useState(() => presetRange('month'));
  const [channel, setChannel] = useState('');
  const [sellerId, setSellerId] = useState('');
  const [metric, setMetric] = useState<Metric>('revenue');
  const [detail, setDetail] = useState<Detail>('products');
  const [search, setSearch] = useState('');

  const pick = (p: Preset) => {
    setPreset(p);
    if (p !== 'custom') setRange(presetRange(p));
  };

  const q = useQuery({
    queryKey: ['reports', 'sales', company?.id, range.from, range.to, channel, sellerId],
    queryFn: () => api<SalesReport>('/commerce/reports/sales', { query: { from: range.from, to: range.to, channel: channel || undefined, sellerId: sellerId || undefined } }),
    enabled: Boolean(company?.id) && range.from <= range.to,
    placeholderData: (prev) => prev,
  });
  const r = q.data;

  // Print: hide the app chrome while the browser's print dialog is open.
  useEffect(() => {
    const after = () => document.documentElement.classList.remove('report-printing');
    window.addEventListener('afterprint', after);
    return () => window.removeEventListener('afterprint', after);
  }, []);
  const print = () => {
    document.documentElement.classList.add('report-printing');
    window.setTimeout(() => window.print(), 50);
  };

  const presets: [Preset, string][] = [
    ['today', t('Today', 'ថ្ងៃនេះ')],
    ['yesterday', t('Yesterday', 'ម្សិលមិញ')],
    ['7d', t('Last 7 days', '៧ ថ្ងៃចុងក្រោយ')],
    ['30d', t('Last 30 days', '៣០ ថ្ងៃចុងក្រោយ')],
    ['month', t('This month', 'ខែនេះ')],
    ['lastMonth', t('Last month', 'ខែមុន')],
    ['quarter', t('This quarter', 'ត្រីមាសនេះ')],
    ['year', t('This year', 'ឆ្នាំនេះ')],
    ['custom', t('Custom', 'កំណត់ខ្លួនឯង')],
  ];

  const k = r?.kpis;
  const p = r?.previous;
  const fmtLabel = (key: string) => {
    if (!r) return key;
    if (r.period.granularity === 'month') {
      const [y, m] = key.split('-').map(Number);
      return new Date(y, m - 1, 1).toLocaleDateString(km ? 'km-KH' : 'en-US', { month: 'short', year: '2-digit' });
    }
    const [y, m, d] = key.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString(km ? 'km-KH' : 'en-US', { day: 'numeric', month: 'short' });
  };

  // Insights in plain words
  const insights = useMemo(() => {
    if (!r || !r.kpis.orders) return [];
    const out: { icon: string; tone: string; text: string }[] = [];
    const best = [...r.trend].sort((a, b) => b.revenue - a.revenue)[0];
    if (best && best.revenue > 0) out.push({ icon: 'emoji_events', tone: 'text-amber-600 bg-amber-50', text: t(`Best ${r.period.granularity === 'month' ? 'month' : 'day'}: ${fmtLabel(best.key)} with ${money(best.revenue)} from ${best.orders} orders`, `${r.period.granularity === 'month' ? 'ខែ' : 'ថ្ងៃ'}ល្អបំផុត៖ ${fmtLabel(best.key)} ${money(best.revenue)} ពី ${best.orders} ការបញ្ជាទិញ`) });
    const top = r.products[0];
    if (top) out.push({ icon: 'star', tone: 'text-blue-600 bg-blue-50', text: t(`Top product: ${top.name} — ${fmtInt(top.qty)} sold, ${money(top.revenue)} (${top.share.toFixed(0)}% of sales)`, `ផលិតផលលក់ដាច់ជាងគេ៖ ${km && top.nameKm ? top.nameKm : top.name} — ${fmtInt(top.qty)} លក់បាន ${money(top.revenue)} (${top.share.toFixed(0)}%)`) });
    let bd = 0, bh = 0, bv = -1;
    r.heatmap.revenue.forEach((row, d) => row.forEach((v, h) => v > bv && ((bv = v), (bd = d), (bh = h))));
    if (bv > 0) out.push({ icon: 'schedule', tone: 'text-violet-600 bg-violet-50', text: t(`Busiest time: ${WEEKDAYS_EN[bd]} around ${bh}:00–${bh + 1}:00`, `ពេលរវល់បំផុត៖ ថ្ងៃ${WEEKDAYS_KM[bd]} ម៉ោង ${bh}:00–${bh + 1}:00`) });
    if (r.kpis.costCoveragePct < 99.5) out.push({ icon: 'warning', tone: 'text-rose-600 bg-rose-50', text: t(`Profit covers only ${r.kpis.costCoveragePct.toFixed(0)}% of sales — some products have no cost price.`, `ប្រាក់ចំណេញគណនាបានតែ ${r.kpis.costCoveragePct.toFixed(0)}% នៃការលក់ — ផលិតផលខ្លះគ្មានថ្លៃដើម។`) });
    if (r.kpis.outstanding > 0) out.push({ icon: 'account_balance_wallet', tone: 'text-amber-700 bg-amber-50', text: t(`${money(r.kpis.outstanding)} still to collect from customers for this period.`, `នៅសល់ ${money(r.kpis.outstanding)} ត្រូវប្រមូលពីអតិថិជនសម្រាប់រយៈពេលនេះ។`) });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [r, km]);

  const heatMax = r ? Math.max(1, ...r.heatmap.revenue.flat()) : 1;
  const firstHour = r ? Math.min(8, ...r.heatmap.orders.flatMap((row) => row.map((v, h) => (v ? h : 24)))) : 6;
  const lastHour = r ? Math.max(20, ...r.heatmap.orders.flatMap((row) => row.map((v, h) => (v ? h : 0)))) : 22;
  const hours = Array.from({ length: lastHour - firstHour + 1 }, (_, i) => firstHour + i);

  const s = search.trim().toLowerCase();
  const match = (...xs: (string | null | undefined)[]) => !s || xs.some((x) => x?.toLowerCase().includes(s));

  const exportDetail = () => {
    if (!r) return;
    const tag = `${r.period.from}_${r.period.to}`;
    if (detail === 'products')
      downloadCsv(`sales-by-product_${tag}.csv`, ['SKU', 'Product', 'Category', 'Qty', 'Orders', 'Avg price', 'Revenue', 'Cost', 'Profit', 'Margin %', 'Share %'], r.products.map((x) => [x.sku, x.name, x.category, x.qty, x.orders, x.avgPrice, x.revenue, x.cost, x.profit, x.marginPct, x.share]));
    else if (detail === 'categories') downloadCsv(`sales-by-category_${tag}.csv`, ['Category', 'Qty', 'Orders', 'Revenue', 'Share %'], r.categories.map((x) => [x.category || 'No category', x.qty, x.orders, x.revenue, x.share]));
    else if (detail === 'customers') downloadCsv(`sales-by-customer_${tag}.csv`, ['Customer', 'Phone', 'Orders', 'Avg order', 'Revenue', 'Still owes', 'Last order'], r.customers.map((x) => [x.name, x.phone, x.orders, x.avgOrder, x.revenue, x.outstanding, x.lastOrder.slice(0, 10)]));
    else if (detail === 'sellers') downloadCsv(`sales-by-seller_${tag}.csv`, ['Seller', 'Orders', 'Items', 'Avg order', 'Revenue', 'Profit', 'Share %'], r.sellers.map((x) => [x.name, x.orders, x.items, x.avgOrder, x.revenue, x.profit, x.share]));
    else downloadCsv(`sales-orders_${tag}.csv`, ['Order', 'Date', 'Customer', 'Channel', 'Seller', 'Items', 'Total', 'Paid', 'Status', 'Payment', 'Counted in sales'], r.orders.map((x) => [x.orderNumber, x.orderDate, x.customerName, x.channel, x.sellerName, x.items, x.total, x.paid, x.status, x.paymentStatus, x.counted ? 'yes' : 'no']));
  };

  const payTotal = r ? r.paymentStatus.reduce((a, b) => a + b.revenue, 0) || 1 : 1;
  const methodTotal = r ? r.paymentMethods.reduce((a, b) => a + b.amount, 0) || 1 : 1;
  const metricLabel: Record<Metric, string> = { revenue: t('Sales', 'ការលក់'), orders: t('Orders', 'ការបញ្ជាទិញ'), profit: t('Profit', 'ប្រាក់ចំណេញ') };

  return (
    <UserShell breadcrumb={t('Sales report', 'របាយការណ៍លក់')}>
      <div className="flex flex-col gap-4 py-5" style={km ? { fontFamily: "'Kantumruy Pro', Inter, sans-serif" } : undefined}>
        {/* ── Title ── */}
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-[12px] font-semibold text-slate-500">
              <Link to="/app/commerce" className="hover:text-blue-700">
                {t('Sales', 'ការលក់')}
              </Link>
              <Icon name="chevron_right" className="text-[16px]" />
              {t('Reports', 'របាយការណ៍')}
            </div>
            <h1 className="mt-0.5 flex items-center gap-2 text-[26px] font-bold tracking-tight text-slate-900">
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-blue-600 to-indigo-600 text-white shadow-sm">
                <Icon name="monitoring" className="text-[22px]" />
              </span>
              {t('Sales report', 'របាយការណ៍លក់')}
            </h1>
            {r && (
              <p className="mt-1 text-[13px] text-slate-500">
                {fmtLabel(r.period.from)} – {fmtLabel(r.period.to)} {r.period.from.slice(0, 4)} · {t(`${r.period.days} days`, `${r.period.days} ថ្ងៃ`)} · {t('compared with', 'ប្រៀបធៀបនឹង')} {r.period.previous.from} – {r.period.previous.to}
                {q.isFetching && <span className="ml-2 text-blue-600">{t('updating…', 'កំពុងធ្វើបច្ចុប្បន្នភាព…')}</span>}
              </p>
            )}
          </div>
          <div className="flex gap-2 print:hidden">
            <button type="button" onClick={print} disabled={!r} className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 text-[13px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
              <Icon name="print" className="text-[18px]" /> {t('Print / PDF', 'បោះពុម្ព / PDF')}
            </button>
            <button type="button" onClick={exportDetail} disabled={!r} className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-blue-600 px-4 text-[13px] font-semibold text-white hover:bg-blue-700 disabled:opacity-50">
              <Icon name="download" className="text-[18px]" /> {t('Export CSV', 'នាំចេញ CSV')}
            </button>
          </div>
        </div>

        {/* ── Filters: one row ── */}
        <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-slate-200 bg-white p-2 print:hidden">
          <div className="flex flex-wrap gap-1">
            {presets.map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => pick(key)}
                className={cx('h-9 rounded-lg px-3 text-[13px] font-semibold transition', preset === key ? 'bg-blue-600 text-white shadow-sm' : 'text-slate-600 hover:bg-slate-100')}
              >
                {label}
              </button>
            ))}
          </div>
          {preset === 'custom' && (
            <div className="flex items-center gap-1.5">
              <input type="date" value={range.from} max={range.to} onChange={(e) => setRange((x) => ({ ...x, from: e.target.value }))} className="h-9 rounded-lg border border-slate-200 px-2 text-[13px]" />
              <span className="text-slate-400">→</span>
              <input type="date" value={range.to} min={range.from} onChange={(e) => setRange((x) => ({ ...x, to: e.target.value }))} className="h-9 rounded-lg border border-slate-200 px-2 text-[13px]" />
            </div>
          )}
          <div className="ml-auto flex flex-wrap gap-2">
            <select value={channel} onChange={(e) => setChannel(e.target.value)} className="h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-[13px] font-semibold text-slate-700" aria-label={t('Channel', 'បណ្តាញ')}>
              <option value="">{t('All channels', 'គ្រប់បណ្តាញ')}</option>
              {Object.keys(CHANNEL).map((c) => (
                <option key={c} value={c}>
                  {channelLabel(c, km)}
                </option>
              ))}
            </select>
            <select value={sellerId} onChange={(e) => setSellerId(e.target.value)} className="h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-[13px] font-semibold text-slate-700" aria-label={t('Seller', 'អ្នកលក់')}>
              <option value="">{t('All sellers', 'អ្នកលក់ទាំងអស់')}</option>
              {(r?.filterOptions.sellers ?? []).map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
            {(channel || sellerId) && (
              <button type="button" onClick={() => (setChannel(''), setSellerId(''))} className="h-9 rounded-lg px-2.5 text-[12px] font-semibold text-slate-500 hover:bg-slate-100">
                {t('Clear', 'សម្អាត')}
              </button>
            )}
          </div>
        </div>

        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : !r || !k || !p ? (
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {Array.from({ length: 8 }, (_, i) => (
              <Skeleton key={i} className="h-[112px] rounded-2xl" />
            ))}
            <Skeleton className="col-span-full h-80 rounded-2xl" />
          </div>
        ) : (
          <>
            {/* ── KPIs ── */}
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Kpi icon="payments" tone="bg-blue-50 text-blue-600" label={t('Total sales', 'ការលក់សរុប')} value={money(k.revenue)} delta={<Delta now={k.revenue} before={p.revenue} km={km} />} sub={<>{t('Before tax', 'មុនពន្ធ')} {money(k.netSales)} · {t('prev.', 'មុន')} {money(p.revenue, 0)}</>} />
              <Kpi icon="receipt_long" tone="bg-indigo-50 text-indigo-600" label={t('Orders', 'ការបញ្ជាទិញ')} value={fmtInt(k.orders)} delta={<Delta now={k.orders} before={p.orders} km={km} />} sub={<>{fmtInt(k.itemsSold)} {t('items sold', 'មុខទំនិញលក់បាន')}</>} />
              <Kpi icon="shopping_basket" tone="bg-violet-50 text-violet-600" label={t('Average order', 'មធ្យមក្នុងមួយការបញ្ជាទិញ')} value={money(k.avgOrder)} delta={<Delta now={k.avgOrder} before={p.avgOrder} km={km} />} sub={<>{k.orders ? (k.itemsSold / k.orders).toFixed(1) : '0'} {t('items per order', 'មុខក្នុងមួយការបញ្ជាទិញ')}</>} />
              <Kpi
                icon="savings"
                tone="bg-emerald-50 text-emerald-600"
                label={t('Gross profit', 'ប្រាក់ចំណេញដុល')}
                value={money(k.grossProfit)}
                delta={<Delta now={k.grossProfit} before={p.grossProfit} km={km} />}
                sub={
                  <>
                    {t('Margin', 'អត្រា')} {k.marginPct.toFixed(1)}%{' '}
                    {k.costCoveragePct < 99.5 && <span className="font-semibold text-rose-600">· {t(`cost known for ${k.costCoveragePct.toFixed(0)}%`, `មានថ្លៃដើម ${k.costCoveragePct.toFixed(0)}%`)}</span>}
                  </>
                }
              />
              <Kpi icon="groups" tone="bg-sky-50 text-sky-600" label={t('Customers', 'អតិថិជន')} value={fmtInt(k.customers)} delta={<Delta now={k.customers} before={p.customers} km={km} />} sub={<>{fmtInt(k.newCustomers)} {t('new', 'ថ្មី')} · {fmtInt(k.returningCustomers)} {t('returning', 'ត្រឡប់មកវិញ')}</>} />
              <Kpi icon="account_balance" tone="bg-teal-50 text-teal-600" label={t('Collected', 'បានប្រមូល')} value={money(k.collected)} sub={<>{k.revenue ? ((k.collected / k.revenue) * 100).toFixed(0) : 0}% {t('of sales paid', 'នៃការលក់បានបង់')}</>} />
              <Kpi icon="pending_actions" tone="bg-amber-50 text-amber-600" label={t('Still to collect', 'នៅជំពាក់')} value={money(k.outstanding)} delta={<Delta now={k.outstanding} before={p.outstanding} invert km={km} />} sub={<Link to="/app/accounting/ar" className="font-semibold text-blue-600 hover:underline print:hidden">{t('Collect payments →', 'ប្រមូលប្រាក់ →')}</Link>} />
              <Kpi icon="sell" tone="bg-rose-50 text-rose-600" label={t('Discounts given', 'បញ្ចុះតម្លៃ')} value={money(k.discounts)} delta={<Delta now={k.discounts} before={p.discounts} invert km={km} />} sub={<>{k.revenue + k.discounts ? ((k.discounts / (k.revenue + k.discounts)) * 100).toFixed(1) : 0}% {t('of list price', 'នៃតម្លៃដើម')}</>} />
            </div>

            {/* ── Small strip ── */}
            <div className="flex flex-wrap gap-x-6 gap-y-2 rounded-2xl border border-slate-200 bg-slate-50/70 px-4 py-2.5 text-[12px] text-slate-600">
              <span className="inline-flex items-center gap-1.5"><Icon name="account_balance_wallet" className="text-[16px] text-slate-400" />{t('VAT collected', 'អាករដែលបានប្រមូល')} <b className="text-slate-900">{money(k.tax)}</b></span>
              <span className="inline-flex items-center gap-1.5"><Icon name="undo" className="text-[16px] text-slate-400" />{t('Refunds & credit notes', 'សងប្រាក់វិញ & កំណត់ត្រាឥណទាន')} <b className="text-slate-900">{money(k.refunds)}</b></span>
              <span className="inline-flex items-center gap-1.5"><Icon name="hourglass_top" className="text-[16px] text-slate-400" />{t('Waiting to confirm', 'រង់ចាំបញ្ជាក់')} <b className="text-slate-900">{fmtInt(k.pending.orders)}</b> ({money(k.pending.value)})</span>
              <span className="inline-flex items-center gap-1.5"><Icon name="cancel" className="text-[16px] text-slate-400" />{t('Cancelled', 'បានបោះបង់')} <b className="text-slate-900">{fmtInt(k.cancelled.orders)}</b> ({money(k.cancelled.value)})</span>
              <span className="ml-auto text-slate-400">{t('KHR sales at', 'លក់ជារៀលគិតអត្រា')} {r.exchangeRateKhr.toLocaleString()}៛ = $1</span>
            </div>

            {k.orders === 0 ? (
              <EmptyState icon="monitoring" title={t('No sales in this period', 'គ្មានការលក់ក្នុងរយៈពេលនេះ')} description={t('Pick another period, or clear the channel and seller filters.', 'សូមជ្រើសរយៈពេលផ្សេង ឬសម្អាតតម្រងបណ្តាញ និងអ្នកលក់។')} />
            ) : (
              <>
                {/* ── Insights ── */}
                {insights.length > 0 && (
                  <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
                    {insights.map((x, i) => (
                      <div key={i} className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-[13px] text-slate-700">
                        <span className={cx('flex h-7 w-7 shrink-0 items-center justify-center rounded-lg', x.tone)}>
                          <Icon name={x.icon} className="text-[17px]" />
                        </span>
                        <span className="pt-0.5">{x.text}</span>
                      </div>
                    ))}
                  </div>
                )}

                {/* ── Trend ── */}
                <Card
                  title={t('Sales over time', 'ការលក់តាមពេលវេលា')}
                  icon="show_chart"
                  right={
                    <div className="flex rounded-lg bg-slate-100 p-0.5 print:hidden">
                      {(['revenue', 'orders', 'profit'] as Metric[]).map((m) => (
                        <button key={m} type="button" onClick={() => setMetric(m)} className={cx('h-7 rounded-md px-2.5 text-[12px] font-semibold', metric === m ? 'bg-white text-blue-700 shadow-sm' : 'text-slate-500 hover:text-slate-800')}>
                          {metricLabel[m]}
                        </button>
                      ))}
                    </div>
                  }
                >
                  <div className="mb-2 flex items-center gap-4 text-[12px] text-slate-500">
                    <span className="inline-flex items-center gap-1.5"><span className="h-0.5 w-4 rounded" style={{ background: SERIES }} /> {metricLabel[metric]} · {t('this period', 'រយៈពេលនេះ')}</span>
                    {metric === 'revenue' && <span className="inline-flex items-center gap-1.5"><span className="h-0 w-4 border-t-2 border-dashed" style={{ borderColor: PREV }} /> {t('previous period', 'រយៈពេលមុន')}</span>}
                  </div>
                  <div className="h-72">
                    <ResponsiveContainer width="100%" height="100%">
                      <ComposedChart data={r.trend} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                        <defs>
                          <linearGradient id="salesFill" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0%" stopColor={SERIES} stopOpacity={0.18} />
                            <stop offset="100%" stopColor={SERIES} stopOpacity={0} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid vertical={false} stroke="#eef0f3" />
                        <XAxis dataKey="key" tickFormatter={fmtLabel} tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} minTickGap={24} />
                        <YAxis tickFormatter={(v: number) => (metric === 'orders' ? String(v) : moneyShort(v))} tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} width={56} allowDecimals={metric !== 'orders'} />
                        <Tooltip
                          cursor={{ stroke: '#94a3b8', strokeDasharray: '3 3' }}
                          content={({ active, payload }) => {
                            if (!active || !payload?.length) return null;
                            const d = payload[0].payload as SalesReport['trend'][number];
                            return (
                              <div className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-[12px] shadow-lg">
                                <div className="mb-1 font-bold text-slate-900">{fmtLabel(d.key)}</div>
                                <div className="flex justify-between gap-6"><span className="text-slate-500">{t('Sales', 'ការលក់')}</span><b className="tabular-nums">{money(d.revenue)}</b></div>
                                <div className="flex justify-between gap-6"><span className="text-slate-500">{t('Orders', 'ការបញ្ជាទិញ')}</span><b className="tabular-nums">{d.orders}</b></div>
                                <div className="flex justify-between gap-6"><span className="text-slate-500">{t('Profit', 'ប្រាក់ចំណេញ')}</span><b className="tabular-nums">{money(d.profit)}</b></div>
                                <div className="mt-1 flex justify-between gap-6 border-t border-slate-100 pt-1"><span className="text-slate-400">{t('Previous period', 'រយៈពេលមុន')}</span><span className="tabular-nums text-slate-600">{money(d.prevRevenue)}</span></div>
                              </div>
                            );
                          }}
                        />
                        {metric === 'revenue' && <Line type="monotone" dataKey="prevRevenue" stroke={PREV} strokeWidth={2} strokeDasharray="5 4" dot={false} activeDot={false} isAnimationActive={false} />}
                        <Area type="monotone" dataKey={metric} stroke={SERIES} strokeWidth={2} fill="url(#salesFill)" dot={r.trend.length <= 31 ? { r: 3, strokeWidth: 2, fill: '#fff' } : false} activeDot={{ r: 5, strokeWidth: 2, stroke: '#fff', fill: SERIES }} />
                      </ComposedChart>
                    </ResponsiveContainer>
                  </div>
                </Card>

                {/* ── Where and how ── */}
                <div className="grid gap-4 lg:grid-cols-3">
                  <Card title={t('Sales by channel', 'ការលក់តាមបណ្តាញ')} icon="hub">
                    <div className="flex flex-col gap-3.5">
                      {r.channels.map((c) => (
                        <ShareRow key={c.channel} icon={CHANNEL[c.channel]?.icon ?? 'storefront'} label={channelLabel(c.channel, km)} value={money(c.revenue, 0)} share={c.share} sub={`${fmtInt(c.orders)} ${t('orders', 'ការបញ្ជាទិញ')} · ${t('avg', 'មធ្យម')} ${money(c.revenue / c.orders)}`} />
                      ))}
                    </div>
                  </Card>
                  <Card title={t('How customers paid', 'របៀបអតិថិជនបង់ប្រាក់')} icon="credit_card">
                    {r.paymentMethods.length === 0 ? (
                      <div className="py-6 text-center text-[13px] text-slate-400">{t('No payments recorded in this period', 'គ្មានការបង់ប្រាក់ក្នុងរយៈពេលនេះ')}</div>
                    ) : (
                      <div className="flex flex-col gap-3.5">
                        {r.paymentMethods.map((m) => (
                          <ShareRow key={m.method} icon={METHOD[m.method]?.icon ?? 'payments'} label={METHOD[m.method] ? (km ? METHOD[m.method].km : METHOD[m.method].en) : m.method} value={money(m.amount, 0)} share={(m.amount / methodTotal) * 100} />
                        ))}
                      </div>
                    )}
                  </Card>
                  <Card title={t('Payment status', 'ស្ថានភាពបង់ប្រាក់')} icon="fact_check">
                    <div className="flex h-3 overflow-hidden rounded-full bg-slate-100" role="img" aria-label={t('Paid, part paid and unpaid share', 'ចំណែកបានបង់ បង់ខ្លះ និងមិនទាន់បង់')}>
                      {['PAID', 'PARTIAL', 'UNPAID', 'REFUNDED'].map((st) => {
                        const row = r.paymentStatus.find((x) => x.status === st);
                        if (!row) return null;
                        return <div key={st} className={cx('h-full border-r-2 border-white last:border-0', PAY_STATUS[st].bar)} style={{ width: `${(row.revenue / payTotal) * 100}%` }} title={`${km ? PAY_STATUS[st].km : PAY_STATUS[st].en}: ${money(row.revenue)}`} />;
                      })}
                    </div>
                    <div className="mt-4 flex flex-col gap-2.5">
                      {['PAID', 'PARTIAL', 'UNPAID', 'REFUNDED'].map((st) => {
                        const row = r.paymentStatus.find((x) => x.status === st);
                        if (!row) return null;
                        const m = PAY_STATUS[st];
                        return (
                          <div key={st} className="flex items-center justify-between gap-2 text-[13px]">
                            <span className={cx('inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[12px] font-bold', m.chip)}>
                              <Icon name={m.icon} className="text-[15px]" /> {km ? m.km : m.en}
                            </span>
                            <span className="text-right tabular-nums">
                              <b className="text-slate-900">{money(row.revenue, 0)}</b>
                              <span className="ml-1.5 text-[11px] text-slate-400">{fmtInt(row.orders)} {t('orders', 'ការបញ្ជាទិញ')}</span>
                              {row.outstanding > 0 && <div className="text-[11px] font-semibold text-rose-600">{t('owes', 'ជំពាក់')} {money(row.outstanding)}</div>}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </Card>
                </div>

                {/* ── When people buy ── */}
                <Card title={t('Busiest days & hours', 'ថ្ងៃ និងម៉ោងរវល់បំផុត')} icon="calendar_view_week" right={<span className="text-[11px] text-slate-400">{t('Darker = more sales', 'ពណ៌ចាស់ = លក់ច្រើន')}</span>}>
                  <div className="overflow-x-auto">
                    <div className="inline-grid min-w-full gap-[2px]" style={{ gridTemplateColumns: `56px repeat(${hours.length}, minmax(22px, 1fr))` }}>
                      <div />
                      {hours.map((h) => (
                        <div key={h} className="pb-1 text-center text-[10px] text-slate-400">{h}</div>
                      ))}
                      {[1, 2, 3, 4, 5, 6, 0].map((d) => (
                        <Fragment key={d}>
                          <div className="flex items-center pr-2 text-[11px] font-semibold text-slate-500">{km ? WEEKDAYS_KM[d] : WEEKDAYS_EN[d]}</div>
                          {hours.map((h) => {
                            const v = r.heatmap.revenue[d][h];
                            const n = r.heatmap.orders[d][h];
                            const a = v ? 0.12 + 0.88 * (v / heatMax) : 0;
                            return (
                              <div
                                key={h}
                                className="h-7 rounded-[4px] ring-blue-700 transition hover:ring-2"
                                style={{ background: v ? `rgba(37,125,224,${a.toFixed(3)})` : '#f1f5f9' }}
                                title={`${km ? WEEKDAYS_KM[d] : WEEKDAYS_EN[d]} ${h}:00–${h + 1}:00 · ${money(v)} · ${n} ${t('orders', 'ការបញ្ជាទិញ')}`}
                              />
                            );
                          })}
                        </Fragment>
                      ))}
                    </div>
                  </div>
                </Card>

                {/* ── Details ── */}
                <section className="rounded-2xl border border-slate-200 bg-white">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-3 py-2">
                    <div className="flex flex-wrap gap-1" role="tablist">
                      {(
                        [
                          ['products', 'inventory_2', t('Products', 'ផលិតផល'), r.products.length],
                          ['categories', 'category', t('Categories', 'ប្រភេទ'), r.categories.length],
                          ['customers', 'groups', t('Customers', 'អតិថិជន'), r.customers.length],
                          ['sellers', 'badge', t('Sellers', 'អ្នកលក់'), r.sellers.length],
                          ['orders', 'receipt_long', t('Orders', 'ការបញ្ជាទិញ'), r.orders.length],
                        ] as [Detail, string, string, number][]
                      ).map(([key, icon, label, n]) => (
                        <button
                          key={key}
                          type="button"
                          role="tab"
                          aria-selected={detail === key}
                          onClick={() => (setDetail(key), setSearch(''))}
                          className={cx('inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-[13px] font-semibold transition', detail === key ? 'bg-blue-50 text-blue-700' : 'text-slate-600 hover:bg-slate-100')}
                        >
                          <Icon name={icon} className="text-[17px]" /> {label}
                          <span className={cx('rounded px-1.5 text-[11px]', detail === key ? 'bg-blue-100' : 'bg-slate-100 text-slate-500')}>{n}</span>
                        </button>
                      ))}
                    </div>
                    <div className="relative print:hidden">
                      <Icon name="search" className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[17px] text-slate-400" />
                      <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('Search…', 'ស្វែងរក…')} className="h-9 w-56 rounded-lg border border-slate-200 bg-slate-50 pl-8 pr-3 text-[13px] focus:border-blue-400 focus:bg-white focus:outline-none" />
                    </div>
                  </div>
                  <div className="px-1 pb-1">
                    {detail === 'products' && (
                      <DataTable
                        rows={r.products.filter((x) => match(x.name, x.nameKm, x.sku, x.category))}
                        initialSort="revenue"
                        empty={t('No products', 'គ្មានផលិតផល')}
                        cols={[
                          { key: 'rank', label: '#', render: (_x, i) => <span className="text-slate-400">{i + 1}</span> },
                          {
                            key: 'name',
                            label: t('Product', 'ផលិតផល'),
                            sort: (x) => x.name,
                            render: (x) => (
                              <div className="flex min-w-[180px] items-center gap-2.5">
                                {x.imageUrl ? <img src={x.imageUrl} alt="" className="h-9 w-9 rounded-lg object-cover ring-1 ring-slate-200" loading="lazy" /> : <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-slate-100 text-slate-300"><Icon name="inventory_2" className="text-[18px]" /></span>}
                                <div className="min-w-0">
                                  <div className="truncate font-semibold text-slate-900">{km && x.nameKm ? x.nameKm : x.name}</div>
                                  <div className="text-[11px] text-slate-400">{x.sku ?? '—'}{x.category ? ` · ${x.category}` : ''}</div>
                                </div>
                              </div>
                            ),
                          },
                          { key: 'qty', label: t('Qty sold', 'ចំនួនលក់'), align: 'right', sort: (x) => x.qty, render: (x) => fmtInt(x.qty) },
                          { key: 'orders', label: t('Orders', 'ការបញ្ជាទិញ'), align: 'right', sort: (x) => x.orders, render: (x) => fmtInt(x.orders) },
                          { key: 'avg', label: t('Avg price', 'តម្លៃមធ្យម'), align: 'right', sort: (x) => x.avgPrice, render: (x) => money(x.avgPrice) },
                          { key: 'revenue', label: t('Sales', 'ការលក់'), align: 'right', sort: (x) => x.revenue, render: (x) => <b className="text-slate-900">{money(x.revenue)}</b> },
                          { key: 'profit', label: t('Profit', 'ចំណេញ'), align: 'right', sort: (x) => x.profit ?? -Infinity, render: (x) => (x.profit === null ? <span className="rounded bg-rose-50 px-1.5 py-0.5 text-[11px] font-semibold text-rose-600">{t('No cost', 'គ្មានថ្លៃដើម')}</span> : <span className={x.profit < 0 ? 'text-rose-600' : 'text-emerald-700'}>{money(x.profit)}</span>) },
                          { key: 'margin', label: t('Margin', 'អត្រា'), align: 'right', sort: (x) => x.marginPct ?? -Infinity, render: (x) => (x.marginPct === null ? '—' : `${x.marginPct.toFixed(1)}%`) },
                          {
                            key: 'share',
                            label: t('Share', 'ចំណែក'),
                            sort: (x) => x.share,
                            render: (x) => (
                              <div className="flex min-w-[110px] items-center gap-2">
                                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full" style={{ width: `${Math.max(2, x.share)}%`, background: SERIES }} /></div>
                                <span className="w-10 text-right text-[11px] tabular-nums text-slate-500">{x.share.toFixed(1)}%</span>
                              </div>
                            ),
                          },
                        ]}
                      />
                    )}
                    {detail === 'categories' && (
                      <DataTable
                        rows={r.categories.filter((x) => match(x.category))}
                        initialSort="revenue"
                        empty={t('No categories', 'គ្មានប្រភេទ')}
                        cols={[
                          { key: 'category', label: t('Category', 'ប្រភេទ'), sort: (x) => x.category, render: (x) => <span className="font-semibold text-slate-900">{x.category || <span className="text-slate-400">{t('No category', 'គ្មានប្រភេទ')}</span>}</span> },
                          { key: 'qty', label: t('Qty sold', 'ចំនួនលក់'), align: 'right', sort: (x) => x.qty, render: (x) => fmtInt(x.qty) },
                          { key: 'orders', label: t('Orders', 'ការបញ្ជាទិញ'), align: 'right', sort: (x) => x.orders, render: (x) => fmtInt(x.orders) },
                          { key: 'revenue', label: t('Sales', 'ការលក់'), align: 'right', sort: (x) => x.revenue, render: (x) => <b className="text-slate-900">{money(x.revenue)}</b> },
                          { key: 'share', label: t('Share', 'ចំណែក'), sort: (x) => x.share, render: (x) => <div className="flex min-w-[140px] items-center gap-2"><div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full" style={{ width: `${Math.max(2, x.share)}%`, background: SERIES }} /></div><span className="w-10 text-right text-[11px] tabular-nums text-slate-500">{x.share.toFixed(1)}%</span></div> },
                        ]}
                      />
                    )}
                    {detail === 'customers' && (
                      <DataTable
                        rows={r.customers.filter((x) => match(x.name, x.phone))}
                        initialSort="revenue"
                        empty={t('No customers', 'គ្មានអតិថិជន')}
                        cols={[
                          { key: 'rank', label: '#', render: (_x, i) => <span className="text-slate-400">{i + 1}</span> },
                          { key: 'name', label: t('Customer', 'អតិថិជន'), sort: (x) => x.name, render: (x) => <div><div className="font-semibold text-slate-900">{x.name}</div>{x.phone && <div className="text-[11px] text-slate-400">{x.phone}</div>}</div> },
                          { key: 'orders', label: t('Orders', 'ការបញ្ជាទិញ'), align: 'right', sort: (x) => x.orders, render: (x) => fmtInt(x.orders) },
                          { key: 'avg', label: t('Avg order', 'មធ្យម'), align: 'right', sort: (x) => x.avgOrder, render: (x) => money(x.avgOrder) },
                          { key: 'revenue', label: t('Bought', 'បានទិញ'), align: 'right', sort: (x) => x.revenue, render: (x) => <b className="text-slate-900">{money(x.revenue)}</b> },
                          { key: 'owes', label: t('Still owes', 'នៅជំពាក់'), align: 'right', sort: (x) => x.outstanding, render: (x) => (x.outstanding > 0 ? <span className="font-semibold text-rose-600">{money(x.outstanding)}</span> : <span className="text-slate-300">—</span>) },
                          { key: 'last', label: t('Last order', 'ទិញចុងក្រោយ'), align: 'right', sort: (x) => x.lastOrder, render: (x) => <span className="whitespace-nowrap text-slate-500">{fmtDateTime(x.lastOrder)}</span> },
                        ]}
                      />
                    )}
                    {detail === 'sellers' && (
                      <DataTable
                        rows={r.sellers.filter((x) => match(x.name))}
                        initialSort="revenue"
                        empty={t('No sellers', 'គ្មានអ្នកលក់')}
                        cols={[
                          { key: 'name', label: t('Seller', 'អ្នកលក់'), sort: (x) => x.name, render: (x) => <span className="font-semibold text-slate-900">{x.name}</span> },
                          { key: 'orders', label: t('Orders', 'ការបញ្ជាទិញ'), align: 'right', sort: (x) => x.orders, render: (x) => fmtInt(x.orders) },
                          { key: 'items', label: t('Items', 'មុខទំនិញ'), align: 'right', sort: (x) => x.items, render: (x) => fmtInt(x.items) },
                          { key: 'avg', label: t('Avg order', 'មធ្យម'), align: 'right', sort: (x) => x.avgOrder, render: (x) => money(x.avgOrder) },
                          { key: 'revenue', label: t('Sales', 'ការលក់'), align: 'right', sort: (x) => x.revenue, render: (x) => <b className="text-slate-900">{money(x.revenue)}</b> },
                          { key: 'profit', label: t('Profit', 'ចំណេញ'), align: 'right', sort: (x) => x.profit, render: (x) => <span className="text-emerald-700">{money(x.profit)}</span> },
                          { key: 'share', label: t('Share', 'ចំណែក'), sort: (x) => x.share, render: (x) => <div className="flex min-w-[140px] items-center gap-2"><div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full" style={{ width: `${Math.max(2, x.share)}%`, background: SERIES }} /></div><span className="w-10 text-right text-[11px] tabular-nums text-slate-500">{x.share.toFixed(1)}%</span></div> },
                        ]}
                      />
                    )}
                    {detail === 'orders' && (
                      <>
                        <DataTable
                          rows={r.orders.filter((x) => match(x.orderNumber, x.customerName, x.sellerName))}
                          initialSort="date"
                          empty={t('No orders', 'គ្មានការបញ្ជាទិញ')}
                          cols={[
                            { key: 'number', label: t('Order', 'ការបញ្ជាទិញ'), sort: (x) => x.orderNumber, render: (x) => <Link to={`/app/commerce?tab=orders&q=${encodeURIComponent(x.orderNumber)}`} className={cx('font-code-mono font-semibold hover:underline', x.counted ? 'text-blue-700' : 'text-slate-400')}>{x.orderNumber}</Link> },
                            { key: 'date', label: t('Date', 'កាលបរិច្ឆេទ'), sort: (x) => x.orderDate, render: (x) => <span className="whitespace-nowrap text-slate-500">{fmtDateTime(x.orderDate)}</span> },
                            { key: 'customer', label: t('Customer', 'អតិថិជន'), sort: (x) => x.customerName, render: (x) => <span className="font-semibold text-slate-800">{x.customerName}</span> },
                            { key: 'channel', label: t('Channel', 'បណ្តាញ'), sort: (x) => x.channel, render: (x) => <span className="whitespace-nowrap text-slate-600">{channelLabel(x.channel, km)}</span> },
                            { key: 'seller', label: t('Seller', 'អ្នកលក់'), sort: (x) => x.sellerName ?? '', render: (x) => <span className="text-slate-600">{x.sellerName ?? '—'}</span> },
                            { key: 'items', label: t('Items', 'មុខ'), align: 'right', sort: (x) => x.items, render: (x) => fmtInt(x.items) },
                            { key: 'total', label: t('Total', 'សរុប'), align: 'right', sort: (x) => x.total, render: (x) => <b className={x.counted ? 'text-slate-900' : 'text-slate-400 line-through'}>{money(x.total)}</b> },
                            { key: 'status', label: t('Status', 'ស្ថានភាព'), sort: (x) => x.status, render: (x) => <span className={cx('whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-bold', ORDER_STATUS[x.status]?.chip ?? 'bg-slate-100 text-slate-600')}>{ORDER_STATUS[x.status] ? (km ? ORDER_STATUS[x.status].km : ORDER_STATUS[x.status].en) : x.status}</span> },
                            { key: 'pay', label: t('Payment', 'ការបង់ប្រាក់'), sort: (x) => x.paymentStatus, render: (x) => { const m = PAY_STATUS[x.paymentStatus]; return m ? <span className={cx('inline-flex items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-bold', m.chip)}><Icon name={m.icon} className="text-[13px]" />{km ? m.km : m.en}</span> : x.paymentStatus; } },
                          ]}
                        />
                        <p className="px-3 py-2 text-[11px] text-slate-400">
                          {t('Grey, crossed-out orders (pending or cancelled) are not counted in the sales totals.', 'ការបញ្ជាទិញពណ៌ប្រផេះ (រង់ចាំ ឬបោះបង់) មិនរាប់ក្នុងការលក់សរុបទេ។')}
                          {r.ordersTruncated && ` ${t('Showing the latest 300 orders.', 'បង្ហាញ 300 ការបញ្ជាទិញចុងក្រោយ។')}`}
                        </p>
                      </>
                    )}
                  </div>
                </section>
              </>
            )}
          </>
        )}
      </div>
    </UserShell>
  );
}
