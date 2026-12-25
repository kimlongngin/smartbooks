import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { EmptyState, ErrorState, Icon, Modal, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany } from '@/stores';
import { Chip, Label, PageTitle, Panel, btnGhost, btnPrimary, btnSecondary, inputCls, money } from './shared';
import { useCustomerTypes } from '@/components/lists/profileLists';

interface Product {
  id: string;
  sku: string;
  name: string;
  nameKm: string | null;
  sellingPrice: number;
  purchaseCost: number | null;
  currency: string;
  categoryId: string | null;
  category?: { id: string; name: string } | null;
}
interface Category {
  id: string;
  name: string;
}
interface Rule {
  id: string;
  name: string;
  customerType: string | null;
  productId: string | null;
  categoryId: string | null;
  kind: 'PERCENT_OFF' | 'AMOUNT_OFF' | 'FIXED_PRICE';
  value: number;
  minQty: number;
  startsAt: string | null;
  endsAt: string | null;
  active: boolean;
  state: 'ON' | 'OFF' | 'SCHEDULED' | 'ENDED';
  product: { id: string; name: string; sku: string; sellingPrice: number } | null;
  categoryName: string | null;
  createdByName: string | null;
}

const KIND = {
  PERCENT_OFF: { en: '% off', km: '% បញ្ចុះ', icon: 'percent' },
  AMOUNT_OFF: { en: '$ off', km: '$ បញ្ចុះ', icon: 'remove' },
  FIXED_PRICE: { en: 'Fixed price', km: 'តម្លៃថេរ', icon: 'sell' },
};

function useCatalog() {
  const company = useActiveCompany();
  const products = useQuery({ queryKey: ['commerce', 'products', 'pricing', company?.id], queryFn: () => api<{ items: Product[] }>('/commerce/products'), enabled: Boolean(company?.id) });
  const categories = useQuery({ queryKey: ['commerce', 'categories', company?.id], queryFn: () => api<{ items: Category[] }>('/commerce/categories'), enabled: Boolean(company?.id) });
  return { products: products.data?.items ?? [], categories: categories.data?.items ?? [], loading: products.isLoading };
}

/** Price levels & promotions (QuickBooks "Advanced Pricing Rules") + "Change Item Prices" in bulk. */
export default function PricingPage() {
  const { km, t } = useI18n();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'bulk' ? 'bulk' : 'rules';
  const setTab = (v: 'rules' | 'bulk') => setParams(v === 'rules' ? {} : { tab: v }, { replace: true });
  return (
    <UserShell breadcrumb={t('Prices & promotions', 'តម្លៃ & ប្រូម៉ូសិន')}>
      <div className="flex flex-col gap-4 py-5" style={km ? { fontFamily: "'Kantumruy Pro', Inter, sans-serif" } : undefined}>
        <PageTitle
          icon="sell"
          gradient="from-fuchsia-500 to-pink-600"
          title={t('Prices & promotions', 'តម្លៃ & ប្រូម៉ូសិន')}
          subtitle={t('Give wholesale or VIP prices, run promotions for set dates, quantity discounts — and change many prices at once.', 'ផ្តល់តម្លៃលក់ដុំ ឬ VIP ប្រូម៉ូសិនតាមកាលបរិច្ឆេទ បញ្ចុះតាមចំនួន — និងប្តូរតម្លៃច្រើនក្នុងពេលតែមួយ។')}
        />
        <div className="flex gap-1 rounded-2xl border border-slate-200 bg-white p-1.5 self-start">
          {(
            [
              ['rules', 'loyalty', t('Price levels & promotions', 'កម្រិតតម្លៃ & ប្រូម៉ូសិន')],
              ['bulk', 'price_change', t('Change prices in bulk', 'ប្តូរតម្លៃច្រើន')],
            ] as const
          ).map(([k, icon, label]) => (
            <button key={k} type="button" onClick={() => setTab(k)} className={cx('inline-flex h-10 items-center gap-1.5 rounded-xl px-4 text-[13px] font-semibold transition', tab === k ? 'bg-blue-600 text-white shadow-sm' : 'text-slate-600 hover:bg-slate-100')}>
              <Icon name={icon} className="text-[18px]" /> {label}
            </button>
          ))}
        </div>
        {tab === 'rules' ? <RulesTab /> : <BulkTab />}
      </div>
    </UserShell>
  );
}

/* ───────────────────────── Price rules ───────────────────────── */

function RulesTab() {
  const { km, t } = useI18n();
  const customerTypes = useCustomerTypes();
  const company = useActiveCompany();
  const qc = useQueryClient();
  const [edit, setEdit] = useState<Partial<Rule> | null>(null);
  const q = useQuery({ queryKey: ['customer-tools', 'price-rules', company?.id], queryFn: () => api<{ rules: Rule[]; canEdit: boolean }>('/commerce/customer-tools/price-rules'), enabled: Boolean(company?.id) });
  const del = useMutation({
    mutationFn: (id: string) => api(`/commerce/customer-tools/price-rules/${id}`, { method: 'DELETE' }),
    onSuccess: () => (toast.success(t('Rule deleted', 'បានលុប')), qc.invalidateQueries({ queryKey: ['customer-tools', 'price-rules'] })),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const toggle = useMutation({
    mutationFn: (r: Rule) => api(`/commerce/customer-tools/price-rules/${r.id}`, { method: 'PATCH', body: { active: !r.active } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['customer-tools', 'price-rules'] }),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const canEdit = q.data?.canEdit ?? false;
  const STATE = { ON: { tone: 'green' as const, en: 'Running', km: 'កំពុងដំណើរការ' }, SCHEDULED: { tone: 'blue' as const, en: 'Scheduled', km: 'បានកំណត់ពេល' }, ENDED: { tone: 'slate' as const, en: 'Ended', km: 'បានបញ្ចប់' }, OFF: { tone: 'slate' as const, en: 'Off', km: 'បិទ' } };
  const describe = (r: Rule) => {
    const typeOf = customerTypes.find((x) => x.code === r.customerType);
    const who = r.customerType ? (typeOf ? (km && typeOf.nameKm ? typeOf.nameKm : typeOf.name) : r.customerType) : t('Everyone', 'អតិថិជនទាំងអស់');
    const what = r.product ? r.product.name : r.categoryName ? `${t('Category', 'ប្រភេទ')}: ${r.categoryName}` : t('All products', 'ផលិតផលទាំងអស់');
    const how = r.kind === 'PERCENT_OFF' ? `${r.value}% ${t('off', 'បញ្ចុះ')}` : r.kind === 'AMOUNT_OFF' ? `${money(r.value)} ${t('off', 'បញ្ចុះ')}` : `${t('price', 'តម្លៃ')} ${money(r.value)}`;
    return { who, what, how };
  };
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-blue-100 bg-blue-50/50 px-4 py-3 text-[13px] text-blue-900">
        <span className="flex items-center gap-2">
          <Icon name="info" className="text-[18px] text-blue-600" />
          {t('Rules apply automatically at the POS and on sales invoices. When several fit, the customer gets the lowest price. The customer’s type is set on their profile (Retail / Wholesale / Corporate).', 'ច្បាប់អនុវត្តដោយស្វ័យប្រវត្តិនៅ POS និងវិក្កយបត្រលក់។ បើមានច្រើន អតិថិជនទទួលតម្លៃទាបបំផុត។')}
        </span>
        {canEdit && (
          <button type="button" className={btnPrimary} onClick={() => setEdit({ kind: 'PERCENT_OFF', value: 10, minQty: 1, active: true })}>
            <Icon name="add" className="text-[18px]" /> {t('New rule', 'ច្បាប់ថ្មី')}
          </button>
        )}
      </div>
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data ? (
        <Skeleton className="h-64 rounded-2xl" />
      ) : q.data.rules.length === 0 ? (
        <Panel>
          <EmptyState
            icon="loyalty"
            title={t('No price rules yet', 'មិនទាន់មានច្បាប់តម្លៃ')}
            description={t('Example: Wholesale customers get 15% off all drinks; or “Khmer New Year” 10% off from 10 to 20 April.', 'ឧ. អតិថិជនលក់ដុំ បញ្ចុះ 15% លើភេសជ្ជៈ ឬ ចូលឆ្នាំខ្មែរ បញ្ចុះ 10%។')}
            action={canEdit ? <button type="button" className={btnPrimary} onClick={() => setEdit({ kind: 'PERCENT_OFF', value: 10, minQty: 1, active: true })}>{t('Create the first rule', 'បង្កើតច្បាប់ដំបូង')}</button> : undefined}
          />
        </Panel>
      ) : (
        <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
          {q.data.rules.map((r) => {
            const d = describe(r);
            const st = STATE[r.state];
            return (
              <div key={r.id} className={cx('flex flex-col gap-3 rounded-2xl border bg-white p-4', r.state === 'ON' ? 'border-emerald-200' : 'border-slate-200 opacity-90')}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate text-[15px] font-bold text-slate-900">{r.name}</div>
                    <div className="mt-1 flex flex-wrap gap-1">
                      <Chip tone={st.tone}>{km ? st.km : st.en}</Chip>
                      <Chip tone="violet" icon="group">{d.who}</Chip>
                    </div>
                  </div>
                  <div className="shrink-0 rounded-xl bg-gradient-to-br from-fuchsia-500 to-pink-600 px-3 py-1.5 text-center text-white">
                    <div className="text-[16px] font-black leading-tight">{r.kind === 'PERCENT_OFF' ? `-${r.value}%` : r.kind === 'AMOUNT_OFF' ? `-${money(r.value)}` : money(r.value)}</div>
                    <div className="text-[10px] font-semibold opacity-80">{km ? KIND[r.kind].km : KIND[r.kind].en}</div>
                  </div>
                </div>
                <div className="space-y-1 text-[12px] text-slate-600">
                  <div className="flex items-center gap-1.5"><Icon name="inventory_2" className="text-[15px] text-slate-400" /> {d.what}{r.product && ` (${money(r.product.sellingPrice)} → ${money(r.kind === 'FIXED_PRICE' ? r.value : r.kind === 'AMOUNT_OFF' ? Math.max(0, r.product.sellingPrice - r.value) : r.product.sellingPrice * (1 - r.value / 100))})`}</div>
                  {r.minQty > 1 && <div className="flex items-center gap-1.5"><Icon name="stacks" className="text-[15px] text-slate-400" /> {t(`When buying ${r.minQty} or more`, `ពេលទិញចាប់ពី ${r.minQty}`)}</div>}
                  <div className="flex items-center gap-1.5"><Icon name="event" className="text-[15px] text-slate-400" /> {r.startsAt || r.endsAt ? `${r.startsAt ?? '…'} → ${r.endsAt ?? '…'}` : t('No end date', 'គ្មានថ្ងៃបញ្ចប់')}</div>
                </div>
                {canEdit && (
                  <div className="mt-auto flex gap-1.5 border-t border-slate-100 pt-2.5">
                    <button type="button" onClick={() => setEdit(r)} className="inline-flex h-8 items-center gap-1 rounded-lg bg-slate-100 px-2.5 text-[12px] font-semibold text-slate-700 hover:bg-slate-200">
                      <Icon name="edit" className="text-[15px]" /> {t('Edit', 'កែ')}
                    </button>
                    <button type="button" onClick={() => toggle.mutate(r)} className="inline-flex h-8 items-center gap-1 rounded-lg bg-slate-100 px-2.5 text-[12px] font-semibold text-slate-700 hover:bg-slate-200">
                      <Icon name={r.active ? 'pause' : 'play_arrow'} className="text-[15px]" /> {r.active ? t('Turn off', 'បិទ') : t('Turn on', 'បើក')}
                    </button>
                    <button type="button" onClick={() => window.confirm(t(`Delete “${r.name}”?`, `លុប “${r.name}”?`)) && del.mutate(r.id)} className="ml-auto inline-flex h-8 items-center rounded-lg px-2 text-rose-600 hover:bg-rose-50" aria-label={t('Delete', 'លុប')}>
                      <Icon name="delete" className="text-[17px]" />
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {edit && <RuleModal rule={edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function RuleModal({ rule, onClose }: { rule: Partial<Rule>; onClose: () => void }) {
  const { km, t } = useI18n();
  const customerTypes = useCustomerTypes(rule.customerType);
  const qc = useQueryClient();
  const { products, categories } = useCatalog();
  const [f, setF] = useState({
    name: rule.name ?? '',
    customerType: rule.customerType ?? '',
    target: rule.productId ? 'product' : rule.categoryId ? 'category' : 'all',
    productId: rule.productId ?? '',
    categoryId: rule.categoryId ?? '',
    kind: rule.kind ?? 'PERCENT_OFF',
    value: String(rule.value ?? ''),
    minQty: String(rule.minQty ?? 1),
    startsAt: rule.startsAt ?? '',
    endsAt: rule.endsAt ?? '',
    active: rule.active ?? true,
  });
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const sample = products.find((p) => p.id === f.productId) ?? products.find((p) => f.target === 'category' && p.categoryId === f.categoryId) ?? products[0];
  const val = Number(f.value) || 0;
  const after = sample ? Math.max(0, f.kind === 'FIXED_PRICE' ? val : f.kind === 'AMOUNT_OFF' ? sample.sellingPrice - val : sample.sellingPrice * (1 - val / 100)) : null;
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: f.name.trim(),
        customerType: f.customerType || null,
        productId: f.target === 'product' ? f.productId || null : null,
        categoryId: f.target === 'category' ? f.categoryId || null : null,
        kind: f.kind,
        value: val,
        minQty: Math.max(1, Number(f.minQty) || 1),
        startsAt: f.startsAt || null,
        endsAt: f.endsAt || null,
        active: f.active,
      };
      return rule.id ? api(`/commerce/customer-tools/price-rules/${rule.id}`, { method: 'PATCH', body }) : api('/commerce/customer-tools/price-rules', { method: 'POST', body });
    },
    onSuccess: () => (toast.success(t('Saved', 'បានរក្សាទុក')), qc.invalidateQueries({ queryKey: ['customer-tools', 'price-rules'] }), onClose()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const invalid = !f.name.trim() || !(val >= 0) || (f.target === 'product' && !f.productId) || (f.target === 'category' && !f.categoryId) || (f.kind === 'PERCENT_OFF' && val > 100);
  return (
    <Modal
      open
      onClose={onClose}
      title={rule.id ? t('Edit price rule', 'កែច្បាប់តម្លៃ') : t('New price rule', 'ច្បាប់តម្លៃថ្មី')}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className={btnGhost} onClick={onClose}>{t('Cancel', 'បោះបង់')}</button>
          <button type="button" className={btnPrimary} disabled={invalid || save.isPending} onClick={() => save.mutate()}>{save.isPending ? t('Saving…', 'កំពុងរក្សាទុក…') : t('Save rule', 'រក្សាទុក')}</button>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        <div>
          <Label>{t('Name', 'ឈ្មោះ')}</Label>
          <input className={inputCls} value={f.name} onChange={(e) => set('name', e.target.value)} placeholder={t('e.g. Wholesale drinks, Khmer New Year sale', 'ឧ. ភេសជ្ជៈលក់ដុំ ប្រូម៉ូសិនចូលឆ្នាំ')} autoFocus />
        </div>
        <div>
          <Label>{t('1. Who gets it', '១. អ្នកណាទទួលបាន')}</Label>
          <div className="flex flex-wrap gap-1.5">
            {[['', t('Everyone', 'អតិថិជនទាំងអស់')], ...customerTypes.map((x) => [x.code, km && x.nameKm ? x.nameKm : x.name])].map(([k, label]) => (
              <button key={k} type="button" onClick={() => set('customerType', k)} className={cx('h-9 rounded-xl px-3.5 text-[13px] font-semibold transition', f.customerType === k ? 'bg-violet-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200')}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <div>
          <Label>{t('2. Which products', '២. ផលិតផលណា')}</Label>
          <div className="mb-2 flex flex-wrap gap-1.5">
            {(
              [
                ['all', t('All products', 'ទាំងអស់')],
                ['category', t('A category', 'ប្រភេទមួយ')],
                ['product', t('One product', 'ផលិតផលមួយ')],
              ] as const
            ).map(([k, label]) => (
              <button key={k} type="button" onClick={() => set('target', k)} className={cx('h-9 rounded-xl px-3.5 text-[13px] font-semibold transition', f.target === k ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200')}>
                {label}
              </button>
            ))}
          </div>
          {f.target === 'category' && (
            <select className={inputCls} value={f.categoryId} onChange={(e) => set('categoryId', e.target.value)}>
              <option value="">{t('Choose a category…', 'ជ្រើសប្រភេទ…')}</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          )}
          {f.target === 'product' && (
            <select className={inputCls} value={f.productId} onChange={(e) => set('productId', e.target.value)}>
              <option value="">{t('Choose a product…', 'ជ្រើសផលិតផល…')}</option>
              {products.map((p) => <option key={p.id} value={p.id}>{p.sku} · {km && p.nameKm ? p.nameKm : p.name} — {money(p.sellingPrice)}</option>)}
            </select>
          )}
        </div>
        <div>
          <Label>{t('3. The price', '៣. តម្លៃ')}</Label>
          <div className="grid grid-cols-[1fr_140px] gap-2">
            <div className="flex gap-1.5">
              {(Object.keys(KIND) as (keyof typeof KIND)[]).map((k) => (
                <button key={k} type="button" onClick={() => set('kind', k)} className={cx('flex h-10 flex-1 items-center justify-center gap-1 rounded-xl text-[13px] font-semibold transition', f.kind === k ? 'bg-fuchsia-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200')}>
                  <Icon name={KIND[k].icon} className="text-[16px]" /> {km ? KIND[k].km : KIND[k].en}
                </button>
              ))}
            </div>
            <input className={inputCls} inputMode="decimal" value={f.value} onChange={(e) => set('value', e.target.value.replace(/[^0-9.]/g, ''))} placeholder={f.kind === 'PERCENT_OFF' ? '10' : '1.00'} />
          </div>
          {sample && after !== null && (
            <div className="mt-2 rounded-xl bg-slate-50 px-3 py-2 text-[12px] text-slate-600">
              {t('Example', 'ឧទាហរណ៍')}: <b>{km && sample.nameKm ? sample.nameKm : sample.name}</b> {money(sample.sellingPrice)} → <b className="text-fuchsia-700">{money(after)}</b>
            </div>
          )}
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <Label>{t('Minimum quantity', 'ចំនួនអប្បបរមា')}</Label>
            <input className={inputCls} inputMode="numeric" value={f.minQty} onChange={(e) => set('minQty', e.target.value.replace(/\D/g, ''))} />
          </div>
          <div>
            <Label hint={t('optional', 'ស្រេចចិត្ត')}>{t('Starts', 'ចាប់ផ្តើម')}</Label>
            <input type="date" className={inputCls} value={f.startsAt} onChange={(e) => set('startsAt', e.target.value)} />
          </div>
          <div>
            <Label hint={t('optional', 'ស្រេចចិត្ត')}>{t('Ends', 'បញ្ចប់')}</Label>
            <input type="date" className={inputCls} value={f.endsAt} min={f.startsAt || undefined} onChange={(e) => set('endsAt', e.target.value)} />
          </div>
        </div>
        <label className="flex items-center gap-2 text-[13px] text-slate-700">
          <input type="checkbox" className="h-4 w-4 accent-blue-600" checked={f.active} onChange={(e) => set('active', e.target.checked)} /> {t('Rule is on', 'បើកច្បាប់')}
        </label>
      </div>
    </Modal>
  );
}

/* ───────────────────────── Bulk price change ───────────────────────── */

interface BulkRow {
  id: string;
  sku: string;
  name: string;
  nameKm: string | null;
  currency: string;
  category: string | null;
  old: number | null;
  next: number | null;
  skipped: boolean;
}

function BulkTab() {
  const { km, t } = useI18n();
  const qc = useQueryClient();
  const { products, categories, loading } = useCatalog();
  const [scope, setScope] = useState<'all' | 'category' | 'pick'>('category');
  const [categoryId, setCategoryId] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState('');
  const [field, setField] = useState<'sellingPrice' | 'purchaseCost'>('sellingPrice');
  const [mode, setMode] = useState<'PERCENT' | 'AMOUNT' | 'SET'>('PERCENT');
  const [dir, setDir] = useState<1 | -1>(1);
  const [value, setValue] = useState('5');
  const [rounding, setRounding] = useState<'NONE' | 'CENTS_05' | 'CENTS_10' | 'WHOLE' | 'END_99'>('NONE');
  const [preview, setPreview] = useState<{ rows: BulkRow[]; changed: number } | null>(null);

  const body = (apply: boolean) => ({
    all: scope === 'all' || undefined,
    categoryId: scope === 'category' ? categoryId || null : undefined,
    productIds: scope === 'pick' ? [...picked] : undefined,
    field,
    mode,
    value: mode === 'SET' ? Number(value) || 0 : dir * (Number(value) || 0),
    rounding,
    apply,
  });
  const run = useMutation({
    mutationFn: (apply: boolean) => api<{ rows: BulkRow[]; changed: number; applied: boolean }>('/commerce/customer-tools/bulk-price', { method: 'POST', body: body(apply) }),
    onSuccess: (r) => {
      if (r.applied) {
        toast.success(t(`${r.changed} prices changed`, `បានប្តូរតម្លៃ ${r.changed}`));
        setPreview(null);
        void qc.invalidateQueries({ queryKey: ['commerce'] });
      } else setPreview(r);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const ready = (scope === 'all' || (scope === 'category' && categoryId) || (scope === 'pick' && picked.size > 0)) && value !== '' && !Number.isNaN(Number(value));
  const s = search.trim().toLowerCase();
  const visible = useMemo(() => products.filter((p) => !s || p.name.toLowerCase().includes(s) || p.sku.toLowerCase().includes(s)), [products, s]);

  return (
    <div className="grid gap-4 xl:grid-cols-[420px_1fr]">
      <Panel title={t('What to change', 'អ្វីដែលត្រូវប្តូរ')} icon="tune" className="self-start">
        <div className="flex flex-col gap-4">
          <div>
            <Label>{t('Products', 'ផលិតផល')}</Label>
            <div className="mb-2 flex gap-1.5">
              {(
                [
                  ['category', t('A category', 'ប្រភេទ')],
                  ['pick', t('Pick products', 'ជ្រើសផលិតផល')],
                  ['all', t('All products', 'ទាំងអស់')],
                ] as const
              ).map(([k, label]) => (
                <button key={k} type="button" onClick={() => (setScope(k), setPreview(null))} className={cx('h-9 flex-1 rounded-xl text-[13px] font-semibold transition', scope === k ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200')}>
                  {label}
                </button>
              ))}
            </div>
            {scope === 'category' && (
              <select className={inputCls} value={categoryId} onChange={(e) => (setCategoryId(e.target.value), setPreview(null))}>
                <option value="">{t('Choose a category…', 'ជ្រើសប្រភេទ…')}</option>
                {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            )}
            {scope === 'pick' && (
              <div className="rounded-xl border border-slate-200">
                <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('Search…', 'ស្វែងរក…')} className="h-9 w-full rounded-t-xl border-b border-slate-200 px-3 text-[13px] focus:outline-none" />
                <div className="max-h-56 overflow-y-auto p-1">
                  {loading ? <Skeleton className="h-20" /> : visible.map((p) => (
                    <label key={p.id} className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-[13px] hover:bg-slate-50">
                      <input type="checkbox" className="accent-blue-600" checked={picked.has(p.id)} onChange={(e) => (setPicked((x) => { const n = new Set(x); if (e.target.checked) n.add(p.id); else n.delete(p.id); return n; }), setPreview(null))} />
                      <span className="min-w-0 flex-1 truncate">{km && p.nameKm ? p.nameKm : p.name}</span>
                      <span className="text-[12px] tabular-nums text-slate-500">{money(p.sellingPrice)}</span>
                    </label>
                  ))}
                </div>
                <div className="border-t border-slate-100 px-3 py-1.5 text-[11px] text-slate-500">{picked.size} {t('selected', 'បានជ្រើស')}</div>
              </div>
            )}
          </div>
          <div>
            <Label>{t('Which price', 'តម្លៃណា')}</Label>
            <div className="flex gap-1.5">
              {(
                [
                  ['sellingPrice', t('Selling price', 'តម្លៃលក់')],
                  ['purchaseCost', t('Cost price', 'ថ្លៃដើម')],
                ] as const
              ).map(([k, label]) => (
                <button key={k} type="button" onClick={() => (setField(k), setPreview(null))} className={cx('h-9 flex-1 rounded-xl text-[13px] font-semibold transition', field === k ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200')}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div>
            <Label>{t('Change', 'ប្តូរ')}</Label>
            <div className="mb-2 flex gap-1.5">
              {(
                [
                  ['PERCENT', t('By %', 'តាម %')],
                  ['AMOUNT', t('By $', 'តាម $')],
                  ['SET', t('Set to', 'កំណត់ជា')],
                ] as const
              ).map(([k, label]) => (
                <button key={k} type="button" onClick={() => (setMode(k), setPreview(null))} className={cx('h-9 flex-1 rounded-xl text-[13px] font-semibold transition', mode === k ? 'bg-fuchsia-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200')}>
                  {label}
                </button>
              ))}
            </div>
            <div className="flex gap-1.5">
              {mode !== 'SET' && (
                <div className="flex rounded-xl bg-slate-100 p-1">
                  {([1, -1] as const).map((d) => (
                    <button key={d} type="button" onClick={() => (setDir(d), setPreview(null))} className={cx('h-8 rounded-lg px-3 text-[13px] font-bold', dir === d ? (d === 1 ? 'bg-emerald-600 text-white' : 'bg-rose-600 text-white') : 'text-slate-600')}>
                      {d === 1 ? t('▲ Raise', '▲ ឡើង') : t('▼ Lower', '▼ ចុះ')}
                    </button>
                  ))}
                </div>
              )}
              <input className={inputCls} inputMode="decimal" value={value} onChange={(e) => (setValue(e.target.value.replace(/[^0-9.]/g, '')), setPreview(null))} />
            </div>
          </div>
          <div>
            <Label hint={t('USD prices; riel prices round to 100៛', 'តម្លៃរៀលបង្គត់ 100៛')}>{t('Round to', 'បង្គត់')}</Label>
            <select className={inputCls} value={rounding} onChange={(e) => (setRounding(e.target.value as typeof rounding), setPreview(null))}>
              <option value="NONE">{t('No rounding (cents)', 'មិនបង្គត់')}</option>
              <option value="CENTS_05">$0.05</option>
              <option value="CENTS_10">$0.10</option>
              <option value="WHOLE">{t('Whole dollar', 'ដុល្លារគត់')}</option>
              <option value="END_99">{t('Ends in .99', 'បញ្ចប់ .99')}</option>
            </select>
          </div>
          <button type="button" className={btnSecondary} disabled={!ready || run.isPending} onClick={() => run.mutate(false)}>
            <Icon name="visibility" className="text-[18px]" /> {t('Preview changes', 'មើលមុន')}
          </button>
        </div>
      </Panel>

      <Panel
        title={preview ? t(`${preview.changed} prices will change`, `តម្លៃ ${preview.changed} នឹងប្តូរ`) : t('Preview', 'មើលមុន')}
        icon="table_view"
        right={
          preview && preview.changed > 0 && (
            <button type="button" className={btnPrimary} disabled={run.isPending} onClick={() => window.confirm(t(`Change ${preview.changed} prices now?`, `ប្តូរតម្លៃ ${preview.changed} ឥឡូវ?`)) && run.mutate(true)}>
              <Icon name="check" className="text-[18px]" /> {t('Apply changes', 'អនុវត្ត')}
            </button>
          )
        }
        bodyClass="p-0"
      >
        {!preview ? (
          <EmptyState icon="price_change" title={t('Choose products and a change, then press Preview', 'ជ្រើសផលិតផល ហើយចុច មើលមុន')} description={t('Nothing is saved until you press Apply.', 'គ្មានអ្វីរក្សាទុក រហូតដល់ចុច អនុវត្ត។')} />
        ) : (
          <div className="max-h-[600px] overflow-auto">
            <table className="w-full text-[13px]">
              <thead className="sticky top-0 bg-white">
                <tr className="border-b border-slate-200 text-left text-[11px] uppercase tracking-wide text-slate-500">
                  <th className="px-4 py-2">{t('Product', 'ផលិតផល')}</th>
                  <th className="px-3 py-2">{t('Category', 'ប្រភេទ')}</th>
                  <th className="px-3 py-2 text-right">{t('Now', 'ឥឡូវ')}</th>
                  <th className="px-3 py-2 text-right">{t('New', 'ថ្មី')}</th>
                  <th className="px-4 py-2 text-right">{t('Change', 'ប្តូរ')}</th>
                </tr>
              </thead>
              <tbody>
                {preview.rows.map((r) => {
                  const diff = r.old !== null && r.next !== null ? r.next - r.old : null;
                  const fmt = (n: number | null) => (n === null ? '—' : r.currency === 'KHR' ? `${Math.round(n).toLocaleString()}៛` : money(n));
                  return (
                    <tr key={r.id} className={cx('border-b border-slate-100', r.skipped && 'opacity-50')}>
                      <td className="px-4 py-2"><span className="font-semibold text-slate-900">{km && r.nameKm ? r.nameKm : r.name}</span> <span className="text-[11px] text-slate-400">{r.sku}</span></td>
                      <td className="px-3 py-2 text-slate-500">{r.category ?? '—'}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-slate-500">{fmt(r.old)}</td>
                      <td className="px-3 py-2 text-right font-semibold tabular-nums text-slate-900">{r.skipped ? t('no price — skipped', 'គ្មានតម្លៃ') : fmt(r.next)}</td>
                      <td className={cx('px-4 py-2 text-right tabular-nums', diff === null || diff === 0 ? 'text-slate-400' : diff > 0 ? 'text-emerald-700' : 'text-rose-600')}>
                        {diff === null ? '' : diff === 0 ? t('same', 'ដូចគ្នា') : `${diff > 0 ? '+' : ''}${r.currency === 'KHR' ? `${Math.round(diff).toLocaleString()}៛` : diff.toFixed(2)}`}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}
