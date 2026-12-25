import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Icon } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany } from '@/stores';
import { useProfileList, type ProfileItem } from '@/components/lists/profileLists';
import { btnPrimary, btnSecondary, inputCls, money } from './listsShared';

// ───────────────────────── Billing Rate Level List ─────────────────────────

interface Rate {
  id: string;
  name: string;
  nameKm: string | null;
  hourlyRate: number;
  workers: string[];
  active: boolean;
}

export function BillingRatesSection() {
  const { km, t } = useI18n();
  const company = useActiveCompany();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['lists', 'billing-rates', company?.id], queryFn: () => api<{ rates: Rate[]; workers: { employees: string[]; vendors: string[] } }>('/lists/billing-rates'), enabled: Boolean(company?.id) });
  const [edit, setEdit] = useState<Partial<Rate> | null>(null);
  const save = useMutation({
    mutationFn: (r: Partial<Rate>) => api('/lists/billing-rates', { method: 'POST', body: { id: r.id, name: r.name, nameKm: r.nameKm ?? null, hourlyRate: Number(r.hourlyRate) || 0, workers: r.workers ?? [], active: r.active } }),
    onSuccess: () => (toast.success(t('Saved', 'បានរក្សាទុក')), setEdit(null), qc.invalidateQueries({ queryKey: ['lists'] })),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const people = [...(q.data?.workers.employees ?? []), ...(q.data?.workers.vendors ?? [])];
  return (
    <div className="grid gap-5 lg:grid-cols-3">
      <div className="space-y-2 lg:col-span-2">
        <div className="flex items-center justify-between">
          <p className="text-xs text-slate-500">
            {t('An hourly rate per level of work. Everyone on a level gets its rate filled in on Customers → Enter Time (it can still be changed there).', 'អត្រាក្នុងមួយម៉ោងតាមកម្រិតការងារ។ អ្នកដែលនៅក្នុងកម្រិត នឹងទទួលបានអត្រានោះដោយស្វ័យប្រវត្តិ ពេលបញ្ចូលម៉ោងការងារ។')}
          </p>
          <button type="button" onClick={() => setEdit({ workers: [], active: true })} className={btnPrimary}>
            <Icon name="add" className="text-[17px]" /> {t('New rate level', 'កម្រិតអត្រាថ្មី')}
          </button>
        </div>
        {(q.data?.rates ?? []).length === 0 && !q.isLoading && <p className="rounded-2xl bg-white py-10 text-center text-sm text-slate-400 ring-1 ring-slate-200">{t('No rate levels yet (e.g. Senior $40/h, Junior $20/h).', 'មិនទាន់មានកម្រិតអត្រា។')}</p>}
        {(q.data?.rates ?? []).map((r) => (
          <div key={r.id} className={cx('flex flex-wrap items-center gap-3 rounded-2xl border bg-white p-4', r.active ? 'border-slate-200' : 'border-slate-100 opacity-60')}>
            <div className="min-w-0 flex-1">
              <div className="font-bold text-slate-900">
                {km && r.nameKm ? r.nameKm : r.name} · <span className="font-code-mono">{money(r.hourlyRate)}/h</span>
              </div>
              <div className="text-xs text-slate-500">{r.workers.length ? r.workers.join(', ') : t('No one assigned yet', 'មិនទាន់មានអ្នក')}</div>
            </div>
            <button type="button" onClick={() => setEdit(r)} className={btnSecondary}>
              {t('Edit', 'កែ')}
            </button>
          </div>
        ))}
      </div>
      {edit && (
        <div className="space-y-2.5 rounded-2xl border border-slate-200 bg-white p-4 text-xs">
          <h3 className="text-sm font-bold text-slate-900">{edit.id ? t('Edit rate level', 'កែកម្រិតអត្រា') : t('New rate level', 'កម្រិតអត្រាថ្មី')}</h3>
          <input className={inputCls} placeholder={t('Name (e.g. Senior technician)', 'ឈ្មោះ')} value={edit.name ?? ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
          <input className={inputCls} placeholder={t('Name in Khmer', 'ឈ្មោះខ្មែរ')} value={edit.nameKm ?? ''} onChange={(e) => setEdit({ ...edit, nameKm: e.target.value })} />
          <input className={inputCls} inputMode="decimal" placeholder={t('Hourly rate ($)', 'តម្លៃក្នុង ១ ម៉ោង ($)')} value={edit.hourlyRate ?? ''} onChange={(e) => setEdit({ ...edit, hourlyRate: e.target.value.replace(/[^0-9.]/g, '') as unknown as number })} />
          <div className="font-semibold text-slate-600">{t('Who bills at this rate', 'អ្នកណាគិតថ្លៃតាមអត្រានេះ')}</div>
          <div className="max-h-48 space-y-1 overflow-y-auto rounded-lg bg-slate-50 p-2">
            {people.length === 0 && <p className="text-slate-400">{t('No employees or vendors yet.', 'មិនទាន់មានបុគ្គលិក ឬអ្នកផ្គត់ផ្គង់។')}</p>}
            {people.map((p) => (
              <label key={p} className="flex items-center gap-2">
                <input type="checkbox" checked={(edit.workers ?? []).includes(p)} onChange={(e) => setEdit({ ...edit, workers: e.target.checked ? [...(edit.workers ?? []), p] : (edit.workers ?? []).filter((x) => x !== p) })} />
                {p}
              </label>
            ))}
          </div>
          {edit.id && (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={edit.active !== false} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} /> {t('In use', 'កំពុងប្រើ')}
            </label>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setEdit(null)} className={btnSecondary}>
              {t('Cancel', 'បោះបង់')}
            </button>
            <button type="button" disabled={!edit.name?.trim() || save.isPending} onClick={() => save.mutate(edit)} className={btnPrimary}>
              {t('Save', 'រក្សាទុក')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ───────────────────────── Customer & Vendor Profile Lists ─────────────────────────

const LISTS: { key: ProfileItem['listType']; en: string; km: string; hint: string; hintKm: string }[] = [
  { key: 'CUSTOMER_TYPE', en: 'Customer types', km: 'ប្រភេទអតិថិជន', hint: 'Used by customers and price levels (e.g. Wholesale −10%).', hintKm: 'ប្រើសម្រាប់អតិថិជន និងកម្រិតតម្លៃ។' },
  { key: 'VENDOR_TYPE', en: 'Vendor types', km: 'ប្រភេទអ្នកផ្គត់ផ្គង់', hint: 'Group suppliers for reports and the vendor list.', hintKm: 'ដាក់ក្រុមអ្នកផ្គត់ផ្គង់។' },
  { key: 'PAYMENT_TERM', en: 'Payment terms', km: 'លក្ខខណ្ឌបង់ប្រាក់', hint: 'Days until an invoice or bill is due (Net 30 = 30 days).', hintKm: 'ចំនួនថ្ងៃរហូតដល់ថ្ងៃត្រូវបង់។' },
  { key: 'SHIP_VIA', en: 'Ship via', km: 'វិធីដឹកជញ្ជូន', hint: 'How goods reach the customer.', hintKm: 'របៀបដឹកទំនិញទៅអតិថិជន។' },
];

export function ProfileListsSection() {
  const { km, t } = useI18n();
  const qc = useQueryClient();
  const [listType, setListType] = useState<ProfileItem['listType']>('CUSTOMER_TYPE');
  const q = useProfileList(listType);
  const [draft, setDraft] = useState<{ id?: string; name: string; nameKm: string; days: string } | null>(null);
  const meta = LISTS.find((l) => l.key === listType)!;
  const save = useMutation({
    mutationFn: (b: { id?: string; name: string; nameKm?: string | null; days?: number | null; isDefault?: boolean; active?: boolean }) => api(`/lists/profiles/${listType}`, { method: 'POST', body: b }),
    onSuccess: () => (setDraft(null), qc.invalidateQueries({ queryKey: ['lists'] })),
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1.5">
        {LISTS.map((l) => (
          <button key={l.key} type="button" onClick={() => (setListType(l.key), setDraft(null))} className={cx('rounded-full px-3.5 py-1.5 text-[13px] font-bold', listType === l.key ? 'bg-slate-800 text-white' : 'bg-white text-slate-600 ring-1 ring-slate-200')}>
            {km ? l.km : l.en}
          </button>
        ))}
      </div>
      <p className="text-xs text-slate-500">{t(meta.hint, meta.hintKm)}</p>
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-slate-50 text-[11px] uppercase text-slate-500">
            <tr>
              <th className="px-3 py-2">{t('Name', 'ឈ្មោះ')}</th>
              <th className="px-3 py-2">{t('Khmer', 'ខ្មែរ')}</th>
              {listType === 'PAYMENT_TERM' && <th className="px-3 py-2">{t('Days', 'ថ្ងៃ')}</th>}
              <th className="px-3 py-2">{t('Code', 'កូដ')}</th>
              <th className="px-3 py-2">{t('Default', 'លំនាំដើម')}</th>
              <th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {(q.data ?? []).map((x) => (
              <tr key={x.id} className={cx(!x.active && 'text-slate-400')}>
                <td className="px-3 py-2 font-semibold">{x.name}</td>
                <td className="px-3 py-2">{x.nameKm ?? ''}</td>
                {listType === 'PAYMENT_TERM' && <td className="px-3 py-2 font-code-mono">{x.days ?? 0}</td>}
                <td className="px-3 py-2 font-code-mono text-xs text-slate-500">{x.code}</td>
                <td className="px-3 py-2">
                  {x.isDefault ? (
                    <Icon name="check_circle" className="text-[18px] text-emerald-600" />
                  ) : (
                    x.active && (
                      <button type="button" onClick={() => save.mutate({ id: x.id, name: x.name, nameKm: x.nameKm, days: x.days, isDefault: true })} className="text-xs font-bold text-slate-500 hover:underline">
                        {t('Make default', 'ធ្វើជាលំនាំដើម')}
                      </button>
                    )
                  )}
                </td>
                <td className="whitespace-nowrap px-3 py-2 text-right">
                  <button type="button" onClick={() => setDraft({ id: x.id, name: x.name, nameKm: x.nameKm ?? '', days: String(x.days ?? '') })} className="mr-3 text-xs font-bold text-slate-700 hover:underline">
                    {t('Edit', 'កែ')}
                  </button>
                  <button type="button" onClick={() => save.mutate({ id: x.id, name: x.name, nameKm: x.nameKm, days: x.days, active: !x.active })} className="text-xs font-bold text-slate-500 hover:underline">
                    {x.active ? t('Switch off', 'បិទ') : t('Switch on', 'បើក')}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {draft ? (
        <div className="flex flex-wrap items-end gap-2 rounded-2xl border border-slate-200 bg-white p-3 text-xs">
          <label className="font-semibold text-slate-600">
            {t('Name', 'ឈ្មោះ')}
            <input className={cx(inputCls, 'mt-1 w-48')} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
          </label>
          <label className="font-semibold text-slate-600">
            {t('Khmer', 'ខ្មែរ')}
            <input className={cx(inputCls, 'mt-1 w-48')} value={draft.nameKm} onChange={(e) => setDraft({ ...draft, nameKm: e.target.value })} />
          </label>
          {listType === 'PAYMENT_TERM' && (
            <label className="font-semibold text-slate-600">
              {t('Days', 'ថ្ងៃ')}
              <input className={cx(inputCls, 'mt-1 w-20')} inputMode="numeric" value={draft.days} onChange={(e) => setDraft({ ...draft, days: e.target.value.replace(/\D/g, '') })} />
            </label>
          )}
          <button type="button" disabled={!draft.name.trim() || save.isPending} onClick={() => save.mutate({ id: draft.id, name: draft.name, nameKm: draft.nameKm || null, days: listType === 'PAYMENT_TERM' ? Number(draft.days || 0) : null })} className={btnPrimary}>
            {t('Save', 'រក្សាទុក')}
          </button>
          <button type="button" onClick={() => setDraft(null)} className={btnSecondary}>
            {t('Cancel', 'បោះបង់')}
          </button>
        </div>
      ) : (
        <button type="button" onClick={() => setDraft({ name: '', nameKm: '', days: '' })} className={btnSecondary}>
          + {t('Add to this list', 'បន្ថែមក្នុងបញ្ជីនេះ')}
        </button>
      )}
      <p className="text-[11px] text-slate-500">{t('Only admins can change these lists. A switched-off entry stays on the records that already use it.', 'មានតែអ្នកគ្រប់គ្រងទេដែលអាចកែបញ្ជីទាំងនេះ។')}</p>
    </div>
  );
}
