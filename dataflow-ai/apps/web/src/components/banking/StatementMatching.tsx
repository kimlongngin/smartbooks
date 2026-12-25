import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Icon } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { toast } from '@/stores';

/**
 * Banking → Bank Feeds: upload the statement file the bank gives (Excel or CSV, as exported), check what was read,
 * import it, then confirm the matches AutoBooks suggests with the books instead of ticking line by line.
 */

type Field = 'date' | 'description' | 'reference' | 'moneyIn' | 'moneyOut' | 'amount' | 'balance';
interface Line {
  txDate: string;
  description: string;
  reference: string | null;
  amount: number;
  balance: number | null;
}
interface Preview {
  headings: string[];
  mapping: Partial<Record<Field, number>>;
  headerRow: number;
  recognised: boolean;
  lines: Line[];
  skipped: number;
  summary: { count: number; from: string | null; to: string | null; moneyIn: number; moneyOut: number; endingBalance: number | null };
}
interface Entry {
  id: string;
  txDate: string;
  description: string;
  reference: string | null;
  amount: number;
  txType: string;
  payeeName: string | null;
}
interface Suggestion {
  feedId: string;
  bookIds: string[];
  rule: 'REFERENCE' | 'AMOUNT_DATE' | 'GROUPED' | 'WITH_FEE';
  confidence: 'HIGH' | 'MEDIUM';
  fee: number;
  reason: string;
  books: Entry[];
}
interface Matches {
  suggestions: Suggestion[];
  feedLines: (Entry & { guess: { code: string; label: string } | null })[];
  candidates: Entry[];
}
export interface AccountOption {
  id: string;
  name: string;
  currency: string;
}
export interface CoaChoice {
  code: string;
  name: string;
  nameKm: string | null;
  accountType: string;
  subType: string;
}

const money = (n: number, currency = 'USD') => {
  const abs = Math.abs(Number(n) || 0);
  const s = currency === 'KHR' ? `៛${Math.round(abs).toLocaleString('en-US')}` : `$${abs.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return n < 0 ? `-${s}` : s;
};
const FIELDS: { key: Field; en: string; km: string }[] = [
  { key: 'date', en: 'Date', km: 'កាលបរិច្ឆេទ' },
  { key: 'description', en: 'Description', km: 'ការពិពណ៌នា' },
  { key: 'reference', en: 'Reference', km: 'លេខយោង' },
  { key: 'moneyIn', en: 'Money in (credit)', km: 'ប្រាក់ចូល' },
  { key: 'moneyOut', en: 'Money out (debit)', km: 'ប្រាក់ចេញ' },
  { key: 'amount', en: 'Amount (+/−)', km: 'ចំនួន (+/−)' },
  { key: 'balance', en: 'Balance', km: 'សមតុល្យ' },
];

export function StatementImport({ accounts, accountId, setAccountId, km, onImported }: { accounts: AccountOption[]; accountId: string; setAccountId: (id: string) => void; km: boolean; onImported: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [mapping, setMapping] = useState<Partial<Record<Field, number>>>({});
  const account = accounts.find((a) => a.id === accountId);

  const read = useMutation({
    mutationFn: async (custom?: Partial<Record<Field, number>>) => {
      if (!file) throw new Error(km ? 'សូមជ្រើសឯកសារ' : 'Choose the statement file');
      const form = new FormData();
      if (custom) form.append('mapping', JSON.stringify(custom));
      form.append('file', file);
      return api<Preview>('/banking/feeds/preview', { method: 'POST', form });
    },
    onSuccess: (p) => {
      setPreview(p);
      setMapping(p.mapping);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const save = useMutation({
    mutationFn: async () => {
      const lines = preview?.lines ?? [];
      let imported = 0;
      let skipped = 0;
      for (let i = 0; i < lines.length; i += 1000) {
        const r = await api<{ imported: number; skippedDuplicates: number }>('/banking/feeds/import', { method: 'POST', body: { bankAccountId: accountId, lines: lines.slice(i, i + 1000) } });
        imported += r.imported;
        skipped += r.skippedDuplicates;
      }
      return { imported, skipped };
    },
    onSuccess: (r) => {
      toast.success(km ? `បាននាំចូល ${r.imported} បន្ទាត់ (រំលងស្ទួន ${r.skipped})` : `Imported ${r.imported} lines (${r.skipped} already there)`);
      setPreview(null);
      setFile(null);
      onImported();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div>
        <h2 className="text-base font-bold text-slate-900">{km ? 'ជំហាន ១ · ផ្ទុករបាយការណ៍ធនាគារ' : 'Step 1 · Upload the bank statement'}</h2>
        <p className="text-xs text-slate-500">
          {km
            ? 'ទាញយករបាយការណ៍ពី ABA, ACLEDA, Wing… ជា Excel ឬ CSV ហើយផ្ទុកវាដូចដែលវាមាន។ AutoBooks ស្វែងរកជួរឈរខ្លួនឯង ហើយមិនរក្សាទុកអ្វីទាំងអស់ រហូតដល់បងចុចនាំចូល។'
            : 'Download the statement from ABA, ACLEDA, Wing… as Excel or CSV and upload it as it is. AutoBooks finds the columns itself, and nothing is saved until you press Import.'}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <select value={accountId} onChange={(e) => setAccountId(e.target.value)} className="rounded-xl border border-slate-300 px-3 py-2 text-sm font-semibold">
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name} ({a.currency})
            </option>
          ))}
        </select>
        <input
          // A new key after an import empties the file box (the browser keeps the old name otherwise).
          key={file ? 'chosen' : 'empty'}
          type="file"
          accept=".xlsx,.xls,.csv"
          onChange={(e) => {
            setFile(e.target.files?.[0] ?? null);
            setPreview(null);
          }}
          className="text-sm"
        />
        <button type="button" disabled={!file || read.isPending} onClick={() => read.mutate(undefined)} className="rounded-xl bg-indigo-600 px-4 py-2 text-sm font-bold text-white hover:bg-indigo-700 disabled:opacity-50">
          {read.isPending ? '…' : km ? 'អានឯកសារ' : 'Read the file'}
        </button>
      </div>

      {preview && (
        <div className="space-y-3">
          {!preview.recognised && (
            <p className="rounded-xl bg-amber-50 p-3 text-xs text-amber-900 ring-1 ring-amber-200">
              {km ? 'រកមិនឃើញជួរឈរកាលបរិច្ឆេទ និងទឹកប្រាក់ទេ។ សូមជ្រើសខាងក្រោម ហើយចុច “អានឡើងវិញ”។' : 'The date and money columns were not recognised. Choose them below, then press “Read again”.'}
            </p>
          )}
          <div className="grid gap-2 rounded-xl bg-slate-50 p-3 sm:grid-cols-3 lg:grid-cols-4">
            {FIELDS.map((f) => (
              <label key={f.key} className="text-[11px] font-semibold text-slate-600">
                {km ? f.km : f.en}
                <select
                  value={mapping[f.key] ?? ''}
                  onChange={(e) => setMapping((m) => ({ ...m, [f.key]: e.target.value === '' ? undefined : Number(e.target.value) }))}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-xs font-normal"
                >
                  <option value="">—</option>
                  {preview.headings.map((h, i) => (
                    <option key={i} value={i}>
                      {h}
                    </option>
                  ))}
                </select>
              </label>
            ))}
            <div className="flex items-end">
              <button
                type="button"
                disabled={read.isPending}
                onClick={() => read.mutate(Object.fromEntries(Object.entries(mapping).filter(([, v]) => v !== undefined)) as Partial<Record<Field, number>>)}
                className="w-full rounded-lg bg-white px-3 py-1.5 text-xs font-bold text-indigo-700 ring-1 ring-indigo-200 hover:bg-indigo-50"
              >
                {km ? 'អានឡើងវិញ' : 'Read again'}
              </button>
            </div>
          </div>
          {preview.lines.length > 0 && (
            <>
              <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                <Stat label={km ? 'បន្ទាត់' : 'Lines'} value={String(preview.summary.count)} />
                <Stat label={km ? 'រយៈពេល' : 'Period'} value={`${preview.summary.from ?? '—'} → ${preview.summary.to ?? '—'}`} />
                <Stat label={km ? 'ប្រាក់ចូល / ចេញ' : 'Money in / out'} value={`${money(preview.summary.moneyIn, account?.currency)} / ${money(preview.summary.moneyOut, account?.currency)}`} />
                <Stat label={km ? 'សមតុល្យចុងក្រោយ' : 'Ending balance'} value={preview.summary.endingBalance === null ? '—' : money(preview.summary.endingBalance, account?.currency)} />
              </div>
              <div className="max-h-64 overflow-y-auto rounded-xl border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 text-[10px] uppercase text-slate-500">
                    <tr>
                      <th className="px-2 py-1.5">{km ? 'ថ្ងៃ' : 'Date'}</th>
                      <th className="px-2 py-1.5">{km ? 'ការពិពណ៌នា' : 'Description'}</th>
                      <th className="px-2 py-1.5">{km ? 'លេខយោង' : 'Reference'}</th>
                      <th className="px-2 py-1.5 text-right">{km ? 'ទឹកប្រាក់' : 'Amount'}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {preview.lines.slice(0, 50).map((l, i) => (
                      <tr key={i}>
                        <td className="whitespace-nowrap px-2 py-1.5 text-slate-600">{l.txDate}</td>
                        <td className="px-2 py-1.5 text-slate-800">{l.description}</td>
                        <td className="px-2 py-1.5 font-code-mono text-slate-500">{l.reference ?? ''}</td>
                        <td className={cx('px-2 py-1.5 text-right font-code-mono font-semibold', l.amount < 0 ? 'text-rose-600' : 'text-emerald-600')}>{money(l.amount, account?.currency)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {preview.skipped > 0 && (
                <p className="text-[11px] text-slate-500">
                  {km ? `រំលង ${preview.skipped} ជួរ (ចំណងជើង សមតុល្យដើម/ចុង សរុប)` : `${preview.skipped} rows skipped (titles, opening/closing balance, totals).`}
                </p>
              )}
              <button type="button" disabled={save.isPending || !accountId} onClick={() => save.mutate()} className="rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-emerald-700 disabled:opacity-50">
                {save.isPending ? '…' : km ? `នាំចូល ${preview.lines.length} បន្ទាត់ទៅ ${account?.name ?? ''}` : `Import ${preview.lines.length} lines into ${account?.name ?? ''}`}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-slate-50 px-3 py-2 ring-1 ring-slate-200">
      <div className="text-[10px] font-semibold uppercase text-slate-500">{label}</div>
      <div className="font-code-mono text-sm font-bold text-slate-900">{value}</div>
    </div>
  );
}

const RULE_TEXT: Record<Suggestion['rule'], { en: string; km: string }> = {
  REFERENCE: { en: 'Same amount and reference', km: 'ទឹកប្រាក់ និងលេខយោងដូចគ្នា' },
  AMOUNT_DATE: { en: 'Same amount, close date', km: 'ទឹកប្រាក់ដូចគ្នា ថ្ងៃជិតគ្នា' },
  GROUPED: { en: 'Several receipts deposited together', km: 'ប្រាក់ទទួលច្រើនដាក់រួមគ្នា' },
  WITH_FEE: { en: 'Deposit less a bank fee', km: 'ប្រាក់ដាក់ដកថ្លៃសេវាធនាគារ' },
};

export function StatementMatches({ accountId, currency, coa, km }: { accountId: string; currency: string; coa: CoaChoice[]; km: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['banking', 'matches', accountId],
    queryFn: () => api<Matches>(`/banking/feeds/matches/${accountId}`),
    enabled: Boolean(accountId),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['banking'] });
  const onError = (e: unknown) => toast.error(errorMessage(e));
  const accept = useMutation({
    mutationFn: (b: { feedId: string; bookIds: string[]; fee?: number; rule?: string }) => api('/banking/feeds/matches/accept', { method: 'POST', body: b }),
    onSuccess: refresh,
    onError,
  });
  const acceptSure = useMutation({
    mutationFn: () => api<{ matched: number }>('/banking/feeds/matches/accept-sure', { method: 'POST', body: { bankAccountId: accountId } }),
    onSuccess: (r) => (toast.success(km ? `បានផ្គូផ្គង ${r.matched} បន្ទាត់` : `${r.matched} lines matched`), refresh()),
    onError,
  });
  const record = useMutation({
    mutationFn: (b: { feedId: string; accountCode: string }) => api(`/banking/feeds/${b.feedId}/record`, { method: 'POST', body: { accountCode: b.accountCode } }),
    onSuccess: () => (toast.success(km ? 'បានកត់ត្រា និងផ្គូផ្គង' : 'Recorded and matched'), refresh()),
    onError,
  });
  const [picking, setPicking] = useState<Record<string, string>>({});
  const [recordTo, setRecordTo] = useState<Record<string, string>>({});

  const bySuggestion = useMemo(() => new Map((q.data?.suggestions ?? []).map((s) => [s.feedId, s])), [q.data]);
  // The other side of a line with no match: expense, income, equity or liability accounts (not cash or bank).
  const recordChoices = useMemo(() => coa.filter((c) => ['EXPENSE', 'REVENUE', 'EQUITY', 'LIABILITY'].includes(c.accountType)), [coa]);
  const lines = q.data?.feedLines ?? [];
  const sure = (q.data?.suggestions ?? []).filter((s) => s.confidence === 'HIGH').length;

  if (!accountId) return null;
  return (
    <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-900">{km ? 'ជំហាន ២ · ផ្គូផ្គងជាមួយសៀវភៅ' : 'Step 2 · Match with your books'}</h2>
          <p className="text-xs text-slate-500">
            {km
              ? 'AutoBooks ស្នើថាបន្ទាត់នីមួយៗជាការបង់ប្រាក់ណាក្នុងសៀវភៅ។ ពិនិត្យ ហើយចុចផ្គូផ្គង។ អ្វីដែលបានផ្គូផ្គង នឹងត្រូវបានធីកឱ្យក្នុង Reconcile។'
              : 'AutoBooks suggests which book entry each statement line is. Check and press Match. Matched entries are ticked for you in Reconcile.'}
          </p>
        </div>
        {sure > 0 && (
          <button type="button" disabled={acceptSure.isPending} onClick={() => acceptSure.mutate()} className="rounded-xl bg-emerald-600 px-4 py-2 text-sm font-bold text-white hover:bg-emerald-700 disabled:opacity-50">
            <Icon name="done_all" className="mr-1 align-[-3px] text-[18px]" />
            {km ? `ផ្គូផ្គងអ្វីដែលប្រាកដ (${sure})` : `Match all sure ones (${sure})`}
          </button>
        )}
      </div>
      {q.isLoading ? (
        <p className="text-sm text-slate-400">…</p>
      ) : lines.length === 0 ? (
        <p className="rounded-xl bg-slate-50 py-6 text-center text-sm text-slate-500">{km ? 'គ្មានបន្ទាត់របាយការណ៍ដែលត្រូវផ្គូផ្គងទេ។' : 'No statement lines waiting to be matched.'}</p>
      ) : (
        <ul className="space-y-2">
          {lines.map((l) => {
            const s = bySuggestion.get(l.id);
            const others = (q.data?.candidates ?? [])
              .filter((c) => Math.sign(c.amount) === Math.sign(l.amount))
              .sort((a, b) => Math.abs(a.amount - l.amount) - Math.abs(b.amount - l.amount) || Math.abs(Date.parse(a.txDate) - Date.parse(l.txDate)) - Math.abs(Date.parse(b.txDate) - Date.parse(l.txDate)))
              .slice(0, 25);
            const chosen = picking[l.id];
            const recordCode = recordTo[l.id] ?? l.guess?.code ?? '';
            return (
              <li key={l.id} className="grid gap-3 rounded-xl border border-slate-200 p-3 lg:grid-cols-2">
                <div>
                  <div className="text-[10px] font-bold uppercase text-slate-400">{km ? 'របាយការណ៍ធនាគារ' : 'Bank statement'}</div>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-sm font-semibold text-slate-800">{l.description}</span>
                    <span className={cx('font-code-mono text-sm font-bold', l.amount < 0 ? 'text-rose-600' : 'text-emerald-600')}>{money(l.amount, currency)}</span>
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {l.txDate}
                    {l.reference ? ` · ${l.reference}` : ''}
                  </div>
                </div>
                <div className="space-y-2">
                  {s ? (
                    <>
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span className={cx('rounded-full px-2 py-0.5 font-bold', s.confidence === 'HIGH' ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800')}>
                          {s.confidence === 'HIGH' ? (km ? 'ប្រាកដ' : 'Sure') : km ? 'ពិនិត្យ' : 'Check'}
                        </span>
                        <span className="text-slate-600">{km ? RULE_TEXT[s.rule].km : RULE_TEXT[s.rule].en}</span>
                      </div>
                      <ul className="space-y-0.5 text-xs">
                        {s.books.map((b) => (
                          <li key={b.id} className="flex justify-between gap-2">
                            <span className="truncate text-slate-700">
                              {b.txDate} · {b.reference ?? b.description}
                            </span>
                            <span className="font-code-mono">{money(b.amount, currency)}</span>
                          </li>
                        ))}
                        {s.fee > 0 && (
                          <li className="flex justify-between gap-2 text-rose-700">
                            <span>{km ? 'ថ្លៃសេវាធនាគារ (នឹងកត់ត្រា)' : 'Bank fee (will be booked)'}</span>
                            <span className="font-code-mono">-{money(s.fee, currency)}</span>
                          </li>
                        )}
                      </ul>
                      <button
                        type="button"
                        disabled={accept.isPending}
                        onClick={() => accept.mutate({ feedId: l.id, bookIds: s.bookIds, fee: s.fee, rule: s.rule })}
                        className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
                      >
                        {km ? 'ផ្គូផ្គង' : 'Match'}
                      </button>
                    </>
                  ) : (
                    <p className="text-[11px] text-slate-500">{km ? 'រកមិនឃើញក្នុងសៀវភៅ។ ជ្រើសការបង់ប្រាក់ ឬកត់ត្រាវា។' : 'Not found in the books. Pick the entry, or record it.'}</p>
                  )}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <select value={chosen ?? ''} onChange={(e) => setPicking((p) => ({ ...p, [l.id]: e.target.value }))} className="max-w-[16rem] rounded-lg border border-slate-300 px-2 py-1 text-xs">
                      <option value="">{km ? 'ជ្រើសការបង់ប្រាក់ផ្សេង…' : 'Pick another entry…'}</option>
                      {others.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.txDate} · {money(c.amount, currency)} · {(c.reference ?? c.description).slice(0, 40)}
                        </option>
                      ))}
                    </select>
                    {chosen && (
                      <button type="button" disabled={accept.isPending} onClick={() => accept.mutate({ feedId: l.id, bookIds: [chosen], rule: 'MANUAL' })} className="rounded-lg bg-white px-2.5 py-1 text-xs font-bold text-indigo-700 ring-1 ring-indigo-200">
                        {km ? 'ផ្គូផ្គងនេះ' : 'Match this'}
                      </button>
                    )}
                  </div>
                  {!s && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <select value={recordCode} onChange={(e) => setRecordTo((p) => ({ ...p, [l.id]: e.target.value }))} className="max-w-[16rem] rounded-lg border border-slate-300 px-2 py-1 text-xs">
                        <option value="">{km ? 'កត់ត្រាទៅគណនី…' : 'Record to account…'}</option>
                        {recordChoices.map((c) => (
                          <option key={c.code} value={c.code}>
                            {c.code} — {km && c.nameKm ? c.nameKm : c.name}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={!recordCode || record.isPending}
                        onClick={() => record.mutate({ feedId: l.id, accountCode: recordCode })}
                        className="rounded-lg bg-slate-800 px-2.5 py-1 text-xs font-bold text-white disabled:opacity-40"
                      >
                        {km ? 'កត់ត្រា' : 'Record'}
                      </button>
                      {l.guess && !recordTo[l.id] && <span className="text-[11px] text-slate-500">{km ? 'ស្នើ៖' : 'Suggested:'} {l.guess.label}</span>}
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
