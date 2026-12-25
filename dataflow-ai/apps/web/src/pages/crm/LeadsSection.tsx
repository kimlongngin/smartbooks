import { VatChoice } from '@/components/commerce/VatChoice';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { EmptyState, ErrorState, Icon, Modal, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx, relativeTime } from '@/lib/format';
import { toast } from '@/stores';
import { LeadInterestEditor, type LeadInterestRowDraft } from '@/components/crm/LeadInterestEditor';
import {
  ActivityList,
  Drawer,
  Field,
  LEAD_STATUS_META,
  LeadStatusChip,
  SOURCE_LABEL,
  areaCls,
  btnGhost,
  btnPrimary,
  btnSecondary,
  cardCls,
  fieldCls,
  money,
  pillInput,
  useCrmMe,
  useLang,
  useT,
  type Activity,
  type Lead,
  type Opportunity,
  type Task,
} from './crmShared';

interface LeadsResponse {
  items: Lead[];
  counts: Record<string, number>;
}
interface LeadDetail {
  lead: Lead;
  activities: Activity[];
  customer: { id: string; name: string } | null;
  opportunity: Opportunity | null;
  tasks: Task[];
  possibleCustomer: { id: string; name: string } | null;
  canReassign: boolean;
}

export function LeadsSection() {
  const t = useT();
  const lang = useLang();
  const me = useCrmMe();
  const [status, setStatus] = useState('NEW,CONTACTED,QUALIFIED');
  const [source, setSource] = useState('');
  const [owner, setOwner] = useState('');
  const [q, setQ] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);

  const leadsQ = useQuery({
    queryKey: ['crm', 'leads', status, source, owner, q],
    queryFn: () => api<LeadsResponse>('/crm/leads', { query: { status: status || undefined, source: source || undefined, ownerUserId: owner || undefined, q: q.trim() || undefined } }),
  });
  const canWrite = me.data?.viewer.canWrite ?? false;
  const counts = leadsQ.data?.counts ?? {};

  return (
    <div className="flex flex-col gap-4">
      <div className={cx(cardCls, 'flex flex-wrap items-center gap-2 p-3')}>
        <div className="inline-flex flex-wrap gap-1 rounded-full bg-slate-100 p-1" role="group" aria-label={t('Status')}>
          {(
            [
              ['NEW,CONTACTED,QUALIFIED', lang === 'km' ? 'កំពុងដំណើរការ' : 'Active'],
              ['NEW', LEAD_STATUS_META.NEW[lang === 'km' ? 'km' : 'label']],
              ['CONTACTED', LEAD_STATUS_META.CONTACTED[lang === 'km' ? 'km' : 'label']],
              ['QUALIFIED', LEAD_STATUS_META.QUALIFIED[lang === 'km' ? 'km' : 'label']],
              ['DISQUALIFIED', LEAD_STATUS_META.DISQUALIFIED[lang === 'km' ? 'km' : 'label']],
              ['', t('All')],
            ] as const
          ).map(([k, label]) => {
            const n = k && !k.includes(',') ? counts[k] : undefined;
            const isAlert = k === 'NEW' && Boolean(n && n > 0);
            return (
              <button
                key={k || 'all'}
                type="button"
                aria-pressed={status === k}
                onClick={() => setStatus(k)}
                className={cx(
                  'inline-flex h-7 items-center gap-1 rounded-full px-3 text-xs font-bold transition',
                  status === k ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-800',
                )}
              >
                {label}
                {n ? (
                  isAlert ? (
                    <span className="inline-flex min-w-[18px] items-center justify-center rounded-full bg-red-600 px-1.5 py-0.5 font-code-mono text-[10.5px] font-bold leading-none text-white">
                      {n > 99 ? '99+' : n}
                    </span>
                  ) : (
                    <span className="text-[10px] text-slate-400">{n}</span>
                  )
                ) : null}
              </button>
            );
          })}
        </div>
        <input aria-label={t('Search')} placeholder={`${t('Search')}…`} value={q} onChange={(e) => setQ(e.target.value)} className={cx(pillInput, 'w-48')} />
        <select aria-label={t('Source')} value={source} onChange={(e) => setSource(e.target.value)} className={pillInput}>
          <option value="">{t('Source')}: {t('All')}</option>
          {(me.data?.constants.leadSources ?? []).map((s) => (
            <option key={s} value={s}>
              {SOURCE_LABEL[s] ?? s}
            </option>
          ))}
        </select>
        {me.data?.viewer.seesAll && (
          <select aria-label={t('Owner')} value={owner} onChange={(e) => setOwner(e.target.value)} className={pillInput}>
            <option value="">{t('Owner')}: {t('All')}</option>
            <option value="unassigned">{t('Unassigned')}</option>
            {me.data.assignable.map((a) => (
              <option key={a.userId} value={a.userId}>
                {a.name}
              </option>
            ))}
          </select>
        )}
        <div className="ml-auto flex gap-2">
          {canWrite && (
            <>
              <button type="button" className={btnSecondary} onClick={() => setImporting(true)}>
                <Icon name="upload_file" className="text-[16px]" /> {t('Import CSV')}
              </button>
              <button type="button" className={btnPrimary} onClick={() => setCreating(true)}>
                <Icon name="person_add" className="text-[16px]" /> {t('New lead')}
              </button>
            </>
          )}
        </div>
      </div>

      <section className={cx(cardCls, 'overflow-hidden')}>
        {leadsQ.isLoading ? (
          <div className="space-y-2 p-5">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-10" />
            ))}
          </div>
        ) : leadsQ.isError ? (
          <ErrorState error={leadsQ.error} onRetry={() => leadsQ.refetch()} />
        ) : !leadsQ.data?.items.length ? (
          <EmptyState icon="person_search" title={lang === 'km' ? 'មិនទាន់មានអតិថិជនសក្តានុពល' : 'No leads here yet'} description="Add a lead, import a CSV, or turn a Sales Inbox conversation into a lead." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-2.5">{t('Name')}</th>
                  <th className="px-4 py-2.5">{t('Source')}</th>
                  <th className="px-4 py-2.5">{t('Interest')}</th>
                  <th className="px-4 py-2.5 text-right">{t('Estimated value')}</th>
                  <th className="px-4 py-2.5">{t('Owner')}</th>
                  <th className="px-4 py-2.5">{t('Status')}</th>
                  <th className="px-4 py-2.5">Created</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {leadsQ.data.items.map((l) => (
                  <tr key={l.id} className="cursor-pointer hover:bg-indigo-50/40" onClick={() => setOpenId(l.id)}>
                    <td className="px-4 py-2.5">
                      <button type="button" className="text-left font-bold text-slate-900 hover:text-indigo-700" onClick={(e) => (e.stopPropagation(), setOpenId(l.id))}>
                        {l.name}
                        {l.nameKm ? <span className="ml-1 font-normal text-slate-500">({l.nameKm})</span> : null}
                      </button>
                      <div className="text-[11px] text-slate-500">{[l.companyName, l.phone, l.email].filter(Boolean).join(' · ')}</div>
                    </td>
                    <td className="px-4 py-2.5">{SOURCE_LABEL[l.source] ?? l.source}</td>
                    <td className="max-w-[240px] px-4 py-2.5 text-slate-600">
                      {l.interestItems && l.interestItems.length > 0 ? (
                        <button
                          type="button"
                          onClick={(e) => (e.stopPropagation(), setOpenId(l.id))}
                          className="inline-flex items-center gap-1.5 rounded-full bg-indigo-50 px-2.5 py-1 text-[11px] font-bold text-indigo-700 hover:bg-indigo-100"
                        >
                          <Icon name="inventory_2" className="text-[13px]" />
                          {l.interestItems.length} {l.interestItems.length === 1 ? 'product' : 'products'} · View Details
                        </button>
                      ) : l.interest ? (
                        <span className="block truncate" title={l.interest}>{l.interest}</span>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right font-semibold">{l.estimatedValue !== null ? money(l.estimatedValue, l.currency) : '—'}</td>
                    <td className="px-4 py-2.5">{l.ownerUserName ?? <span className="text-amber-700">{t('Unassigned')}</span>}</td>
                    <td className="px-4 py-2.5">
                      <div className="flex items-center gap-1">
                        <LeadStatusChip status={l.status} />
                        {l.opportunityId && <Icon name="trending_up" className="text-[14px] text-emerald-600" label="Converted" />}
                        {l.customerId && !l.opportunityId && <Icon name="link" className="text-[14px] text-indigo-500" label="Matched existing customer" />}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-slate-500">{relativeTime(l.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <NewLeadModal open={creating} onClose={() => setCreating(false)} onCreated={(id) => setOpenId(id)} />
      <ImportLeadsModal open={importing} onClose={() => setImporting(false)} />
      <LeadDrawer id={openId} onClose={() => setOpenId(null)} />
    </div>
  );
}

function NewLeadModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (id: string) => void }) {
  const t = useT();
  const me = useCrmMe();
  const qc = useQueryClient();
  const empty = { name: '', nameKm: '', companyName: '', phone: '', email: '', source: 'MANUAL', interest: '', estimatedValue: '', manualEstimate: false, teamId: '', ownerUserId: '', consentMarketing: false };
  const [f, setF] = useState(empty);
  const [interestRows, setInterestRows] = useState<LeadInterestRowDraft[]>([]);
  const [dup, setDup] = useState<{ id: string; name: string; visible: boolean } | null>(null);
  const set = (k: keyof typeof empty, v: string | boolean) => setF((p) => ({ ...p, [k]: v }));
  const calcEst = interestRows.reduce((s, r) => s + (Number(r.quantity) || 0) * (Number(r.estimatedUnitPrice) || 0), 0);
  const m = useMutation({
    mutationFn: (allowDuplicate: boolean) =>
      api<{ lead: Lead; matchedCustomer: { name: string } | null }>('/crm/leads', {
        method: 'POST',
        body: {
          name: f.name,
          nameKm: f.nameKm || null,
          companyName: f.companyName || null,
          phone: f.phone || null,
          email: f.email || null,
          source: f.source,
          interest: f.interest || null,
          interestItems: interestRows.map((r) => ({
            productId: r.productId,
            customDescription: r.customDescription.trim() || null,
            quantity: Number(r.quantity) || 1,
            uomCode: r.uomCode || 'pcs',
            estimatedUnitPrice: Number(r.estimatedUnitPrice) || 0,
            currency: r.currency,
            notes: r.notes.trim() || null,
          })),
          manualEstimate: f.manualEstimate,
          estimatedValue: f.manualEstimate
            ? f.estimatedValue
              ? Number(f.estimatedValue)
              : null
            : interestRows.length > 0
              ? Number(calcEst.toFixed(2))
              : f.estimatedValue
                ? Number(f.estimatedValue)
                : null,
          teamId: f.teamId || null,
          ownerUserId: f.ownerUserId || null,
          consentMarketing: f.consentMarketing,
          allowDuplicate,
        },
      }),
    onSuccess: (r) => {
      toast.success(r.matchedCustomer ? `Lead added — linked to existing customer ${r.matchedCustomer.name}` : 'Lead added');
      qc.invalidateQueries({ queryKey: ['crm'] });
      setF(empty);
      setInterestRows([]);
      setDup(null);
      onClose();
      onCreated(r.lead.id);
    },
    onError: (e: unknown) => {
      const details = (e as { details?: { duplicateOf?: { id: string; name: string; visible: boolean } } }).details;
      if (details?.duplicateOf) setDup(details.duplicateOf);
      else toast.error(errorMessage(e));
    },
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      wide
      title={t('New lead')}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className={btnSecondary} onClick={onClose}>
            {t('Cancel')}
          </button>
          {dup && (
            <button type="button" className={btnSecondary} disabled={m.isPending} onClick={() => m.mutate(true)}>
              Add anyway
            </button>
          )}
          <button type="button" className={btnPrimary} disabled={!f.name.trim() || m.isPending} onClick={() => m.mutate(false)}>
            {t('Save')}
          </button>
        </div>
      }
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label={`${t('Name')} *`}>
          <input className={fieldCls} value={f.name} onChange={(e) => set('name', e.target.value)} />
        </Field>
        <Field label={t('Name (Khmer)')}>
          <input className={fieldCls} value={f.nameKm} onChange={(e) => set('nameKm', e.target.value)} style={{ fontFamily: "'Kantumruy Pro', sans-serif" }} />
        </Field>
        <Field label={t('Business')}>
          <input className={fieldCls} value={f.companyName} onChange={(e) => set('companyName', e.target.value)} />
        </Field>
        <Field label={t('Source')}>
          <select className={fieldCls} value={f.source} onChange={(e) => set('source', e.target.value)}>
            {(me.data?.constants.leadSources ?? ['MANUAL']).filter((s) => s !== 'SALES_INBOX' && s !== 'IMPORT').map((s) => (
              <option key={s} value={s}>
                {SOURCE_LABEL[s] ?? s}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('Phone')}>
          <input className={fieldCls} value={f.phone} onChange={(e) => set('phone', e.target.value)} placeholder="012 345 678" />
        </Field>
        <Field label={t('Email')}>
          <input className={fieldCls} type="email" value={f.email} onChange={(e) => set('email', e.target.value)} />
        </Field>
        <div className="sm:col-span-2">
          <LeadInterestEditor rows={interestRows} onChange={setInterestRows} currency="USD" />
        </div>
        <Field label="Additional Interest Note (optional)" className="sm:col-span-2">
          <input className={fieldCls} value={f.interest} onChange={(e) => set('interest', e.target.value)} placeholder="Optional free-text note…" />
        </Field>
        <div className="sm:col-span-2 flex flex-wrap items-end gap-3">
          <Field label={`${t('Estimated value')} (USD)`} className="flex-1 min-w-[180px]">
            <input
              className={fieldCls}
              type="number"
              min={0}
              disabled={!f.manualEstimate && interestRows.length > 0}
              value={!f.manualEstimate && interestRows.length > 0 ? calcEst.toFixed(2) : f.estimatedValue}
              onChange={(e) => set('estimatedValue', e.target.value)}
            />
          </Field>
          {interestRows.length > 0 && (
            <label className="mb-2 flex items-center gap-2 text-xs font-medium text-slate-700">
              <input type="checkbox" checked={f.manualEstimate} onChange={(e) => set('manualEstimate', e.target.checked)} />
              Override with manual estimate
            </label>
          )}
        </div>
        {(me.data?.teams.length ?? 0) > 0 && (
          <Field label="Route to sales team">
            <select className={fieldCls} value={f.teamId} onChange={(e) => set('teamId', e.target.value)}>
              <option value="">Keep it myself</option>
              {me.data!.teams.map((tm) => (
                <option key={tm.id} value={tm.id}>
                  {tm.name} ({tm.routingMode.replace('_', ' ').toLowerCase()})
                </option>
              ))}
            </select>
          </Field>
        )}
        {me.data?.viewer.seesAll && !f.teamId && (
          <Field label={t('Owner')}>
            <select className={fieldCls} value={f.ownerUserId} onChange={(e) => set('ownerUserId', e.target.value)}>
              <option value="">Me</option>
              {me.data.assignable.map((a) => (
                <option key={a.userId} value={a.userId}>
                  {a.name}
                </option>
              ))}
            </select>
          </Field>
        )}
        <label className="flex items-center gap-2 text-xs text-slate-700 sm:col-span-2">
          <input type="checkbox" checked={f.consentMarketing} onChange={(e) => set('consentMarketing', e.target.checked)} />
          {t('Marketing consent')} — the customer agreed to receive promotions
        </label>
      </div>
      {dup && (
        <div className="mt-3 rounded-2xl bg-amber-50 p-3 text-xs text-amber-900 ring-1 ring-amber-200">
          <Icon name="warning" className="mr-1 align-middle text-[16px]" />
          An open lead with this phone or email already exists: <b>{dup.name}</b>
          {dup.visible ? '' : ' (owned by another salesperson)'}. Choose “Add anyway” only if this is a different person.
        </div>
      )}
    </Modal>
  );
}

/** Minimal CSV parser: header row + quoted fields. Column names are matched loosely (name, phone, email, company, interest, value). */
function parseCsv(text: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') (cell += '"'), i++;
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') row.push(cell), (cell = '');
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim())) rows.push(row);
  const [header = [], ...body] = rows;
  const idx = (...names: string[]) => header.findIndex((h) => names.includes(h.replace(/^﻿/, '').trim().toLowerCase()));
  const col = {
    name: idx('name', 'full name', 'customer', 'ឈ្មោះ'),
    nameKm: idx('name_km', 'khmer name', 'name (khmer)'),
    companyName: idx('company', 'business', 'company name'),
    phone: idx('phone', 'mobile', 'tel', 'ទូរស័ព្ទ'),
    email: idx('email', 'e-mail'),
    interest: idx('interest', 'product', 'note', 'notes'),
    estimatedValue: idx('value', 'estimated value', 'amount'),
    sourceRef: idx('id', 'ref', 'reference', 'source_ref'),
    sourceCampaign: idx('campaign'),
  };
  const get = (r: string[], i: number) => (i >= 0 ? r[i]?.trim() || null : null);
  return body.map((r) => ({
    name: get(r, col.name),
    nameKm: get(r, col.nameKm),
    companyName: get(r, col.companyName),
    phone: get(r, col.phone),
    email: get(r, col.email),
    interest: get(r, col.interest),
    estimatedValue: get(r, col.estimatedValue) ? Number(get(r, col.estimatedValue)!.replace(/[^0-9.]/g, '')) || null : null,
    sourceRef: get(r, col.sourceRef),
    sourceCampaign: get(r, col.sourceCampaign),
  }));
}

function ImportLeadsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT();
  const me = useCrmMe();
  const qc = useQueryClient();
  const [rows, setRows] = useState<ReturnType<typeof parseCsv>>([]);
  const [teamId, setTeamId] = useState('');
  const [result, setResult] = useState<{ created: number; replays: number; duplicates: number; skipped: number; errors: { row: number; error: string }[] } | null>(null);
  const m = useMutation({
    mutationFn: () => api<NonNullable<typeof result>>('/crm/leads/import', { method: 'POST', body: { rows, teamId: teamId || null } }),
    onSuccess: (r) => {
      setResult(r);
      qc.invalidateQueries({ queryKey: ['crm'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const close = () => {
    setRows([]);
    setResult(null);
    onClose();
  };
  return (
    <Modal
      open={open}
      onClose={close}
      title={t('Import CSV')}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className={btnSecondary} onClick={close}>
            {result ? 'Close' : t('Cancel')}
          </button>
          {!result && (
            <button type="button" className={btnPrimary} disabled={!rows.length || rows.length > 1000 || m.isPending} onClick={() => m.mutate()}>
              Import {rows.length || ''} rows
            </button>
          )}
        </div>
      }
    >
      <p className="mb-3 text-xs text-slate-600">
        First row must be a header. Recognised columns: <code>name</code>, <code>phone</code>, <code>email</code>, <code>company</code>, <code>interest</code>, <code>value</code>, <code>campaign</code>, <code>id</code>. Rows whose
        phone/email matches an open lead are skipped; rows with an <code>id</code> already imported are ignored, so re-importing the same file is safe. Up to 1,000 rows.
      </p>
      <input
        type="file"
        accept=".csv,text/csv"
        aria-label="CSV file"
        className="text-xs"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          setResult(null);
          setRows(parseCsv(await file.text()));
        }}
      />
      {rows.length > 0 && !result && (
        <div className="mt-3 text-xs text-slate-700">
          {rows.length} rows read · {rows.filter((r) => !r.name).length} without a name will be skipped.
          {(me.data?.teams.length ?? 0) > 0 && (
            <Field label="Route imported leads to" className="mt-2">
              <select className={fieldCls} value={teamId} onChange={(e) => setTeamId(e.target.value)}>
                <option value="">Nobody (managers assign later)</option>
                {me.data!.teams.map((tm) => (
                  <option key={tm.id} value={tm.id}>
                    {tm.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </div>
      )}
      {result && (
        <div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
          {(
            [
              ['Created', result.created, 'text-emerald-700'],
              ['Already imported', result.replays, 'text-slate-700'],
              ['Duplicates skipped', result.duplicates, 'text-amber-700'],
              ['Invalid rows', result.skipped + result.errors.length - result.skipped, 'text-rose-700'],
            ] as const
          ).map(([l, n, c]) => (
            <div key={l} className="rounded-2xl bg-slate-50 p-3 text-center">
              <div className={cx('text-lg font-bold', c)}>{n}</div>
              <div className="text-[11px] text-slate-500">{l}</div>
            </div>
          ))}
          {result.errors.length > 0 && (
            <ul className="col-span-full max-h-32 overflow-y-auto rounded-xl bg-rose-50 p-2 text-[11px] text-rose-800">
              {result.errors.map((er) => (
                <li key={er.row}>
                  Row {er.row}: {er.error}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Modal>
  );
}

export function LeadDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const t = useT();
  const me = useCrmMe();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['crm', 'lead', id], queryFn: () => api<LeadDetail>(`/crm/leads/${id}`), enabled: !!id });
  const [note, setNote] = useState('');
  const [noteType, setNoteType] = useState('CALL');
  const [disqReason, setDisqReason] = useState('');
  const [showDisq, setShowDisq] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editRows, setEditRows] = useState<LeadInterestRowDraft[]>([]);
  const [ef, setEf] = useState({
    name: '',
    nameKm: '',
    companyName: '',
    phone: '',
    email: '',
    interest: '',
    estimatedValue: '',
    manualEstimate: false,
    consentMarketing: false,
  });
  const [creatingQuote, setCreatingQuote] = useState(false);
  const [quoteTaxPct, setQuoteTaxPct] = useState(0);
  const [quoteValidDays, setQuoteValidDays] = useState(14);
  const refresh = () => qc.invalidateQueries({ queryKey: ['crm'] });
  const patch = useMutation({
    mutationFn: (body: object) => api(`/crm/leads/${id}`, { method: 'PATCH', body }),
    onSuccess: () => (refresh(), setShowDisq(false), setEditing(false), toast.success('Lead updated')),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const createQuoteMut = useMutation({
    mutationFn: () =>
      api<{ quotation: { id: string; quoteNumber: string }; opportunityId: string }>(`/crm/leads/${id}/quotation`, {
        method: 'POST',
        body: { taxRatePct: quoteTaxPct, validInDays: quoteValidDays },
      }),
    onSuccess: (r) => {
      toast.success(`Quotation ${r.quotation.quoteNumber} created in Sales Pipeline!`);
      setCreatingQuote(false);
      refresh();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const log = useMutation({
    mutationFn: () => api(`/crm/leads/${id}/activities`, { method: 'POST', body: { type: noteType, body: note } }),
    onSuccess: () => (setNote(''), refresh()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const assign = useMutation({
    mutationFn: (ownerUserId: string | null) => api(`/crm/leads/${id}/assign`, { method: 'POST', body: { ownerUserId } }),
    onSuccess: () => (toast.success('Lead assigned'), refresh()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const convert = useMutation({
    mutationFn: () => api<{ opportunity: Opportunity; created: boolean }>(`/crm/leads/${id}/convert`, { method: 'POST', body: {} }),
    onSuccess: (r) => (toast.success(r.created ? 'Opportunity created in the pipeline' : 'Already converted'), refresh()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const d = q.data;
  const l = d?.lead;
  const canWrite = me.data?.viewer.canWrite ?? false;

  return (
    <Drawer open={!!id} onClose={onClose} title={l ? l.name : t('Leads')}>
      {q.isLoading ? (
        <Skeleton className="h-40" />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : l && d ? (
        <div className="space-y-4">
          <div className={cx(cardCls, 'space-y-2 p-4 text-xs')}>
            <div className="flex flex-wrap items-center gap-2">
              <LeadStatusChip status={l.status} />
              <span className="text-slate-500">{SOURCE_LABEL[l.source] ?? l.source}</span>
              {l.estimatedValue !== null && <span className="font-bold text-slate-900">{money(l.estimatedValue, l.currency)}</span>}
              {canWrite && (
                <button
                  type="button"
                  onClick={() => {
                    if (!editing) {
                      setEf({
                        name: l.name || '',
                        nameKm: l.nameKm || '',
                        companyName: l.companyName || '',
                        phone: l.phone || '',
                        email: l.email || '',
                        interest: l.interest || '',
                        estimatedValue: l.estimatedValue !== null && l.estimatedValue !== undefined ? String(l.estimatedValue) : '',
                        manualEstimate: Boolean(l.manualEstimate),
                        consentMarketing: Boolean(l.consentMarketing),
                      });
                      setEditRows(
                        (l.interestItems ?? []).map((it) => ({
                          key: it.id,
                          productId: it.productId,
                          customDescription: it.customDescription || '',
                          quantity: it.quantity,
                          uomCode: it.uomCode || 'pcs',
                          conversionFactor: it.conversionFactor || 1,
                          estimatedUnitPrice: it.estimatedUnitPrice,
                          currency: it.currency === 'KHR' ? 'KHR' : 'USD',
                          notes: it.notes || '',
                        })),
                      );
                    }
                    setEditing((v) => !v);
                  }}
                  className="ml-auto inline-flex h-7 items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 text-[11px] font-bold text-blue-700 hover:bg-blue-100"
                >
                  <Icon name={editing ? 'close' : 'edit'} className="text-[14px]" />
                  {editing ? t('Cancel') : 'Edit'}
                </button>
              )}
            </div>

            {editing ? (
              <form
                className="mt-2 grid grid-cols-1 gap-2.5 rounded-2xl border border-slate-200 bg-slate-50/70 p-3 sm:grid-cols-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  const calcEdit = editRows.reduce((s, r) => s + (Number(r.quantity) || 0) * (Number(r.estimatedUnitPrice) || 0), 0);
                  patch.mutate({
                    name: ef.name.trim(),
                    nameKm: ef.nameKm.trim() || null,
                    companyName: ef.companyName.trim() || null,
                    phone: ef.phone.trim() || null,
                    email: ef.email.trim() || null,
                    interest: ef.interest.trim() || null,
                    interestItems: editRows.map((r) => ({
                      productId: r.productId,
                      customDescription: r.customDescription.trim() || null,
                      quantity: Number(r.quantity) || 1,
                      uomCode: r.uomCode || 'pcs',
                      estimatedUnitPrice: Number(r.estimatedUnitPrice) || 0,
                      currency: r.currency,
                      notes: r.notes.trim() || null,
                    })),
                    manualEstimate: ef.manualEstimate,
                    estimatedValue: ef.manualEstimate
                      ? ef.estimatedValue
                        ? Number(ef.estimatedValue)
                        : null
                      : editRows.length > 0
                        ? Number(calcEdit.toFixed(2))
                        : ef.estimatedValue
                          ? Number(ef.estimatedValue)
                          : null,
                    consentMarketing: ef.consentMarketing,
                  });
                }}
              >
                <Field label={`${t('Name')} *`}>
                  <input required className={fieldCls} value={ef.name} onChange={(e) => setEf((p) => ({ ...p, name: e.target.value }))} />
                </Field>
                <Field label={t('Name (Khmer)')}>
                  <input className={fieldCls} value={ef.nameKm} onChange={(e) => setEf((p) => ({ ...p, nameKm: e.target.value }))} style={{ fontFamily: "'Kantumruy Pro', sans-serif" }} />
                </Field>
                <Field label={t('Business')}>
                  <input className={fieldCls} value={ef.companyName} onChange={(e) => setEf((p) => ({ ...p, companyName: e.target.value }))} />
                </Field>
                <Field label={t('Phone')}>
                  <input className={fieldCls} value={ef.phone} onChange={(e) => setEf((p) => ({ ...p, phone: e.target.value }))} />
                </Field>
                <Field label={t('Email')}>
                  <input type="email" className={fieldCls} value={ef.email} onChange={(e) => setEf((p) => ({ ...p, email: e.target.value }))} />
                </Field>
                <Field label={`${t('Estimated value')} (USD)`}>
                  <input
                    type="number"
                    min={0}
                    disabled={!ef.manualEstimate && editRows.length > 0}
                    className={fieldCls}
                    value={
                      !ef.manualEstimate && editRows.length > 0
                        ? editRows.reduce((s, r) => s + (Number(r.quantity) || 0) * (Number(r.estimatedUnitPrice) || 0), 0).toFixed(2)
                        : ef.estimatedValue
                    }
                    onChange={(e) => setEf((p) => ({ ...p, estimatedValue: e.target.value }))}
                  />
                </Field>
                {editRows.length > 0 && (
                  <label className="flex items-center gap-2 text-xs text-slate-700 sm:col-span-2">
                    <input type="checkbox" checked={ef.manualEstimate} onChange={(e) => setEf((p) => ({ ...p, manualEstimate: e.target.checked }))} />
                    Override with manual estimated value
                  </label>
                )}
                <div className="sm:col-span-2">
                  <LeadInterestEditor rows={editRows} onChange={setEditRows} currency="USD" />
                </div>
                <Field label="Additional / Legacy Interest Note" className="sm:col-span-2">
                  <input className={fieldCls} value={ef.interest} onChange={(e) => setEf((p) => ({ ...p, interest: e.target.value }))} />
                </Field>
                <label className="flex items-center gap-2 text-xs text-slate-700 sm:col-span-2">
                  <input type="checkbox" checked={ef.consentMarketing} onChange={(e) => setEf((p) => ({ ...p, consentMarketing: e.target.checked }))} />
                  {t('Marketing consent')}
                </label>
                <div className="flex justify-end gap-2 sm:col-span-2">
                  <button type="button" className={btnSecondary} onClick={() => setEditing(false)}>
                    {t('Cancel')}
                  </button>
                  <button type="submit" className={btnPrimary} disabled={!ef.name.trim() || patch.isPending}>
                    {patch.isPending ? 'Saving…' : t('Save')}
                  </button>
                </div>
              </form>
            ) : (
              <>
                {l.nameKm && <div className="text-slate-700">{l.nameKm}</div>}
                <div className="text-slate-600">{[l.companyName, l.phone, l.email].filter(Boolean).join(' · ') || 'No contact details'}</div>
                {l.interestItems && l.interestItems.length > 0 && (
                  <div className="mt-2 space-y-2 rounded-2xl border border-slate-200 bg-slate-50/70 p-3">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        Interested Products ({l.interestItems.length})
                      </span>
                      {canWrite && l.status !== 'DISQUALIFIED' && (
                        <button
                          type="button"
                          onClick={() => setCreatingQuote((v) => !v)}
                          className="inline-flex h-7 items-center gap-1 rounded-lg bg-indigo-600 px-2.5 text-[11px] font-bold text-white hover:bg-indigo-700"
                        >
                          <Icon name="request_quote" className="text-[14px]" /> Create Quotation
                        </button>
                      )}
                    </div>
                    <div className="divide-y divide-slate-200/70 rounded-xl border border-slate-200 bg-white">
                      {l.interestItems.map((it) => (
                        <div key={it.id} className="flex items-start justify-between gap-2 px-3 py-2">
                          <div className="min-w-0">
                            <div className="font-bold text-slate-900">
                              {it.product?.name || it.customDescription || 'Custom Item'}
                              {it.product?.sku && <span className="ml-1.5 font-code-mono text-[10px] font-normal text-slate-500">({it.product.sku})</span>}
                            </div>
                            <div className="text-[11px] text-slate-600">
                              {it.quantity} {it.uomCode}
                              {it.conversionFactor > 1 && it.product?.unit ? ` (= ${it.quantity * it.conversionFactor} ${it.product.unit})` : ''}
                              {' · '}
                              {money(it.estimatedUnitPrice, it.currency)} / {it.uomCode}
                            </div>
                            {it.product && it.customDescription && <div className="text-[11px] text-slate-500">{it.customDescription}</div>}
                            {it.notes && <div className="text-[10px] italic text-slate-500">Note: {it.notes}</div>}
                          </div>
                          <div className="shrink-0 font-code-mono font-bold text-slate-900">{money(it.lineTotal, it.currency)}</div>
                        </div>
                      ))}
                    </div>

                    {creatingQuote && (
                      <div className="space-y-2 rounded-xl border border-indigo-200 bg-indigo-50/70 p-3">
                        <div className="text-[11px] font-bold text-indigo-900">Create Quotation from Lead Items</div>
                        <div className="grid grid-cols-2 gap-2">
                          <Field label="Tax (%)">
                            <VatChoice value={quoteTaxPct} onChange={setQuoteTaxPct} className={fieldCls} />
                          </Field>
                          <Field label="Valid (days)">
                            <input type="number" min={1} max={180} value={quoteValidDays} onChange={(e) => setQuoteValidDays(Number(e.target.value) || 14)} className={fieldCls} />
                          </Field>
                        </div>
                        <div className="flex justify-end gap-2">
                          <button type="button" className={btnSecondary} onClick={() => setCreatingQuote(false)}>
                            {t('Cancel')}
                          </button>
                          <button type="button" className={btnPrimary} disabled={createQuoteMut.isPending} onClick={() => createQuoteMut.mutate()}>
                            {createQuoteMut.isPending ? 'Creating…' : 'Confirm & Create Quotation'}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
                {l.interest && (
                  <div className="rounded-xl bg-slate-50 p-2 text-slate-700">
                    {(!l.interestItems || l.interestItems.length === 0) && (
                      <span className="mr-1.5 rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-bold text-slate-600">Legacy Note</span>
                    )}
                    {l.interest}
                  </div>
                )}
              </>
            )}
            {l.disqualifyReason && <div className="text-slate-500">Disqualified: {l.disqualifyReason}</div>}
            <div className="text-slate-500">
              {t('Owner')}: <b className="text-slate-800">{l.ownerUserName ?? t('Unassigned')}</b>
              {l.consentMarketing && <span className="ml-2 text-emerald-700">✓ {t('Marketing consent')}</span>}
            </div>
            {d.customer && (
              <div>
                Customer:{' '}
                <Link to={`/app/crm/customers/${d.customer.id}`} className="font-bold text-indigo-700 hover:underline">
                  {d.customer.name}
                </Link>
              </div>
            )}
            {!d.customer && d.possibleCustomer && <div className="text-indigo-700">Possible existing customer: {d.possibleCustomer.name}</div>}
          </div>

          {canWrite && !l.opportunityId && (
            <div className="flex flex-wrap gap-2">
              {l.status === 'NEW' && (
                <button type="button" className={btnSecondary} onClick={() => patch.mutate({ status: 'CONTACTED' })}>
                  <Icon name="call" className="text-[16px]" /> Mark contacted
                </button>
              )}
              {(l.status === 'NEW' || l.status === 'CONTACTED') && (
                <button type="button" className={btnSecondary} onClick={() => patch.mutate({ status: 'QUALIFIED' })}>
                  <Icon name="verified" className="text-[16px]" /> Qualify
                </button>
              )}
              {l.status !== 'DISQUALIFIED' && (
                <button type="button" className={btnPrimary} disabled={convert.isPending} onClick={() => convert.mutate()}>
                  <Icon name="trending_up" className="text-[16px]" /> {t('Convert')}
                </button>
              )}
              {l.status !== 'DISQUALIFIED' ? (
                <button type="button" className={btnGhost} onClick={() => setShowDisq((s) => !s)}>
                  Disqualify
                </button>
              ) : (
                <button type="button" className={btnSecondary} onClick={() => patch.mutate({ status: 'CONTACTED' })}>
                  Reopen
                </button>
              )}
            </div>
          )}
          {showDisq && (
            <div className="flex gap-2">
              <input className={fieldCls} placeholder="Reason (e.g. no budget, wrong number)" value={disqReason} onChange={(e) => setDisqReason(e.target.value)} aria-label="Disqualify reason" />
              <button type="button" className={btnSecondary} disabled={!disqReason.trim()} onClick={() => patch.mutate({ status: 'DISQUALIFIED', disqualifyReason: disqReason })}>
                {t('Save')}
              </button>
            </div>
          )}
          {d.opportunity && (
            <div className="rounded-2xl bg-emerald-50 p-3 text-xs text-emerald-900 ring-1 ring-emerald-200">
              <Icon name="trending_up" className="mr-1 align-middle text-[16px]" />
              Converted to opportunity <b>{d.opportunity.title}</b> ({d.opportunity.stage?.name}).{' '}
              <Link to="/app/crm/pipeline" className="font-bold underline">
                Open pipeline
              </Link>
            </div>
          )}

          {(d.canReassign || (!l.ownerUserId && canWrite)) && me.data && (
            <Field label={t('Assign')}>
              <select
                className={fieldCls}
                value={l.ownerUserId ?? ''}
                onChange={(e) => assign.mutate(e.target.value || null)}
                disabled={assign.isPending}
              >
                <option value="">{t('Unassigned')}</option>
                {(d.canReassign ? me.data.assignable : me.data.assignable.filter((a) => a.userId === me.data!.viewer.userId)).map((a) => (
                  <option key={a.userId} value={a.userId}>
                    {a.name}
                  </option>
                ))}
              </select>
            </Field>
          )}

          {canWrite && (
            <div className={cx(cardCls, 'space-y-2 p-4')}>
              <div className="flex gap-2">
                <select aria-label="Activity type" className={cx(fieldCls, 'w-32')} value={noteType} onChange={(e) => setNoteType(e.target.value)}>
                  {(me.data?.constants.activityTypes ?? ['NOTE']).map((a) => (
                    <option key={a} value={a}>
                      {a.toLowerCase()}
                    </option>
                  ))}
                </select>
                <span className="self-center text-[11px] text-slate-500">{t('Log activity')}</span>
              </div>
              <textarea aria-label="Activity note" className={areaCls} rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="What happened? e.g. Called, customer wants delivery on Friday" />
              <div className="flex justify-end">
                <button type="button" className={btnPrimary} disabled={!note.trim() || log.isPending} onClick={() => log.mutate()}>
                  {t('Save')}
                </button>
              </div>
            </div>
          )}

          <div>
            <h3 className="mb-2 text-xs font-bold text-slate-900">{t('Timeline')}</h3>
            <ActivityList items={d.activities} />
          </div>
        </div>
      ) : null}
    </Drawer>
  );
}
