import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '@/lib/api';
import { toast, useActiveCompany } from '@/stores';

export interface AccountMapItem {
  code: string;
  role: string;
  roleKm: string;
  accountType: string | null;
  mappedTo: string | null;
}
interface MapAccount {
  code: string;
  name: string;
  nameKm: string | null;
  nameZh: string | null;
  accountType: string;
}

export function useAccountMap(enabled = true) {
  const activeCompany = useActiveCompany();
  return useQuery({
    queryKey: ['accounting', 'account-map', activeCompany?.id],
    queryFn: () => api<{ items: AccountMapItem[]; accounts: MapAccount[] }>('/accounting/account-map'),
    enabled,
  });
}

/** Settings: which of the company's own accounts each automatic posting (sale, payment, VAT, payroll, stock…) goes to. */
export function PostingAccountsPanel({ km }: { km: boolean }) {
  const qc = useQueryClient();
  const q = useAccountMap();
  const [draft, setDraft] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!q.data) return;
    setDraft(Object.fromEntries(q.data.items.map((i) => [i.code, i.mappedTo ?? ''])));
  }, [q.data]);

  const builtInCodes = useMemo(() => new Set(q.data?.items.map((i) => i.code) ?? []), [q.data]);
  const dirty = useMemo(() => (q.data?.items ?? []).some((i) => (i.mappedTo ?? '') !== (draft[i.code] ?? '')), [q.data, draft]);

  const save = useMutation({
    mutationFn: () => api('/accounting/account-map', { method: 'PUT', body: { map: Object.fromEntries(Object.entries(draft).map(([k, v]) => [k, v || null])) } }),
    onSuccess: () => {
      toast.success(km ? 'បានរក្សាទុកគណនីសម្រាប់ការកត់ត្រាស្វ័យប្រវត្តិ' : 'Posting accounts saved. New entries will use them.');
      void qc.invalidateQueries({ queryKey: ['accounting'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (!q.data) return null;
  const label = (a: MapAccount) => `${a.code} — ${km && a.nameKm ? a.nameKm : a.name}${a.nameZh ? ` · ${a.nameZh}` : ''}`;

  return (
    <div className="space-y-3 rounded-3xl bg-surface-container-lowest p-5 text-xs shadow-sm ring-1 ring-outline-variant/15 lg:col-span-12">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold">{km ? 'គណនីសម្រាប់ការកត់ត្រាស្វ័យប្រវត្តិ' : 'Posting accounts'}</h3>
        </div>
        <button
          type="button"
          disabled={!dirty || save.isPending}
          onClick={() => save.mutate()}
          className="h-9 rounded-full bg-primary px-5 font-bold text-white disabled:opacity-45"
        >
          {save.isPending ? (km ? 'កំពុងរក្សាទុក…' : 'Saving…') : km ? 'រក្សាទុក' : 'Save'}
        </button>
      </div>
      <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
        {q.data.items.map((i) => {
          const choices = q.data!.accounts.filter((a) => a.accountType === i.accountType && !builtInCodes.has(a.code));
          return (
            <div key={i.code} className="flex items-center gap-3 rounded-2xl bg-surface-container-low/60 px-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="truncate font-bold text-on-surface">{km ? i.roleKm : i.role}</div>
                <div className="font-code-mono text-[10px] text-outline">{i.code}</div>
              </div>
              <select
                value={draft[i.code] ?? ''}
                onChange={(e) => setDraft((d) => ({ ...d, [i.code]: e.target.value }))}
                className="h-8 w-56 max-w-[55%] rounded-lg bg-white px-2"
              >
                <option value="">{km ? `គណនីដើម ${i.code}` : `Built-in ${i.code}`}</option>
                {choices.map((a) => (
                  <option key={a.code} value={a.code}>
                    {label(a)}
                  </option>
                ))}
              </select>
            </div>
          );
        })}
      </div>
    </div>
  );
}
