import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Icon, Modal } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany } from '@/stores';
import { btnPrimary, btnSecondary, inputCls, money, useAccounts } from './listsShared';

interface Line {
  accountCode: string;
  debit: number;
  credit: number;
  description?: string | null;
}
interface Memorized {
  id: string;
  name: string;
  groupName: string | null;
  description: string | null;
  lines: Line[];
  frequency: 'WEEKLY' | 'MONTHLY' | 'QUARTERLY' | 'YEARLY';
  nextDate: string;
  remaining: number | null;
  mode: 'AUTOMATIC' | 'REMIND' | 'NEVER';
  active: boolean;
  lastPostedAt: string | null;
  lastError: string | null;
  due: boolean;
  amount: number;
}
interface RecurringBill {
  id: string;
  billNumber: string;
  supplierName: string;
  totalAmount: number;
  recurringFreq: string | null;
}
interface RecentEntry {
  id: string;
  entryNumber: string;
  entryDate: string;
  description: string;
  sourceType: string;
}

const FREQ: Record<Memorized['frequency'], [string, string]> = {
  WEEKLY: ['Every week', 'រៀងរាល់សប្តាហ៍'],
  MONTHLY: ['Every month', 'រៀងរាល់ខែ'],
  QUARTERLY: ['Every 3 months', 'រៀងរាល់ ៣ ខែ'],
  YEARLY: ['Every year', 'រៀងរាល់ឆ្នាំ'],
};
const MODE: Record<Memorized['mode'], [string, string]> = {
  AUTOMATIC: ['Post automatically', 'កត់ត្រាដោយស្វ័យប្រវត្តិ'],
  REMIND: ['Remind me', 'រំលឹកខ្ញុំ'],
  NEVER: ['Only when I enter it', 'តែពេលខ្ញុំបញ្ចូល'],
};

export function MemorizedSection() {
  const { t } = useI18n();
  const company = useActiveCompany();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['lists', 'memorized', company?.id],
    queryFn: () => api<{ items: Memorized[]; recurringBills: RecurringBill[]; recentEntries: RecentEntry[] }>('/lists/memorized'),
    enabled: Boolean(company?.id),
  });
  const [creating, setCreating] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ['lists'] });
  const enter = useMutation({
    mutationFn: (id: string) => api<{ entryNumber: string; date: string }>(`/lists/memorized/${id}/enter`, { method: 'POST' }),
    onSuccess: (r) => (toast.success(t(`Entered ${r.entryNumber} (${r.date})`, `បានបញ្ចូល ${r.entryNumber} (${r.date})`)), refresh()),
    onError: (e) => (toast.error(errorMessage(e)), refresh()),
  });
  const patch = useMutation({
    mutationFn: (b: { id: string; active?: boolean; mode?: string }) => api(`/lists/memorized/${b.id}`, { method: 'PATCH', body: b }),
    onSuccess: refresh,
    onError: (e) => toast.error(errorMessage(e)),
  });
  const items = q.data?.items ?? [];
  const groups = useMemo(() => {
    const m = new Map<string, Memorized[]>();
    for (const it of items) m.set(it.groupName || t('No group', 'គ្មានក្រុម'), [...(m.get(it.groupName || t('No group', 'គ្មានក្រុម')) ?? []), it]);
    return [...m.entries()];
  }, [items, t]);
  const due = items.filter((i) => i.due && i.mode !== 'AUTOMATIC');

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-xs text-slate-500">
          {t(
            'Entries you make again and again (monthly rent, accruals, loan interest…). Memorize one once: AutoBooks posts it on its date, or reminds you so you can check it first.',
            'ការកត់ត្រាដែលកើតឡើងដដែលៗ (ថ្លៃជួលប្រចាំខែ ការកត់ត្រាបង្គរ…)។ ចងចាំម្តង៖ AutoBooks កត់ត្រាតាមថ្ងៃ ឬរំលឹកបង។',
          )}
        </p>
        <button type="button" onClick={() => setCreating(true)} className={btnPrimary}>
          <Icon name="add" className="text-[17px]" /> {t('Memorize a transaction', 'ចងចាំប្រតិបត្តិការ')}
        </button>
      </div>
      {due.length > 0 && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          <b>{t(`${due.length} due to enter`, `${due.length} ដល់ពេលបញ្ចូល`)}</b>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {due.map((d) => (
              <button key={d.id} type="button" disabled={enter.isPending} onClick={() => enter.mutate(d.id)} className="rounded-lg bg-white px-2.5 py-1.5 text-xs font-bold text-amber-900 ring-1 ring-amber-300 hover:bg-amber-100">
                {t('Enter', 'បញ្ចូល')} {d.name} · {money(d.amount)}
              </button>
            ))}
          </div>
        </div>
      )}
      {groups.length === 0 && !q.isLoading && <p className="rounded-2xl bg-white py-10 text-center text-sm text-slate-400 ring-1 ring-slate-200">{t('Nothing memorized yet.', 'មិនទាន់មានអ្វីចងចាំ។')}</p>}
      {groups.map(([group, list]) => (
        <div key={group} className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
          <div className="bg-slate-50 px-4 py-2 text-xs font-bold uppercase text-slate-500">{group}</div>
          <table className="w-full text-left text-sm">
            <tbody className="divide-y divide-slate-100">
              {list.map((m) => (
                <tr key={m.id} className={cx(!m.active && 'text-slate-400')}>
                  <td className="px-4 py-2.5">
                    <div className="font-semibold text-slate-900">{m.name}</div>
                    <div className="text-[11px] text-slate-500">
                      {t(FREQ[m.frequency][0], FREQ[m.frequency][1])} · {t('next', 'បន្ទាប់')} {m.nextDate.slice(0, 10)}
                      {m.remaining !== null ? ` · ${t(`${m.remaining} left`, `នៅសល់ ${m.remaining}`)}` : ''}
                    </div>
                    {m.lastError && <div className="text-[11px] text-rose-700">{m.lastError}</div>}
                  </td>
                  <td className="px-3 py-2.5 text-right font-code-mono">{money(m.amount)}</td>
                  <td className="px-3 py-2.5">
                    <select value={m.mode} onChange={(e) => patch.mutate({ id: m.id, mode: e.target.value })} className="rounded-lg border border-slate-300 px-2 py-1 text-xs">
                      {(Object.keys(MODE) as Memorized['mode'][]).map((k) => (
                        <option key={k} value={k}>
                          {t(MODE[k][0], MODE[k][1])}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-right">
                    <button type="button" disabled={!m.active || enter.isPending} onClick={() => enter.mutate(m.id)} className="mr-2 text-xs font-bold text-slate-800 hover:underline disabled:opacity-40">
                      {t('Enter now', 'បញ្ចូលឥឡូវ')}
                    </button>
                    <button type="button" onClick={() => patch.mutate({ id: m.id, active: !m.active })} className="text-xs font-bold text-slate-500 hover:underline">
                      {m.active ? t('Pause', 'ផ្អាក') : t('Resume', 'បន្ត')}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
      {(q.data?.recurringBills.length ?? 0) > 0 && (
        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900">{t('Recurring bills', 'វិក្កយបត្រទិញដដែលៗ')}</h3>
            <Link to="/app/vendors/tracker" className="text-xs font-bold text-slate-600 hover:underline">
              {t('Managed in Vendors → Bill Tracker', 'គ្រប់គ្រងនៅ អ្នកផ្គត់ផ្គង់ → Bill Tracker')}
            </Link>
          </div>
          <ul className="divide-y divide-slate-100 text-sm">
            {q.data!.recurringBills.map((b) => (
              <li key={b.id} className="flex justify-between py-1.5">
                <span>
                  {b.billNumber} · {b.supplierName} <span className="text-xs text-slate-500">({b.recurringFreq ?? 'MONTHLY'})</span>
                </span>
                <span className="font-code-mono">{money(b.totalAmount)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {creating && <CreateModal recent={q.data?.recentEntries ?? []} onClose={() => setCreating(false)} onSaved={refresh} />}
    </div>
  );
}

function CreateModal({ recent, onClose, onSaved }: { recent: RecentEntry[]; onClose: () => void; onSaved: () => void }) {
  const { km, t } = useI18n();
  const accounts = useAccounts();
  const [source, setSource] = useState<'copy' | 'lines'>(recent.length ? 'copy' : 'lines');
  const [fromId, setFromId] = useState(recent[0]?.id ?? '');
  const [name, setName] = useState('');
  const [group, setGroup] = useState('Month-end JEs');
  const [frequency, setFrequency] = useState<Memorized['frequency']>('MONTHLY');
  const firstOfNext = () => {
    const d = new Date();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + 1);
    return d.toISOString().slice(0, 10);
  };
  const [nextDate, setNextDate] = useState(firstOfNext());
  const [mode, setMode] = useState<Memorized['mode']>('REMIND');
  const [remaining, setRemaining] = useState('');
  const [lines, setLines] = useState<{ accountCode: string; debit: string; credit: string }[]>([
    { accountCode: '', debit: '', credit: '' },
    { accountCode: '', debit: '', credit: '' },
  ]);
  const dr = lines.reduce((s, l) => s + (Number(l.debit) || 0), 0);
  const cr = lines.reduce((s, l) => s + (Number(l.credit) || 0), 0);
  const balanced = Math.abs(dr - cr) < 0.005 && dr > 0;
  const save = useMutation({
    mutationFn: () =>
      api('/lists/memorized', {
        method: 'POST',
        body: {
          name: name.trim(),
          groupName: group.trim() || null,
          frequency,
          nextDate,
          mode,
          remaining: remaining ? Number(remaining) : null,
          ...(source === 'copy' ? { fromJournalEntryId: fromId } : { lines: lines.filter((l) => l.accountCode).map((l) => ({ accountCode: l.accountCode, debit: Number(l.debit) || 0, credit: Number(l.credit) || 0 })) }),
        },
      }),
    onSuccess: () => (toast.success(t('Memorized', 'បានចងចាំ')), onSaved(), onClose()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Modal open onClose={onClose} title={t('Memorize a transaction', 'ចងចាំប្រតិបត្តិការ')}>
      <div className="space-y-3 text-xs">
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="font-semibold text-slate-600">
            {t('Name *', 'ឈ្មោះ *')}
            <input className={cx(inputCls, 'mt-1')} value={name} onChange={(e) => setName(e.target.value)} placeholder={t('e.g. Office rent', 'ឧ. ថ្លៃជួលការិយាល័យ')} />
          </label>
          <label className="font-semibold text-slate-600">
            {t('Group', 'ក្រុម')}
            <input className={cx(inputCls, 'mt-1')} value={group} onChange={(e) => setGroup(e.target.value)} />
          </label>
        </div>
        <div className="flex gap-1.5">
          {recent.length > 0 && (
            <button type="button" onClick={() => setSource('copy')} className={cx('rounded-lg px-3 py-1.5 font-bold', source === 'copy' ? 'bg-slate-800 text-white' : 'bg-slate-100 text-slate-600')}>
              {t('Copy an existing entry', 'ចម្លងពីការកត់ត្រាដែលមាន')}
            </button>
          )}
          <button type="button" onClick={() => setSource('lines')} className={cx('rounded-lg px-3 py-1.5 font-bold', source === 'lines' ? 'bg-slate-800 text-white' : 'bg-slate-100 text-slate-600')}>
            {t('Type the lines', 'វាយបន្ទាត់')}
          </button>
        </div>
        {source === 'copy' ? (
          <select className={inputCls} value={fromId} onChange={(e) => setFromId(e.target.value)}>
            {recent.map((r) => (
              <option key={r.id} value={r.id}>
                {r.entryNumber} · {r.entryDate.slice(0, 10)} · {r.description.slice(0, 60)}
              </option>
            ))}
          </select>
        ) : (
          <div className="space-y-1.5">
            {lines.map((l, i) => (
              <div key={i} className="grid grid-cols-[1fr_90px_90px] gap-1.5">
                <select className={inputCls} value={l.accountCode} onChange={(e) => setLines((p) => p.map((x, j) => (j === i ? { ...x, accountCode: e.target.value } : x)))}>
                  <option value="">{t('Account…', 'គណនី…')}</option>
                  {(accounts.data ?? []).map((a) => (
                    <option key={a.code} value={a.code}>
                      {a.code} {km && a.nameKm ? a.nameKm : a.name}
                    </option>
                  ))}
                </select>
                <input className={inputCls} inputMode="decimal" placeholder={t('Debit', 'ឥណពន្ធ')} value={l.debit} onChange={(e) => setLines((p) => p.map((x, j) => (j === i ? { ...x, debit: e.target.value.replace(/[^0-9.]/g, ''), credit: '' } : x)))} />
                <input className={inputCls} inputMode="decimal" placeholder={t('Credit', 'ឥណទាន')} value={l.credit} onChange={(e) => setLines((p) => p.map((x, j) => (j === i ? { ...x, credit: e.target.value.replace(/[^0-9.]/g, ''), debit: '' } : x)))} />
              </div>
            ))}
            <div className="flex items-center justify-between">
              <button type="button" onClick={() => setLines((p) => [...p, { accountCode: '', debit: '', credit: '' }])} className="font-bold text-slate-600 hover:underline">
                + {t('Line', 'បន្ទាត់')}
              </button>
              <span className={cx('font-code-mono font-bold', balanced ? 'text-emerald-700' : 'text-rose-700')}>
                Dr {money(dr)} · Cr {money(cr)}
              </span>
            </div>
          </div>
        )}
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="font-semibold text-slate-600">
            {t('How often', 'ញឹកញាប់')}
            <select className={cx(inputCls, 'mt-1')} value={frequency} onChange={(e) => setFrequency(e.target.value as Memorized['frequency'])}>
              {(Object.keys(FREQ) as Memorized['frequency'][]).map((k) => (
                <option key={k} value={k}>
                  {t(FREQ[k][0], FREQ[k][1])}
                </option>
              ))}
            </select>
          </label>
          <label className="font-semibold text-slate-600">
            {t('Next date', 'ថ្ងៃបន្ទាប់')}
            <input type="date" className={cx(inputCls, 'mt-1')} value={nextDate} onChange={(e) => setNextDate(e.target.value)} />
          </label>
          <label className="font-semibold text-slate-600">
            {t('When it is due', 'ពេលដល់ថ្ងៃ')}
            <select className={cx(inputCls, 'mt-1')} value={mode} onChange={(e) => setMode(e.target.value as Memorized['mode'])}>
              {(Object.keys(MODE) as Memorized['mode'][]).map((k) => (
                <option key={k} value={k}>
                  {t(MODE[k][0], MODE[k][1])}
                </option>
              ))}
            </select>
          </label>
          <label className="font-semibold text-slate-600">
            {t('How many times (empty = no end)', 'ប៉ុន្មានដង (ទទេ = គ្មានកំណត់)')}
            <input className={cx(inputCls, 'mt-1')} inputMode="numeric" value={remaining} onChange={(e) => setRemaining(e.target.value.replace(/\D/g, ''))} />
          </label>
        </div>
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" onClick={onClose} className={btnSecondary}>
          {t('Cancel', 'បោះបង់')}
        </button>
        <button type="button" disabled={!name.trim() || save.isPending || (source === 'lines' ? !balanced : !fromId)} onClick={() => save.mutate()} className={btnPrimary}>
          {t('Memorize', 'ចងចាំ')}
        </button>
      </div>
    </Modal>
  );
}
