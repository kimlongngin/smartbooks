import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Icon, Modal } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany } from '@/stores';
import { btnPrimary, btnSecondary, inputCls, money, useAccounts } from './listsShared';

interface Asset {
  id: string;
  assetNumber: string;
  name: string;
  nameKm: string | null;
  category: string;
  serialNumber: string | null;
  location: string | null;
  purchaseDate: string;
  cost: number;
  salvageValue: number;
  usefulLifeMonths: number;
  depreciationStart: string;
  accumulatedDepreciation: number;
  bookValue: number;
  monthlyDepreciation: number;
  monthsLeft: number;
  lastDepreciatedPeriod: string | null;
  status: 'ACTIVE' | 'FULLY_DEPRECIATED' | 'DISPOSED';
  supplierBillId: string | null;
}
interface Bill {
  id: string;
  billNumber: string;
  supplierName: string;
  billDate: string;
  subtotal: number;
  notes: string | null;
}
const CATEGORIES: [string, string, string][] = [
  ['EQUIPMENT', 'Equipment', 'ឧបករណ៍'],
  ['COMPUTER', 'Computer & IT', 'កុំព្យូទ័រ'],
  ['FURNITURE', 'Furniture', 'គ្រឿងសង្ហារិម'],
  ['VEHICLE', 'Vehicle', 'យានយន្ត'],
  ['BUILDING', 'Building', 'អគារ'],
  ['OTHER', 'Other', 'ផ្សេងៗ'],
];
const thisMonth = () => new Date().toISOString().slice(0, 7);
const lastMonth = () => {
  const d = new Date();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 7);
};

export function FixedAssetsSection() {
  const { km, t } = useI18n();
  const company = useActiveCompany();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['lists', 'fixed-assets', company?.id], queryFn: () => api<{ assets: Asset[]; unregisteredBills: Bill[] }>('/lists/fixed-assets'), enabled: Boolean(company?.id) });
  const [adding, setAdding] = useState<Partial<Form> | null>(null);
  const [disposing, setDisposing] = useState<Asset | null>(null);
  const [through, setThrough] = useState(lastMonth());
  const refresh = () => qc.invalidateQueries({ queryKey: ['lists'] });
  const depreciate = useMutation({
    mutationFn: () => api<{ posted: { month: string; amount: number; assets: number; entryNumber: string }[]; skipped: { month: string; reason: string }[] }>('/lists/fixed-assets/depreciate', { method: 'POST', body: { throughMonth: through } }),
    onSuccess: (r) => {
      if (r.posted.length) toast.success(t(`Depreciation posted for ${r.posted.length} month(s): ${money(r.posted.reduce((s, p) => s + p.amount, 0))}`, `បានកត់ត្រារំលោះ ${r.posted.length} ខែ៖ ${money(r.posted.reduce((s, p) => s + p.amount, 0))}`));
      else toast.success(t('Nothing to post: depreciation is up to date', 'គ្មានអ្វីត្រូវកត់ត្រា៖ រំលោះទាន់សម័យហើយ'));
      for (const s of r.skipped) toast.error(`${s.month}: ${s.reason}`);
      refresh();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const assets = q.data?.assets ?? [];
  const live = assets.filter((a) => a.status !== 'DISPOSED');
  const totals = { cost: live.reduce((s, a) => s + a.cost, 0), acc: live.reduce((s, a) => s + a.accumulatedDepreciation, 0), monthly: assets.filter((a) => a.status === 'ACTIVE').reduce((s, a) => s + a.monthlyDepreciation, 0) };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="grid grid-cols-3 gap-2 text-xs">
          <Stat label={t('Cost', 'តម្លៃដើម')} value={money(totals.cost)} />
          <Stat label={t('Depreciated so far', 'រំលោះរួច')} value={money(totals.acc)} />
          <Stat label={t('Per month now', 'ក្នុងមួយខែ')} value={money(totals.monthly)} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-xs font-semibold text-slate-600">
            {t('Post depreciation through', 'កត់ត្រារំលោះរហូតដល់')}
            <input type="month" value={through} max={thisMonth()} onChange={(e) => setThrough(e.target.value)} className="ml-2 rounded-lg border border-slate-300 px-2 py-1.5 text-sm" />
          </label>
          <button type="button" disabled={depreciate.isPending || !live.length} onClick={() => depreciate.mutate()} className={btnSecondary}>
            <Icon name="trending_down" className="text-[17px]" /> {t('Post depreciation', 'កត់ត្រារំលោះ')}
          </button>
          <button type="button" onClick={() => setAdding({})} className={btnPrimary}>
            <Icon name="add" className="text-[17px]" /> {t('Add asset', 'បន្ថែមទ្រព្យ')}
          </button>
        </div>
      </div>
      <p className="text-xs text-slate-500">
        {t(
          'Depreciation is posted automatically once a month has ended (straight-line: cost less salvage, spread over the useful life): Dr 6850 Depreciation Expense, Cr 1690 Accumulated Depreciation. The purchase itself is a bill or a check to 1600, so the cost is never booked twice.',
          'រំលោះត្រូវបានកត់ត្រាដោយស្វ័យប្រវត្តិ ពេលខែនីមួយៗបានបញ្ចប់ (បន្ទាត់ត្រង់)៖ Dr 6850 ចំណាយរំលោះ, Cr 1690 រំលោះបង្គរ។ ការទិញខ្លួនវាជាវិក្កយបត្រ ឬមូលប្បទានប័ត្រទៅ 1600។',
        )}
      </p>

      {(q.data?.unregisteredBills.length ?? 0) > 0 && (
        <div className="rounded-2xl border border-indigo-200 bg-indigo-50/60 p-3 text-sm">
          <div className="mb-1.5 font-bold text-indigo-900">{t('Fixed-asset bills not in the register yet', 'វិក្កយបត្រទ្រព្យដែលមិនទាន់ក្នុងបញ្ជី')}</div>
          <div className="flex flex-wrap gap-1.5">
            {q.data!.unregisteredBills.map((b) => (
              <button
                key={b.id}
                type="button"
                onClick={() => setAdding({ name: b.notes?.slice(0, 80) || `${b.supplierName} ${b.billNumber}`, purchaseDate: b.billDate.slice(0, 10), cost: String(b.subtotal), supplierBillId: b.id })}
                className="rounded-lg bg-white px-2.5 py-1.5 text-xs font-semibold text-indigo-800 ring-1 ring-indigo-200 hover:bg-indigo-100"
              >
                {b.billNumber} · {b.supplierName} · {money(b.subtotal)}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-slate-50 text-[11px] uppercase text-slate-500">
            <tr>
              <th className="px-3 py-2">{t('Asset', 'ទ្រព្យ')}</th>
              <th className="px-3 py-2">{t('Purchased', 'ថ្ងៃទិញ')}</th>
              <th className="px-3 py-2 text-right">{t('Cost', 'តម្លៃដើម')}</th>
              <th className="px-3 py-2 text-right">{t('Depreciated', 'រំលោះរួច')}</th>
              <th className="px-3 py-2 text-right">{t('Book value', 'តម្លៃសល់')}</th>
              <th className="px-3 py-2 text-right">{t('Per month', 'ក្នុងមួយខែ')}</th>
              <th className="px-3 py-2">{t('Status', 'ស្ថានភាព')}</th>
              <th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {assets.length === 0 ? (
              <tr>
                <td colSpan={8} className="py-10 text-center text-slate-400">
                  {q.isLoading ? '…' : t('No fixed assets yet. Add equipment, computers, vehicles…', 'មិនទាន់មានទ្រព្យសកម្មថេរ។ បន្ថែមឧបករណ៍ កុំព្យូទ័រ យានយន្ត…')}
                </td>
              </tr>
            ) : (
              assets.map((a) => (
                <tr key={a.id} className={cx(a.status === 'DISPOSED' && 'text-slate-400')}>
                  <td className="px-3 py-2">
                    <div className="font-semibold text-slate-900">
                      {a.assetNumber} · {km && a.nameKm ? a.nameKm : a.name}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {(CATEGORIES.find((c) => c[0] === a.category) ?? CATEGORIES[5])[km ? 2 : 1]}
                      {a.serialNumber ? ` · S/N ${a.serialNumber}` : ''}
                      {a.location ? ` · ${a.location}` : ''} · {t(`${a.usefulLifeMonths} months`, `${a.usefulLifeMonths} ខែ`)}
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-slate-600">{a.purchaseDate.slice(0, 10)}</td>
                  <td className="px-3 py-2 text-right font-code-mono">{money(a.cost)}</td>
                  <td className="px-3 py-2 text-right font-code-mono">{money(a.accumulatedDepreciation)}</td>
                  <td className="px-3 py-2 text-right font-code-mono font-bold">{money(a.bookValue)}</td>
                  <td className="px-3 py-2 text-right font-code-mono text-slate-600">{a.status === 'ACTIVE' ? money(a.monthlyDepreciation) : '—'}</td>
                  <td className="px-3 py-2 text-xs">
                    <span className={cx('rounded-full px-2 py-0.5 font-bold', a.status === 'ACTIVE' ? 'bg-emerald-100 text-emerald-800' : a.status === 'DISPOSED' ? 'bg-slate-100 text-slate-500' : 'bg-indigo-100 text-indigo-800')}>
                      {a.status === 'ACTIVE' ? t('In use', 'កំពុងប្រើ') : a.status === 'DISPOSED' ? t('Disposed', 'បានលក់/បោះចោល') : t('Fully depreciated', 'រំលោះអស់')}
                    </span>
                    {a.lastDepreciatedPeriod && <div className="mt-0.5 text-[10px] text-slate-400">{t(`up to ${a.lastDepreciatedPeriod}`, `រហូតដល់ ${a.lastDepreciatedPeriod}`)}</div>}
                  </td>
                  <td className="px-3 py-2 text-right">
                    {a.status !== 'DISPOSED' && (
                      <button type="button" onClick={() => setDisposing(a)} className="text-xs font-bold text-rose-700 hover:underline">
                        {t('Sell / dispose', 'លក់ / បោះចោល')}
                      </button>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {adding && <AssetModal initial={adding} onClose={() => setAdding(null)} onSaved={refresh} />}
      {disposing && <DisposeModal asset={disposing} onClose={() => setDisposing(null)} onSaved={refresh} />}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-white px-3 py-2 ring-1 ring-slate-200">
      <div className="text-[10px] font-semibold uppercase text-slate-500">{label}</div>
      <div className="font-code-mono text-sm font-bold text-slate-900">{value}</div>
    </div>
  );
}

interface Form {
  name: string;
  nameKm: string;
  category: string;
  serialNumber: string;
  location: string;
  purchaseDate: string;
  cost: string;
  salvageValue: string;
  usefulLifeMonths: string;
  depreciationStartMonth: string;
  supplierBillId: string;
}

function AssetModal({ initial, onClose, onSaved }: { initial: Partial<Form>; onClose: () => void; onSaved: () => void }) {
  const { t } = useI18n();
  const [f, setF] = useState<Form>({
    name: '',
    nameKm: '',
    category: 'EQUIPMENT',
    serialNumber: '',
    location: '',
    purchaseDate: new Date().toISOString().slice(0, 10),
    cost: '',
    salvageValue: '0',
    usefulLifeMonths: '36',
    depreciationStartMonth: '',
    supplierBillId: '',
    ...initial,
  });
  const set = (k: keyof Form, v: string) => setF((p) => ({ ...p, [k]: v }));
  const cost = Number(f.cost) || 0;
  const life = Number(f.usefulLifeMonths) || 0;
  const perMonth = life > 0 ? (cost - (Number(f.salvageValue) || 0)) / life : 0;
  const save = useMutation({
    mutationFn: () =>
      api('/lists/fixed-assets', {
        method: 'POST',
        body: {
          name: f.name.trim(),
          nameKm: f.nameKm.trim() || null,
          category: f.category,
          serialNumber: f.serialNumber.trim() || null,
          location: f.location.trim() || null,
          purchaseDate: f.purchaseDate,
          cost,
          salvageValue: Number(f.salvageValue) || 0,
          usefulLifeMonths: life,
          depreciationStartMonth: f.depreciationStartMonth || null,
          supplierBillId: f.supplierBillId || null,
        },
      }),
    onSuccess: () => (toast.success(t('Asset added to the register', 'បានបន្ថែមទ្រព្យ')), onSaved(), onClose()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Modal open onClose={onClose} title={t('Add a fixed asset', 'បន្ថែមទ្រព្យសកម្មថេរ')}>
      <div className="grid gap-2.5 text-xs sm:grid-cols-2">
        <L label={t('Name *', 'ឈ្មោះ *')} wide>
          <input className={inputCls} value={f.name} onChange={(e) => set('name', e.target.value)} placeholder={t('e.g. Delivery motorbike', 'ឧ. ម៉ូតូដឹកជញ្ជូន')} />
        </L>
        <L label={t('Name in Khmer', 'ឈ្មោះខ្មែរ')}>
          <input className={inputCls} value={f.nameKm} onChange={(e) => set('nameKm', e.target.value)} />
        </L>
        <L label={t('Category', 'ប្រភេទ')}>
          <select className={inputCls} value={f.category} onChange={(e) => set('category', e.target.value)}>
            {CATEGORIES.map(([k, en, kmName]) => (
              <option key={k} value={k}>
                {t(en, kmName)}
              </option>
            ))}
          </select>
        </L>
        <L label={t('Serial number', 'លេខស៊េរី')}>
          <input className={inputCls} value={f.serialNumber} onChange={(e) => set('serialNumber', e.target.value)} />
        </L>
        <L label={t('Location', 'ទីតាំង')}>
          <input className={inputCls} value={f.location} onChange={(e) => set('location', e.target.value)} />
        </L>
        <L label={t('Purchase date *', 'ថ្ងៃទិញ *')}>
          <input type="date" className={inputCls} value={f.purchaseDate} onChange={(e) => set('purchaseDate', e.target.value)} />
        </L>
        <L label={t('Cost ($) *', 'តម្លៃដើម ($) *')}>
          <input className={inputCls} inputMode="decimal" value={f.cost} onChange={(e) => set('cost', e.target.value.replace(/[^0-9.]/g, ''))} />
        </L>
        <L label={t('Salvage value at the end ($)', 'តម្លៃសល់ពេលចប់ ($)')}>
          <input className={inputCls} inputMode="decimal" value={f.salvageValue} onChange={(e) => set('salvageValue', e.target.value.replace(/[^0-9.]/g, ''))} />
        </L>
        <L label={t('Useful life (months) *', 'អាយុកាលប្រើប្រាស់ (ខែ) *')}>
          <input className={inputCls} inputMode="numeric" value={f.usefulLifeMonths} onChange={(e) => set('usefulLifeMonths', e.target.value.replace(/\D/g, ''))} />
        </L>
        <L label={t('First month depreciated (default: month after purchase)', 'ខែដំបូងនៃរំលោះ')}>
          <input type="month" className={inputCls} value={f.depreciationStartMonth} onChange={(e) => set('depreciationStartMonth', e.target.value)} />
        </L>
      </div>
      <p className="mt-3 rounded-lg bg-slate-50 p-2.5 text-xs text-slate-600">
        {t(`Depreciation: ${money(Math.max(0, perMonth))} a month for ${life || '—'} months.`, `រំលោះ៖ ${money(Math.max(0, perMonth))} ក្នុងមួយខែ រយៈពេល ${life || '—'} ខែ។`)}
      </p>
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" onClick={onClose} className={btnSecondary}>
          {t('Cancel', 'បោះបង់')}
        </button>
        <button type="button" disabled={!f.name.trim() || cost <= 0 || life < 1 || save.isPending} onClick={() => save.mutate()} className={btnPrimary}>
          {t('Add to register', 'បន្ថែម')}
        </button>
      </div>
    </Modal>
  );
}

function DisposeModal({ asset, onClose, onSaved }: { asset: Asset; onClose: () => void; onSaved: () => void }) {
  const { t } = useI18n();
  const accounts = useAccounts();
  const money_ = (accounts.data ?? []).filter((a) => a.accountType === 'ASSET' && ['CASH', 'BANK'].includes(a.subType));
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [sale, setSale] = useState('0');
  const [moneyCode, setMoneyCode] = useState('');
  const amount = Number(sale) || 0;
  const result = amount + asset.accumulatedDepreciation - asset.cost;
  const save = useMutation({
    mutationFn: () => api(`/lists/fixed-assets/${asset.id}/dispose`, { method: 'POST', body: { date, saleAmount: amount, moneyAccountCode: amount > 0 ? moneyCode : null } }),
    onSuccess: () => (toast.success(t('Asset disposed and posted', 'បានកត់ត្រាការលក់/បោះចោល')), onSaved(), onClose()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Modal open onClose={onClose} title={t(`Sell or dispose ${asset.assetNumber}`, `លក់ ឬបោះចោល ${asset.assetNumber}`)}>
      <div className="space-y-2.5 text-xs">
        <p className="text-slate-600">
          {t(`Book value ${money(asset.bookValue)} (cost ${money(asset.cost)} − depreciated ${money(asset.accumulatedDepreciation)}). Post depreciation up to the month before first.`, `តម្លៃសល់ ${money(asset.bookValue)}។ កត់ត្រារំលោះរហូតដល់ខែមុនជាមុនសិន។`)}
        </p>
        <L label={t('Date', 'ថ្ងៃ')}>
          <input type="date" className={inputCls} value={date} onChange={(e) => setDate(e.target.value)} />
        </L>
        <L label={t('Sold for ($), 0 if thrown away', 'លក់បាន ($) 0 បើបោះចោល')}>
          <input className={inputCls} inputMode="decimal" value={sale} onChange={(e) => setSale(e.target.value.replace(/[^0-9.]/g, ''))} />
        </L>
        {amount > 0 && (
          <L label={t('Money received into', 'ប្រាក់ចូលគណនី')}>
            <select className={inputCls} value={moneyCode} onChange={(e) => setMoneyCode(e.target.value)}>
              <option value="">—</option>
              {money_.map((a) => (
                <option key={a.code} value={a.code}>
                  {a.code} {a.name}
                </option>
              ))}
            </select>
          </L>
        )}
        <p className={cx('rounded-lg p-2.5 font-semibold', result >= 0 ? 'bg-emerald-50 text-emerald-800' : 'bg-rose-50 text-rose-800')}>
          {result >= 0 ? t(`Gain on disposal: ${money(result)}`, `ចំណេញ៖ ${money(result)}`) : t(`Loss on disposal: ${money(-result)}`, `ខាត៖ ${money(-result)}`)}
        </p>
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" onClick={onClose} className={btnSecondary}>
          {t('Cancel', 'បោះបង់')}
        </button>
        <button type="button" disabled={save.isPending || (amount > 0 && !moneyCode)} onClick={() => save.mutate()} className={btnPrimary}>
          {t('Post disposal', 'កត់ត្រា')}
        </button>
      </div>
    </Modal>
  );
}

function L({ label, wide, children }: { label: string; wide?: boolean; children: React.ReactNode }) {
  return (
    <label className={cx('block font-semibold text-slate-600', wide && 'sm:col-span-2')}>
      {label}
      <div className="mt-1 font-normal">{children}</div>
    </label>
  );
}
