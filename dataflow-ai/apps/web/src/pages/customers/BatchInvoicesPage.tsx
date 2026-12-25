import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { EmptyState, Icon, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany } from '@/stores';
import { useTaxMode } from '@/components/commerce/VatChoice';
import { Chip, Label, PageTitle, Panel, TYPE_LABEL, btnPrimary, inputCls, money, shortDate, useCustomerList } from './shared';

interface Product {
  id: string;
  sku: string;
  name: string;
  nameKm: string | null;
  sellingPrice: number;
  trackInventory: boolean;
}
interface Line {
  key: number;
  productId: string | null;
  productName: string;
  quantity: string;
  unitPrice: string;
}
interface Result {
  batchRef: string;
  created: number;
  failed: number;
  results: { customerId: string; name: string; ok: boolean; orderNumber?: string; total?: number; error?: string }[];
}

/** QuickBooks "Create Batch Invoices": the same charge to many customers at once (monthly fees, rent, memberships…). */
export default function BatchInvoicesPage() {
  const { km, t } = useI18n();
  const company = useActiveCompany();
  const qc = useQueryClient();
  const taxMode = useTaxMode();
  const [search, setSearch] = useState('');
  const [type, setType] = useState('');
  const [tag, setTag] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [lines, setLines] = useState<Line[]>([{ key: 1, productId: null, productName: '', quantity: '1', unitPrice: '' }]);
  const [usePriceLevels, setUsePriceLevels] = useState(true);
  const [vat, setVat] = useState<number | null>(null);
  const [dueDate, setDueDate] = useState('');
  const [notes, setNotes] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [creditOverride, setCreditOverride] = useState(false);
  const [result, setResult] = useState<Result | null>(null);

  const customers = useCustomerList('');
  const productsQ = useQuery({ queryKey: ['commerce', 'products', 'batch', company?.id], queryFn: () => api<{ items: Product[] }>('/commerce/products'), enabled: Boolean(company?.id) });
  const warehousesQ = useQuery({ queryKey: ['commerce', 'warehouses', 'batch', company?.id], queryFn: () => api<{ items: { id: string; code: string; name: string; isDefault: boolean }[] }>('/commerce/warehouses'), enabled: Boolean(company?.id) });
  const batchesQ = useQuery({ queryKey: ['customer-tools', 'batches', company?.id], queryFn: () => api<{ batches: { batchRef: string; invoices: number; total: number; paid: number; date: string | null }[] }>('/commerce/customer-tools/batch-invoices'), enabled: Boolean(company?.id) });
  const products = productsQ.data?.items ?? [];
  const warehouses = warehousesQ.data?.items ?? [];

  const all = customers.data?.items ?? [];
  const tags = useMemo(() => [...new Set(all.flatMap((c) => c.tags ?? []))].sort(), [all]);
  const s = search.trim().toLowerCase();
  const visible = all.filter((c) => (!type || c.customerType === type) && (!tag || (c.tags ?? []).includes(tag)) && (!s || c.name.toLowerCase().includes(s) || (c.phone ?? '').includes(s)));
  const vatRate = taxMode.data?.mode === 'NO_VAT' ? 0 : (vat ?? taxMode.data?.defaultVatRate ?? 10);
  const subtotal = lines.reduce((a, l) => a + (Number(l.quantity) || 0) * (Number(l.unitPrice) || 0), 0);
  const perCustomer = subtotal * (1 + vatRate / 100);
  const valid = picked.size > 0 && lines.every((l) => l.productName.trim() && Number(l.quantity) >= 1 && l.unitPrice !== '' && Number(l.unitPrice) >= 0);

  const setLine = (key: number, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const create = useMutation({
    mutationFn: () =>
      api<Result>('/commerce/customer-tools/batch-invoices', {
        method: 'POST',
        body: {
          customerIds: [...picked],
          items: lines.map((l) => ({ productId: l.productId, productName: l.productName.trim(), quantity: Number(l.quantity), unitPrice: Number(l.unitPrice) })),
          usePriceLevels,
          taxRatePct: vatRate,
          dueDate: dueDate || null,
          notes: notes.trim() || null,
          cutStock: true,
          warehouseId: warehouseId || null,
          creditOverride,
        },
      }),
    onSuccess: (r) => {
      setResult(r);
      if (r.created) toast.success(t(`${r.created} invoices created`, `បានបង្កើតវិក្កយបត្រ ${r.created}`));
      if (r.failed) toast.error(t(`${r.failed} could not be created`, `${r.failed} មិនអាចបង្កើតបាន`));
      void qc.invalidateQueries({ queryKey: ['customer-tools'] });
      void qc.invalidateQueries({ queryKey: ['commerce'] });
      void qc.invalidateQueries({ queryKey: ['accounting'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <UserShell breadcrumb={t('Batch invoices', 'វិក្កយបត្រច្រើន')}>
      <div className="flex flex-col gap-4 py-5" style={km ? { fontFamily: "'Kantumruy Pro', Inter, sans-serif" } : undefined}>
        <PageTitle
          icon="library_add"
          gradient="from-indigo-500 to-violet-600"
          title={t('Batch invoices', 'វិក្កយបត្រច្រើន')}
          subtitle={t('Send the same charge to many customers at once — monthly fees, rent, memberships, delivery fees. Each customer gets their own owed invoice.', 'ផ្ញើការគិតថ្លៃដូចគ្នាទៅអតិថិជនច្រើននាក់ — ថ្លៃប្រចាំខែ ជួល សមាជិកភាព។ អតិថិជនម្នាក់ៗទទួលវិក្កយបត្រផ្ទាល់ខ្លួន។')}
        />

        {result ? (
          <Panel title={t('Done', 'រួចរាល់')} icon="task_alt" right={<button type="button" className={btnPrimary} onClick={() => (setResult(null), setPicked(new Set()))}>{t('Make another batch', 'បង្កើតម្តងទៀត')}</button>}>
            <div className="mb-3 flex flex-wrap gap-2 text-[13px]">
              <Chip tone="green" icon="check_circle">{result.created} {t('created', 'បានបង្កើត')}</Chip>
              {result.failed > 0 && <Chip tone="red" icon="error">{result.failed} {t('failed', 'បរាជ័យ')}</Chip>}
              <Chip tone="slate">{result.batchRef}</Chip>
            </div>
            <table className="w-full text-[13px]">
              <tbody>
                {result.results.map((r) => (
                  <tr key={r.customerId} className="border-t border-slate-100">
                    <td className="py-2 font-semibold text-slate-900">{r.name}</td>
                    <td className="py-2">{r.ok ? <span className="font-code-mono text-slate-600">{r.orderNumber}</span> : <span className="text-rose-600">{r.error}</span>}</td>
                    <td className="py-2 text-right tabular-nums">{r.ok ? money(r.total) : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="mt-3 flex gap-3 text-[12px]">
              <Link to="/app/customers/income-tracker" className="font-semibold text-blue-700 hover:underline">{t('Open Income Tracker →', 'បើកតាមដានចំណូល →')}</Link>
              <Link to="/app/customers/statements" className="font-semibold text-blue-700 hover:underline">{t('Statements →', 'របាយការណ៍គណនី →')}</Link>
            </div>
          </Panel>
        ) : (
          <div className="grid gap-4 xl:grid-cols-[1fr_420px]">
            {/* 1. Customers */}
            <Panel title={<>1. {t('Choose customers', 'ជ្រើសអតិថិជន')} <span className="ml-1 rounded-md bg-blue-100 px-1.5 text-[12px] text-blue-700">{picked.size}</span></>} icon="group" bodyClass="p-0">
              <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-3">
                <div className="relative min-w-[200px] flex-1">
                  <Icon name="search" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[17px] text-slate-400" />
                  <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('Name or phone…', 'ឈ្មោះ ឬលេខទូរស័ព្ទ…')} className={cx(inputCls, 'h-9 pl-9')} />
                </div>
                <select value={type} onChange={(e) => setType(e.target.value)} className={cx(inputCls, 'h-9 w-auto')}>
                  <option value="">{t('All types', 'គ្រប់ប្រភេទ')}</option>
                  {Object.entries(TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{km ? v.km : v.en}</option>)}
                </select>
                {tags.length > 0 && (
                  <select value={tag} onChange={(e) => setTag(e.target.value)} className={cx(inputCls, 'h-9 w-auto')}>
                    <option value="">{t('Any tag', 'គ្រប់ស្លាក')}</option>
                    {tags.map((x) => <option key={x} value={x}>#{x}</option>)}
                  </select>
                )}
                <button type="button" onClick={() => setPicked((p) => new Set([...p, ...visible.map((c) => c.id)]))} className="h-9 rounded-lg px-2.5 text-[12px] font-semibold text-blue-700 hover:bg-blue-50">{t(`Select all ${visible.length}`, `ជ្រើសទាំង ${visible.length}`)}</button>
                {picked.size > 0 && <button type="button" onClick={() => setPicked(new Set())} className="h-9 rounded-lg px-2.5 text-[12px] font-semibold text-slate-500 hover:bg-slate-100">{t('Clear', 'សម្អាត')}</button>}
              </div>
              <div className="max-h-[560px] overflow-y-auto">
                {customers.isLoading ? (
                  <Skeleton className="m-3 h-40" />
                ) : visible.length === 0 ? (
                  <EmptyState icon="group_off" title={t('No customers match', 'គ្មានអតិថិជន')} />
                ) : (
                  visible.map((c) => (
                    <label key={c.id} className={cx('flex cursor-pointer items-center gap-3 border-b border-slate-100 px-4 py-2.5 last:border-0 hover:bg-slate-50', picked.has(c.id) && 'bg-blue-50/50')}>
                      <input type="checkbox" className="h-4 w-4 accent-blue-600" checked={picked.has(c.id)} onChange={(e) => setPicked((p) => { const n = new Set(p); if (e.target.checked) n.add(c.id); else n.delete(c.id); return n; })} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-semibold text-slate-900">{c.name}</span>
                        <span className="block truncate text-[11px] text-slate-400">{[c.phone, km ? TYPE_LABEL[c.customerType]?.km : TYPE_LABEL[c.customerType]?.en, ...(c.tags ?? []).map((x) => `#${x}`)].filter(Boolean).join(' · ')}</span>
                      </span>
                      {(c.outstandingBalance ?? 0) > 0 && <span className="text-[12px] font-semibold text-rose-600">{t('owes', 'ជំពាក់')} {money(c.outstandingBalance)}</span>}
                    </label>
                  ))
                )}
              </div>
            </Panel>

            {/* 2. Charge + 3. Create */}
            <div className="flex flex-col gap-4">
              <Panel title={`2. ${t('What to charge', 'គិតថ្លៃអ្វី')}`} icon="receipt_long">
                <div className="flex flex-col gap-3">
                  {lines.map((l, i) => (
                    <div key={l.key} className="rounded-xl border border-slate-200 p-2.5">
                      <div className="flex gap-1.5">
                        <select
                          className={cx(inputCls, 'h-9')}
                          value={l.productId ?? ''}
                          onChange={(e) => {
                            const p = products.find((x) => x.id === e.target.value);
                            setLine(l.key, p ? { productId: p.id, productName: km && p.nameKm ? p.nameKm : p.name, unitPrice: String(p.sellingPrice) } : { productId: null });
                          }}
                        >
                          <option value="">{t('Custom charge (type below)', 'ការគិតថ្លៃផ្ទាល់ (វាយខាងក្រោម)')}</option>
                          {products.map((p) => <option key={p.id} value={p.id}>{p.sku} · {km && p.nameKm ? p.nameKm : p.name} — {money(p.sellingPrice)}</option>)}
                        </select>
                        {lines.length > 1 && (
                          <button type="button" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} className="shrink-0 rounded-lg px-2 text-slate-400 hover:bg-rose-50 hover:text-rose-600" aria-label={t('Remove', 'ដក')}>
                            <Icon name="close" className="text-[18px]" />
                          </button>
                        )}
                      </div>
                      <input className={cx(inputCls, 'mt-1.5 h-9')} value={l.productName} onChange={(e) => setLine(l.key, { productName: e.target.value })} placeholder={t(`Line ${i + 1}: e.g. Monthly service fee — December`, `បន្ទាត់ ${i + 1}៖ ឧ. ថ្លៃសេវាប្រចាំខែ`)} />
                      <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                        <input className={cx(inputCls, 'h-9')} inputMode="numeric" value={l.quantity} onChange={(e) => setLine(l.key, { quantity: e.target.value.replace(/\D/g, '') })} placeholder={t('Qty', 'ចំនួន')} />
                        <input className={cx(inputCls, 'h-9')} inputMode="decimal" value={l.unitPrice} onChange={(e) => setLine(l.key, { unitPrice: e.target.value.replace(/[^0-9.]/g, '') })} placeholder={t('Price $', 'តម្លៃ $')} />
                      </div>
                    </div>
                  ))}
                  <button type="button" onClick={() => setLines((ls) => [...ls, { key: Date.now(), productId: null, productName: '', quantity: '1', unitPrice: '' }])} className="inline-flex h-9 items-center justify-center gap-1 rounded-xl border border-dashed border-slate-300 text-[13px] font-semibold text-slate-600 hover:bg-slate-50">
                    <Icon name="add" className="text-[17px]" /> {t('Add a line', 'បន្ថែមបន្ទាត់')}
                  </button>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <Label>{t('VAT', 'អាករ')}</Label>
                      {taxMode.data?.mode === 'NO_VAT' ? (
                        <div className="flex h-10 items-center rounded-xl bg-slate-100 px-3 text-[13px] font-semibold text-slate-500">{t('No VAT', 'គ្មានអាករ')}</div>
                      ) : (
                        <select className={inputCls} value={String(vatRate)} onChange={(e) => setVat(Number(e.target.value))}>
                          <option value={String(taxMode.data?.defaultVatRate ?? 10)}>{t(`With VAT ${taxMode.data?.defaultVatRate ?? 10}%`, `មានអាករ ${taxMode.data?.defaultVatRate ?? 10}%`)}</option>
                          {taxMode.data?.mode === 'BOTH' && <option value="0">{t('No VAT', 'គ្មានអាករ')}</option>}
                        </select>
                      )}
                    </div>
                    <div>
                      <Label hint={t('empty = terms', 'ទទេ = តាមលក្ខខណ្ឌ')}>{t('Due date', 'ថ្ងៃកំណត់')}</Label>
                      <input type="date" className={inputCls} value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
                    </div>
                  </div>
                  <input className={inputCls} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={t('Note on every invoice (optional)', 'កំណត់ចំណាំ (ស្រេចចិត្ត)')} />
                  <label className="flex items-center gap-2 text-[13px] text-slate-700">
                    <input type="checkbox" className="h-4 w-4 accent-blue-600" checked={usePriceLevels} onChange={(e) => setUsePriceLevels(e.target.checked)} />
                    {t('Use each customer’s price level (wholesale / promotions)', 'ប្រើកម្រិតតម្លៃរបស់អតិថិជនម្នាក់ៗ')}
                  </label>
                  {warehouses.length > 0 && (
                    <div>
                      <Label>{t('Sell from warehouse (stock cuts automatically)', 'លក់ចេញពីឃ្លាំង (កាត់ស្តុកដោយស្វ័យប្រវត្តិ)')}</Label>
                      <select className={inputCls} value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
                        <option value="">{t('Default warehouse (automatic)', 'ឃ្លាំងលំនាំដើម (ស្វ័យប្រវត្តិ)')}</option>
                        {warehouses.map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.name} ({w.code}){w.isDefault ? ` · ${t('Default', 'លំនាំដើម')}` : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <label className="flex items-center gap-2 text-[13px] text-slate-700">
                    <input type="checkbox" className="h-4 w-4 accent-blue-600" checked={creditOverride} onChange={(e) => setCreditOverride(e.target.checked)} />
                    {t('Allow customers to go over their credit limit', 'អនុញ្ញាតលើសដែនកំណត់ឥណទាន')}
                  </label>
                </div>
              </Panel>
              <Panel className="border-blue-200 bg-blue-50/40">
                <div className="flex items-end justify-between gap-3">
                  <div>
                    <div className="text-[12px] font-semibold text-slate-500">{t('Each customer', 'ម្នាក់ៗ')}</div>
                    <div className="font-metric-display text-[22px] font-bold text-slate-900">{money(perCustomer)}</div>
                    <div className="text-[12px] text-slate-500">
                      × {picked.size} = <b className="text-slate-800">{money(perCustomer * picked.size)}</b> {usePriceLevels && t('(before price levels)', '(មុនកម្រិតតម្លៃ)')}
                    </div>
                  </div>
                  <button type="button" className={btnPrimary} disabled={!valid || create.isPending} onClick={() => window.confirm(t(`Create ${picked.size} invoices?`, `បង្កើតវិក្កយបត្រ ${picked.size}?`)) && create.mutate()}>
                    <Icon name={create.isPending ? 'progress_activity' : 'send'} className={cx('text-[18px]', create.isPending && 'animate-spin')} /> {t(`Create ${picked.size} invoices`, `បង្កើតវិក្កយបត្រ ${picked.size}`)}
                  </button>
                </div>
              </Panel>
              {(batchesQ.data?.batches ?? []).length > 0 && (
                <Panel title={t('Earlier batches', 'ចាស់ៗ')} icon="history" bodyClass="p-2">
                  {batchesQ.data!.batches.slice(0, 8).map((b) => (
                    <div key={b.batchRef} className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-[12px] hover:bg-slate-50">
                      <span className="font-code-mono text-slate-600">{b.batchRef}</span>
                      <span className="text-slate-400">{shortDate(b.date, km)}</span>
                      <span className="tabular-nums text-slate-700">{b.invoices} · {money(b.total, 0)}</span>
                      <Chip tone={b.paid >= b.total - 0.01 ? 'green' : 'amber'}>{Math.round((b.paid / Math.max(b.total, 0.01)) * 100)}% {t('paid', 'បានបង់')}</Chip>
                    </div>
                  ))}
                </Panel>
              )}
            </div>
          </div>
        )}
      </div>
    </UserShell>
  );
}
