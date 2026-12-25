import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { EmptyState, ErrorState, Icon, Modal, Skeleton } from '@/components/ui';
import { api, downloadUrl, errorMessage } from '@/lib/api';
import { cx, fmtDate, fmtDateTime } from '@/lib/format';
import { toast } from '@/stores';
import { NewOpportunityModal, OpportunityDrawer } from './PipelineSection';
import { LeadDrawer } from './LeadsSection';
import { DocumentShareModal } from '@/components/documents/DocumentShareModal';
import {
  Chip,
  Field,
  LeadStatusChip,
  SOURCE_LABEL,
  SectionTitle,
  Stat,
  areaCls,
  btnGhost,
  btnPrimary,
  btnSecondary,
  cardCls,
  fieldCls,
  money,
  pillInput,
  stageLabel,
  useCrmMe,
  useLang,
  useT,
  type Lead,
  type Opportunity,
  type Quotation,
  type Stage,
  type Task,
} from './crmShared';
import { CustomerTypeOptions } from '@/components/lists/profileLists';

interface CustomerRow {
  id: string;
  name: string;
  nameKm: string | null;
  partyType: string;
  customerType: string;
  phone: string | null;
  email: string | null;
  status: string;
  ownerUserName: string | null;
  tags: string[];
  leadSource: string | null;
  ordersCount: number;
  lastPurchaseAt: string | null;
  lifetimePurchases: number | null;
  outstandingBalance: number | null;
}

export function CustomersSection() {
  const t = useT();
  const me = useCrmMe();
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('ACTIVE');
  const [creating, setCreating] = useState(false);
  const [editingCustomer, setEditingCustomer] = useState<CustomerRow | null>(null);
  const [showDupes, setShowDupes] = useState(false);
  const list = useQuery({
    queryKey: ['crm', 'customers', q, status],
    queryFn: () => api<{ items: CustomerRow[]; financialsHidden: boolean }>('/crm/customers', { query: { q: q.trim() || undefined, status } }),
  });
  const v = me.data?.viewer;

  return (
    <div className="flex flex-col gap-4">
      <div className={cx(cardCls, 'flex flex-wrap items-center gap-2 p-3')}>
        <input aria-label={t('Search')} placeholder={`${t('Search')} — name, ឈ្មោះ, phone, email`} value={q} onChange={(e) => setQ(e.target.value)} className={cx(pillInput, 'w-72')} />
        <select aria-label={t('Status')} value={status} onChange={(e) => setStatus(e.target.value)} className={pillInput}>
          <option value="ACTIVE">Active</option>
          <option value="INACTIVE">Inactive</option>
          <option value="MERGED">Merged</option>
          <option value="ALL">{t('All')}</option>
        </select>
        <div className="ml-auto flex gap-2">
          {v?.canConfigure && (
            <button type="button" className={btnSecondary} onClick={() => setShowDupes(true)}>
              <Icon name="content_copy" className="text-[16px]" /> {t('Duplicates')}
            </button>
          )}
          {v?.canExport && (
            <button type="button" className={btnSecondary} onClick={() => downloadUrl('/crm/customers/export.csv')}>
              <Icon name="download" className="text-[16px]" /> {t('Export')}
            </button>
          )}
          {v?.canWrite && (
            <button type="button" className={btnPrimary} onClick={() => setCreating(true)}>
              <Icon name="person_add" className="text-[16px]" /> {t('New customer')}
            </button>
          )}
        </div>
      </div>

      <section className={cx(cardCls, 'overflow-hidden')}>
        {list.isLoading ? (
          <div className="space-y-2 p-5">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-10" />
            ))}
          </div>
        ) : list.isError ? (
          <ErrorState error={list.error} onRetry={() => list.refetch()} />
        ) : !list.data?.items.length ? (
          <EmptyState icon="groups" title="No customers in your view" description={v?.seesAll ? 'Customers appear here from sales orders, converted leads, or when you add them.' : 'You see customers you own, your team’s customers, and customers on your leads, opportunities and tasks.'} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-2.5">{t('Name')}</th>
                  <th className="px-4 py-2.5">Type</th>
                  <th className="px-4 py-2.5">{t('Owner')}</th>
                  <th className="px-4 py-2.5 text-right">{t('Total orders')}</th>
                  <th className="px-4 py-2.5 text-right">{t('Lifetime purchases')}</th>
                  <th className="px-4 py-2.5 text-right">{t('Outstanding balance')}</th>
                  <th className="px-4 py-2.5">{t('Last purchase')}</th>
                  {v?.canWrite && <th className="px-4 py-2.5 text-right">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {list.data.items.map((c) => (
                  <tr key={c.id} className="cursor-pointer hover:bg-indigo-50/40" onClick={() => nav(`/app/crm/customers/${c.id}`)}>
                    <td className="px-4 py-2.5">
                      <Link to={`/app/crm/customers/${c.id}`} className="font-bold text-slate-900 hover:text-indigo-700" onClick={(e) => e.stopPropagation()}>
                        {c.name}
                      </Link>
                      {c.nameKm && <span className="ml-1 text-slate-500">({c.nameKm})</span>}
                      {c.status === 'MERGED' && <Chip cls="ml-1 bg-slate-100 text-slate-500">merged</Chip>}
                      <div className="text-[11px] text-slate-500">{[c.phone, c.email].filter(Boolean).join(' · ')}</div>
                    </td>
                    <td className="px-4 py-2.5">
                      {c.partyType === 'BUSINESS' ? 'Business' : 'Individual'} · {c.customerType.toLowerCase()}
                    </td>
                    <td className="px-4 py-2.5">{c.ownerUserName ?? '—'}</td>
                    <td className="px-4 py-2.5 text-right">{c.ordersCount}</td>
                    <td className="px-4 py-2.5 text-right font-semibold">{list.data.financialsHidden ? <Hidden /> : money(c.lifetimePurchases)}</td>
                    <td className={cx('px-4 py-2.5 text-right font-semibold', (c.outstandingBalance ?? 0) > 0 && 'text-rose-700')}>{list.data.financialsHidden ? <Hidden /> : money(c.outstandingBalance)}</td>
                    <td className="px-4 py-2.5">{c.lastPurchaseAt ? fmtDate(c.lastPurchaseAt) : '—'}</td>
                    {v?.canWrite && (
                      <td className="px-4 py-2.5 text-right" onClick={(e) => e.stopPropagation()}>
                        {c.status !== 'MERGED' && (
                          <button
                            type="button"
                            onClick={() => setEditingCustomer(c)}
                            className="inline-flex h-7 items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 text-[11px] font-bold text-blue-700 hover:bg-blue-100"
                          >
                            <Icon name="edit" className="text-[14px]" /> Edit
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <NewCustomerModal open={creating} onClose={() => setCreating(false)} onCreated={(id) => nav(`/app/crm/customers/${id}`)} />
      <EditCustomerModal customer={editingCustomer} onClose={() => setEditingCustomer(null)} />
      {showDupes && <DuplicatesModal onClose={() => setShowDupes(false)} />}
    </div>
  );
}

const Hidden = () => (
  <span className="text-slate-400" title="Financial figures need Finance or Sales Manager permission">
    <Icon name="lock" className="text-[13px]" />
  </span>
);

function EditCustomerModal({
  customer,
  onClose,
}: {
  customer: {
    id: string;
    name: string;
    nameKm?: string | null;
    partyType?: string;
    customerType?: string;
    phone?: string | null;
    email?: string | null;
    address?: string | null;
    preferredLanguage?: string | null;
    status?: string;
    consentMarketing?: boolean;
    creditTermsDays?: number | null;
    creditLimit?: number | null;
  } | null;
  onClose: () => void;
}) {
  const t = useT();
  const qc = useQueryClient();
  const [f, setF] = useState({
    name: '',
    nameKm: '',
    partyType: 'INDIVIDUAL',
    customerType: 'RETAIL',
    phone: '',
    email: '',
    address: '',
    preferredLanguage: 'km',
    status: 'ACTIVE',
    consentMarketing: false,
    termsDays: '' as string,
    creditLimit: '' as string,
  });

  // Sync form state when a customer is selected for editing
  const [loadedId, setLoadedId] = useState<string | null>(null);
  if (customer && customer.id !== loadedId) {
    setLoadedId(customer.id);
    setF({
      name: customer.name || '',
      nameKm: customer.nameKm || '',
      partyType: customer.partyType || 'INDIVIDUAL',
      customerType: customer.customerType || 'RETAIL',
      phone: customer.phone || '',
      email: customer.email || '',
      address: customer.address || '',
      preferredLanguage: customer.preferredLanguage || 'km',
      status: customer.status || 'ACTIVE',
      consentMarketing: Boolean(customer.consentMarketing),
      termsDays: customer.creditTermsDays === null || customer.creditTermsDays === undefined ? '' : String(customer.creditTermsDays),
      creditLimit: customer.creditLimit === null || customer.creditLimit === undefined ? '' : String(customer.creditLimit),
    });
  } else if (!customer && loadedId !== null) {
    setLoadedId(null);
  }

  const m = useMutation({
    mutationFn: () =>
      api(`/crm/customers/${customer!.id}`, {
        method: 'PATCH',
        body: {
          name: f.name.trim(),
          nameKm: f.nameKm.trim() || null,
          partyType: f.partyType,
          customerType: f.customerType,
          phone: f.phone.trim() || null,
          email: f.email.trim() || null,
          address: f.address.trim() || null,
          preferredLanguage: f.preferredLanguage,
          status: f.status,
          consentMarketing: f.consentMarketing,
          creditTermsDays: f.termsDays === '' ? null : Number(f.termsDays),
          creditLimit: f.creditLimit.trim() === '' ? null : Math.max(0, Number(f.creditLimit) || 0),
        },
      }),
    onSuccess: () => {
      toast.success('Customer updated');
      qc.invalidateQueries({ queryKey: ['crm'] });
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <Modal
      open={Boolean(customer)}
      onClose={onClose}
      title="Edit Customer"
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className={btnSecondary} onClick={onClose}>
            {t('Cancel')}
          </button>
          <button type="button" className={btnPrimary} disabled={!f.name.trim() || m.isPending} onClick={() => m.mutate()}>
            {m.isPending ? 'Saving…' : t('Save')}
          </button>
        </div>
      }
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label={`${t('Name')} *`}>
          <input className={fieldCls} value={f.name} onChange={(e) => setF((p) => ({ ...p, name: e.target.value }))} />
        </Field>
        <Field label={t('Name (Khmer)')}>
          <input className={fieldCls} value={f.nameKm} onChange={(e) => setF((p) => ({ ...p, nameKm: e.target.value }))} style={{ fontFamily: "'Kantumruy Pro', sans-serif" }} />
        </Field>
        <Field label="Kind">
          <select className={fieldCls} value={f.partyType} onChange={(e) => setF((p) => ({ ...p, partyType: e.target.value }))}>
            <option value="INDIVIDUAL">Individual</option>
            <option value="BUSINESS">Business</option>
          </select>
        </Field>
        <Field label="Segment">
          <select className={fieldCls} value={f.customerType} onChange={(e) => setF((p) => ({ ...p, customerType: e.target.value }))}>
            <CustomerTypeOptions keep={f.customerType} />
          </select>
        </Field>
        <Field label={t('Phone')}>
          <input className={fieldCls} value={f.phone} onChange={(e) => setF((p) => ({ ...p, phone: e.target.value }))} />
        </Field>
        <Field label={t('Email')}>
          <input type="email" className={fieldCls} value={f.email} onChange={(e) => setF((p) => ({ ...p, email: e.target.value }))} />
        </Field>
        <Field label="Address" className="sm:col-span-2">
          <input className={fieldCls} value={f.address} onChange={(e) => setF((p) => ({ ...p, address: e.target.value }))} />
        </Field>
        <Field label="Language">
          <select className={fieldCls} value={f.preferredLanguage} onChange={(e) => setF((p) => ({ ...p, preferredLanguage: e.target.value }))}>
            <option value="km">ខ្មែរ</option>
            <option value="en">English</option>
          </select>
        </Field>
        <Field label="Status">
          <select className={fieldCls} value={f.status} onChange={(e) => setF((p) => ({ ...p, status: e.target.value }))}>
            <option value="ACTIVE">Active</option>
            <option value="INACTIVE">Inactive</option>
          </select>
        </Field>
        <div className="rounded-xl border border-blue-100 bg-blue-50/50 p-3 sm:col-span-2">
          <div className="mb-2 flex items-center gap-1.5 text-[12px] font-bold text-blue-800">
            <Icon name="account_balance_wallet" className="text-[16px]" /> Customer account (owed invoices)
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Payment terms">
              <select className={fieldCls} value={f.termsDays} onChange={(e) => setF((p) => ({ ...p, termsDays: e.target.value }))}>
                <option value="">Company default</option>
                <option value="0">Due on receipt</option>
                <option value="7">Net 7 days</option>
                <option value="15">Net 15 days</option>
                <option value="30">Net 30 days</option>
                <option value="45">Net 45 days</option>
                <option value="60">Net 60 days</option>
                {f.termsDays && !['0', '7', '15', '30', '45', '60'].includes(f.termsDays) && <option value={f.termsDays}>Net {f.termsDays} days</option>}
              </select>
            </Field>
            <Field label="Credit limit (USD)">
              <input className={fieldCls} inputMode="decimal" placeholder="No limit" value={f.creditLimit} onChange={(e) => setF((p) => ({ ...p, creditLimit: e.target.value.replace(/[^0-9.]/g, '') }))} />
            </Field>
          </div>
          <p className="mt-2 text-[11px] text-slate-500">Owed invoices get a due date from the terms. A sale that takes the customer over the limit needs an owner or admin to allow it.</p>
        </div>
        <label className="flex items-center gap-2 text-xs text-slate-700 sm:col-span-2">
          <input type="checkbox" checked={f.consentMarketing} onChange={(e) => setF((p) => ({ ...p, consentMarketing: e.target.checked }))} />
          {t('Marketing consent')}
        </label>
      </div>
    </Modal>
  );
}

function NewCustomerModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (id: string) => void }) {
  const t = useT();
  const qc = useQueryClient();
  const empty = { name: '', nameKm: '', partyType: 'INDIVIDUAL', customerType: 'RETAIL', phone: '', email: '', address: '', preferredLanguage: 'km', consentMarketing: false };
  const [f, setF] = useState(empty);
  const [dup, setDup] = useState<{ id: string; name: string } | null>(null);
  const m = useMutation({
    mutationFn: (allowDuplicate: boolean) =>
      api<{ customer: { id: string } }>('/crm/customers', {
        method: 'POST',
        body: { ...f, nameKm: f.nameKm || null, phone: f.phone || null, email: f.email || null, address: f.address || null, allowDuplicate },
      }),
    onSuccess: (r) => (toast.success('Customer created'), qc.invalidateQueries({ queryKey: ['crm'] }), setF(empty), setDup(null), onClose(), onCreated(r.customer.id)),
    onError: (e: unknown) => {
      const details = (e as { details?: { duplicateOf?: { id: string; name: string } } }).details;
      if (details?.duplicateOf) setDup(details.duplicateOf);
      else toast.error(errorMessage(e));
    },
  });
  const set = (k: keyof typeof empty, v: string | boolean) => setF((p) => ({ ...p, [k]: v }));
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('New customer')}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className={btnSecondary} onClick={onClose}>
            {t('Cancel')}
          </button>
          {dup && (
            <Link to={`/app/crm/customers/${dup.id}`} className={btnSecondary} onClick={onClose}>
              Open {dup.name}
            </Link>
          )}
          {dup && (
            <button type="button" className={btnSecondary} onClick={() => m.mutate(true)}>
              Create anyway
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
          <input className={fieldCls} value={f.nameKm} onChange={(e) => set('nameKm', e.target.value)} />
        </Field>
        <Field label="Customer kind">
          <select className={fieldCls} value={f.partyType} onChange={(e) => set('partyType', e.target.value)}>
            <option value="INDIVIDUAL">Individual</option>
            <option value="BUSINESS">Business</option>
          </select>
        </Field>
        <Field label="Segment">
          <select className={fieldCls} value={f.customerType} onChange={(e) => set('customerType', e.target.value)}>
            <CustomerTypeOptions keep={f.customerType} />
          </select>
        </Field>
        <Field label={t('Phone')}>
          <input className={fieldCls} value={f.phone} onChange={(e) => set('phone', e.target.value)} />
        </Field>
        <Field label={t('Email')}>
          <input className={fieldCls} value={f.email} onChange={(e) => set('email', e.target.value)} />
        </Field>
        <Field label="Address" className="sm:col-span-2">
          <input className={fieldCls} value={f.address} onChange={(e) => set('address', e.target.value)} />
        </Field>
        <Field label="Preferred language">
          <select className={fieldCls} value={f.preferredLanguage} onChange={(e) => set('preferredLanguage', e.target.value)}>
            <option value="km">ខ្មែរ</option>
            <option value="en">English</option>
          </select>
        </Field>
        <label className="flex items-center gap-2 self-end pb-2 text-xs text-slate-700">
          <input type="checkbox" checked={f.consentMarketing} onChange={(e) => set('consentMarketing', e.target.checked)} /> {t('Marketing consent')}
        </label>
      </div>
      {dup && <p className="mt-3 rounded-2xl bg-amber-50 p-3 text-xs text-amber-900 ring-1 ring-amber-200">A customer with this phone or email already exists: {dup.name}.</p>}
    </Modal>
  );
}

interface DupGroup {
  reason: string;
  value: string;
  customers: { id: string; name: string; phone: string | null; email: string | null; createdAt: string }[];
}
function DuplicatesModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['crm', 'duplicates'], queryFn: () => api<{ groups: DupGroup[] }>('/crm/customers/duplicates') });
  const merge = useMutation({
    mutationFn: (v: { targetId: string; sourceId: string }) => api<{ moved: Record<string, number> }>(`/crm/customers/${v.targetId}/merge`, { method: 'POST', body: { sourceId: v.sourceId } }),
    onSuccess: (r) => (toast.success(`Merged · ${r.moved.orders} orders, ${r.moved.leads} leads, ${r.moved.opportunities} opportunities moved`), qc.invalidateQueries({ queryKey: ['crm'] })),
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Modal open onClose={onClose} wide title="Possible duplicate customers">
      <p className="mb-3 text-xs text-slate-600">
        Merging keeps the <b>first (oldest)</b> profile and moves orders, leads, opportunities, quotations, tasks, contacts and history onto it. The other profile is marked “merged” — nothing is
        deleted and no amounts, invoices or journal entries change.
      </p>
      {q.isLoading ? (
        <Skeleton className="h-24" />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data?.groups.length ? (
        <EmptyState icon="verified" title="No duplicates found" description="No two active customers share a phone, email or exact name." />
      ) : (
        <ul className="space-y-3">
          {q.data.groups.map((g) => {
            const [keep, ...rest] = g.customers;
            return (
              <li key={`${g.reason}:${g.value}`} className="rounded-2xl bg-slate-50 p-3 text-xs ring-1 ring-slate-200">
                <div className="mb-2 font-semibold text-slate-700">
                  Same {g.reason.toLowerCase()}: <span className="font-mono">{g.value}</span>
                </div>
                <div className="flex items-center gap-2">
                  <Chip cls="bg-emerald-50 text-emerald-700">keep</Chip>
                  <b>{keep.name}</b> <span className="text-slate-500">{[keep.phone, keep.email].filter(Boolean).join(' · ')}</span>
                </div>
                {rest.map((r) => (
                  <div key={r.id} className="mt-1.5 flex items-center gap-2">
                    <Chip cls="bg-amber-50 text-amber-800">duplicate</Chip>
                    <span>{r.name}</span>
                    <span className="text-slate-500">{[r.phone, r.email].filter(Boolean).join(' · ')}</span>
                    <button type="button" className={cx(btnSecondary, 'ml-auto h-7')} disabled={merge.isPending} onClick={() => window.confirm(`Merge "${r.name}" into "${keep.name}"? This cannot be undone automatically.`) && merge.mutate({ targetId: keep.id, sourceId: r.id })}>
                      <Icon name="merge" className="text-[15px]" /> Merge into {keep.name}
                    </button>
                  </div>
                ))}
              </li>
            );
          })}
        </ul>
      )}
    </Modal>
  );
}

// ───────────────────────── Customer 360° ─────────────────────────

interface Customer360 {
  customer: CustomerRow & {
    address: string | null;
    notes: string | null;
    preferredLanguage: string | null;
    preferredChannel: string | null;
    consentMarketing: boolean;
    consentUpdatedAt: string | null;
    creditTermsDays: number | null;
    creditLimit?: number | null;
    ownerUserId: string | null;
    createdAt: string;
  };
  mergedInto: { id: string; name: string } | null;
  contacts: { id: string; name: string; nameKm: string | null; jobTitle: string | null; phone: string | null; email: string | null; isPrimary: boolean }[];
  summary: { ordersCount: number; lifetimePurchases: number | null; paidTotal: number | null; outstandingBalance: number | null; averageOrderValue: number | null; lastPurchaseAt: string | null; openInvoices: number | null; financialsHidden: boolean };
  leads: Lead[];
  opportunities: (Opportunity & { stage: Stage })[];
  quotations: Quotation[];
  tasks: Task[];
  timeline: { id: string; kind: string; type: string; at: string; title: string; body?: string; actorName?: string | null; amount?: number | null }[];
  canReassign: boolean;
}

const KIND_ICON: Record<string, { icon: string; cls: string }> = {
  ACTIVITY: { icon: 'edit_note', cls: 'bg-slate-100 text-slate-600' },
  ORDER: { icon: 'shopping_cart', cls: 'bg-indigo-50 text-indigo-600' },
  PAYMENT: { icon: 'payments', cls: 'bg-emerald-50 text-emerald-600' },
  INVOICE: { icon: 'receipt_long', cls: 'bg-sky-50 text-sky-600' },
  CONVERSATION: { icon: 'forum', cls: 'bg-blue-50 text-blue-600' },
};

export function Customer360({ id }: { id: string }) {
  const t = useT();
  const lang = useLang();
  const me = useCrmMe();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['crm', 'customer', id], queryFn: () => api<Customer360>(`/crm/customers/${id}`) });
  const [note, setNote] = useState('');
  const [noteType, setNoteType] = useState('NOTE');
  const [contactOpen, setContactOpen] = useState(false);
  const [oppOpen, setOppOpen] = useState(false);
  const [openOpp, setOpenOpp] = useState<string | null>(null);
  const [editingProfile, setEditingProfile] = useState(false);
  const [sharingQuote, setSharingQuote] = useState<Quotation | null>(null);
  const [openLead, setOpenLead] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['crm'] });
  const err = (e: unknown) => toast.error(errorMessage(e));
  const patch = useMutation({ mutationFn: (body: object) => api(`/crm/customers/${id}`, { method: 'PATCH', body }), onSuccess: refresh, onError: err });
  const log = useMutation({ mutationFn: () => api(`/crm/customers/${id}/activities`, { method: 'POST', body: { type: noteType, body: note } }), onSuccess: () => (setNote(''), refresh()), onError: err });

  if (q.isLoading) return <Skeleton className="h-96" />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const d = q.data!;
  const c = d.customer;
  const s = d.summary;
  const canWrite = (me.data?.viewer.canWrite ?? false) && c.status !== 'MERGED';

  return (
    <div className="flex flex-col gap-4">
      <Link to="/app/crm/customers" className="inline-flex items-center gap-1 self-start text-xs font-bold text-indigo-700 hover:underline">
        <Icon name="arrow_back" className="text-[16px]" /> {t('Customers')}
      </Link>
      {d.mergedInto && (
        <div className="rounded-2xl bg-amber-50 p-3 text-xs text-amber-900 ring-1 ring-amber-200">
          This profile was merged into{' '}
          <Link className="font-bold underline" to={`/app/crm/customers/${d.mergedInto.id}`}>
            {d.mergedInto.name}
          </Link>{' '}
          and is read-only.
        </div>
      )}
      <section className={cx(cardCls, 'flex flex-col gap-4 p-5 lg:flex-row lg:items-start lg:justify-between')}>
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-xl font-bold text-slate-900">{c.name}</h2>
            {c.nameKm && <span className="text-base text-slate-600">{c.nameKm}</span>}
            <Chip cls="bg-indigo-50 text-indigo-700">{c.partyType === 'BUSINESS' ? 'Business customer' : 'Individual'}</Chip>
            <Chip cls={c.status === 'ACTIVE' ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}>{c.status.toLowerCase()}</Chip>
            {canWrite && (
              <button
                type="button"
                onClick={() => setEditingProfile(true)}
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 text-[11px] font-bold text-blue-700 hover:bg-blue-100"
              >
                <Icon name="edit" className="text-[14px]" /> Edit Customer
              </button>
            )}
          </div>
          <div className="text-xs text-slate-600">{[c.phone, c.email, c.address].filter(Boolean).join(' · ') || 'No contact details'}</div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-500">
            <span>
              {t('Owner')}: <b className="text-slate-700">{c.ownerUserName ?? t('Unassigned')}</b>
            </span>
            {c.leadSource && <span>Source: {SOURCE_LABEL[c.leadSource] ?? c.leadSource}</span>}
            <span>Language: {c.preferredLanguage === 'km' ? 'ខ្មែរ' : c.preferredLanguage === 'en' ? 'English' : '—'}</span>
            <span>Terms: {c.creditTermsDays === null ? 'company default' : c.creditTermsDays === 0 ? 'due on receipt' : `net ${c.creditTermsDays} days`}</span>
            <span>Credit limit: {c.creditLimit === null || c.creditLimit === undefined ? 'none' : `$${c.creditLimit.toLocaleString()}`}</span>
            <Link to={`/app/customers/statements?customer=${c.id}`} className="font-semibold text-blue-700 hover:underline">
              Statement →
            </Link>
            <span>Customer since {fmtDate(c.createdAt)}</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            {(c.tags ?? []).map((tag) => (
              <Chip key={tag} cls="bg-slate-100 text-slate-700">
                #{tag}
              </Chip>
            ))}
            {canWrite && (
              <button
                type="button"
                className={btnGhost}
                onClick={() => {
                  const tag = window.prompt('Add a tag (e.g. vip, wholesale, school)')?.trim();
                  if (tag) patch.mutate({ tags: [...new Set([...(c.tags ?? []), tag])] });
                }}
              >
                <Icon name="sell" className="text-[14px]" /> Tag
              </button>
            )}
          </div>
        </div>
        <div className="flex shrink-0 flex-col gap-2 text-xs">
          <label className="flex items-center gap-2">
            <input type="checkbox" disabled={!canWrite || patch.isPending} checked={c.consentMarketing} onChange={(e) => patch.mutate({ consentMarketing: e.target.checked })} />
            {t('Marketing consent')}
            {c.consentUpdatedAt && <span className="text-[10px] text-slate-400">({fmtDate(c.consentUpdatedAt)})</span>}
          </label>
          {d.canReassign && me.data && (
            <select aria-label={t('Owner')} className={pillInput} value={c.ownerUserId ?? ''} onChange={(e) => patch.mutate({ ownerUserId: e.target.value || null })}>
              <option value="">{t('Unassigned')}</option>
              {me.data.assignable.map((a) => (
                <option key={a.userId} value={a.userId}>
                  {a.name}
                </option>
              ))}
            </select>
          )}
          {canWrite && (
            <button type="button" className={btnPrimary} onClick={() => setOppOpen(true)}>
              <Icon name="add_chart" className="text-[16px]" /> {t('New opportunity')}
            </button>
          )}
        </div>
      </section>

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <Stat icon="shopping_bag" label={t('Lifetime purchases')} value={s.financialsHidden ? <Hidden /> : money(s.lifetimePurchases)} hint={s.averageOrderValue !== null ? `avg ${money(s.averageOrderValue)} / order` : undefined} />
        <Stat icon="receipt" label={t('Total orders')} value={s.ordersCount} tone="sky" />
        <Stat icon="account_balance_wallet" label={t('Outstanding balance')} value={s.financialsHidden ? <Hidden /> : money(s.outstandingBalance)} tone={(s.outstandingBalance ?? 0) > 0 ? 'rose' : 'emerald'} hint={s.openInvoices ? `${s.openInvoices} unpaid order(s)` : undefined} />
        <Stat icon="event" label={t('Last purchase')} value={s.lastPurchaseAt ? fmtDate(s.lastPurchaseAt) : '—'} tone="amber" />
      </div>
      {s.financialsHidden && <p className="-mt-2 text-[11px] text-slate-500">Balances and amounts are hidden for your role. Finance or Sales Manager permission shows them.</p>}

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[1fr_380px]">
        <section className={cardCls}>
          <SectionTitle icon="history" title={t('Timeline')} />
          {canWrite && (
            <div className="flex gap-2 border-b border-slate-100 p-4">
              <select aria-label="Activity type" className={cx(fieldCls, 'w-28')} value={noteType} onChange={(e) => setNoteType(e.target.value)}>
                {(me.data?.constants.activityTypes ?? ['NOTE']).map((a) => (
                  <option key={a} value={a}>
                    {a.toLowerCase()}
                  </option>
                ))}
              </select>
              <textarea aria-label="Activity" rows={1} className={areaCls} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('Log activity')} />
              <button type="button" className={btnPrimary} disabled={!note.trim() || log.isPending} onClick={() => log.mutate()}>
                {t('Save')}
              </button>
            </div>
          )}
          {!d.timeline.length ? (
            <p className="p-6 text-center text-xs text-slate-500">No history yet.</p>
          ) : (
            <ol className="divide-y divide-slate-100">
              {d.timeline.map((it) => {
                const k = KIND_ICON[it.kind] ?? KIND_ICON.ACTIVITY;
                return (
                  <li key={it.id} className="flex gap-3 px-5 py-3">
                    <span className={cx('flex h-8 w-8 shrink-0 items-center justify-center rounded-full', k.cls)}>
                      <Icon name={k.icon} className="text-[16px]" />
                    </span>
                    <div className="min-w-0 flex-1 text-xs">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="font-semibold text-slate-900">{it.kind === 'ACTIVITY' ? it.title.charAt(0) + it.title.slice(1).toLowerCase() : it.title}</span>
                        {it.amount !== undefined && it.amount !== null && <span className="font-bold text-slate-800">{money(it.amount)}</span>}
                      </div>
                      {it.body && <div className="text-slate-600">{it.body}</div>}
                      <div className="text-[10px] text-slate-400">
                        {fmtDateTime(it.at)}
                        {it.actorName ? ` · ${it.actorName}` : ''}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </section>

        <div className="flex flex-col gap-4">
          <section className={cardCls}>
            <SectionTitle icon="view_kanban" title="Opportunities" />
            {!d.opportunities.length ? (
              <p className="p-4 text-xs text-slate-500">None.</p>
            ) : (
              <ul className="divide-y divide-slate-100 text-xs">
                {d.opportunities.map((o) => (
                  <li key={o.id}>
                    <button type="button" className="flex w-full items-center justify-between gap-2 px-4 py-2.5 text-left hover:bg-slate-50" onClick={() => setOpenOpp(o.id)}>
                      <span className="min-w-0 truncate">{o.title}</span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        <Chip cls={o.stage.kind === 'WON' ? 'bg-emerald-50 text-emerald-700' : o.stage.kind === 'LOST' ? 'bg-slate-100 text-slate-500' : 'bg-indigo-50 text-indigo-700'}>{stageLabel(o.stage, lang)}</Chip>
                        <b>{money(o.value, o.currency)}</b>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className={cardCls}>
            <SectionTitle icon="request_quote" title="Quotations" />
            {!d.quotations.length ? (
              <p className="p-4 text-xs text-slate-500">None.</p>
            ) : (
              <ul className="divide-y divide-slate-100 text-xs">
                {d.quotations.map((qt) => (
                  <li key={qt.id} className="flex items-center justify-between gap-2 px-4 py-2.5">
                    <div className="min-w-0">
                      <div className="font-bold text-slate-900">{qt.quoteNumber}</div>
                      <div className="text-[11px] text-slate-500">
                        {qt.status.toLowerCase()} · {money(qt.grandTotal, qt.currency)}
                      </div>
                    </div>
                    {qt.status !== 'DRAFT' && qt.status !== 'EXPIRED' && (
                      <button
                        type="button"
                        onClick={() => setSharingQuote(qt)}
                        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-indigo-50 px-2.5 text-[11px] font-bold text-indigo-700 hover:bg-indigo-100"
                      >
                        <Icon name="share" className="text-[14px]" /> Share
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className={cardCls}>
            <SectionTitle icon="person_search" title={t('Leads')} />
            {!d.leads.length ? (
              <p className="p-4 text-xs text-slate-500">None.</p>
            ) : (
              <ul className="divide-y divide-slate-100 text-xs">
                {d.leads.map((l) => (
                  <li key={l.id}>
                    <button type="button" className="flex w-full items-center justify-between px-4 py-2.5 text-left hover:bg-slate-50" onClick={() => setOpenLead(l.id)}>
                      <span>
                        {l.name} · {SOURCE_LABEL[l.source] ?? l.source}
                      </span>
                      <LeadStatusChip status={l.status} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className={cardCls}>
            <SectionTitle
              icon="contacts"
              title={t('Contacts')}
              right={
                canWrite && (
                  <button type="button" className={btnGhost} onClick={() => setContactOpen(true)}>
                    <Icon name="add" className="text-[15px]" /> Add
                  </button>
                )
              }
            />
            {!d.contacts.length ? (
              <p className="p-4 text-xs text-slate-500">No contact people recorded.</p>
            ) : (
              <ul className="divide-y divide-slate-100 text-xs">
                {d.contacts.map((p) => (
                  <li key={p.id} className="px-4 py-2.5">
                    <div className="font-semibold text-slate-900">
                      {p.name} {p.nameKm && <span className="font-normal text-slate-500">({p.nameKm})</span>} {p.isPrimary && <Chip cls="bg-indigo-50 text-indigo-700">primary</Chip>}
                    </div>
                    <div className="text-slate-500">{[p.jobTitle, p.phone, p.email].filter(Boolean).join(' · ')}</div>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className={cardCls}>
            <SectionTitle icon="task_alt" title={t('Tasks & Follow-ups')} />
            {!d.tasks.length ? (
              <p className="p-4 text-xs text-slate-500">No open tasks.</p>
            ) : (
              <ul className="divide-y divide-slate-100 text-xs">
                {d.tasks.map((tk) => (
                  <li key={tk.id} className="flex justify-between gap-2 px-4 py-2.5">
                    <span>{tk.title}</span>
                    <span className={cx('shrink-0', tk.dueAt && new Date(tk.dueAt) < new Date() ? 'font-bold text-rose-700' : 'text-slate-500')}>{tk.dueAt ? fmtDate(tk.dueAt) : ''}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>

      {contactOpen && <ContactModal customerId={id} onClose={() => setContactOpen(false)} />}
      <NewOpportunityModal open={oppOpen} onClose={() => setOppOpen(false)} presetCustomer={{ id: c.id, name: c.name }} />
      <OpportunityDrawer id={openOpp} onClose={() => setOpenOpp(null)} />
      <EditCustomerModal customer={editingProfile ? c : null} onClose={() => setEditingProfile(false)} />
      <DocumentShareModal
        open={Boolean(sharingQuote)}
        onClose={() => setSharingQuote(null)}
        targetLabel={sharingQuote?.quoteNumber ?? ''}
        targetType="QUOTATION"
        quotationId={sharingQuote?.id ?? null}
      />
      <LeadDrawer id={openLead} onClose={() => setOpenLead(null)} />
    </div>
  );
}

function ContactModal({ customerId, onClose }: { customerId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ name: '', nameKm: '', jobTitle: '', phone: '', email: '', isPrimary: false });
  const m = useMutation({
    mutationFn: () => api(`/crm/customers/${customerId}/contacts`, { method: 'POST', body: { ...f, nameKm: f.nameKm || null, jobTitle: f.jobTitle || null, phone: f.phone || null, email: f.email || null } }),
    onSuccess: () => (qc.invalidateQueries({ queryKey: ['crm', 'customer', customerId] }), onClose()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title="Add contact person"
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className={btnSecondary} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} disabled={!f.name.trim() || m.isPending} onClick={() => m.mutate()}>
            Save
          </button>
        </div>
      }
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {(
          [
            ['name', 'Name *'],
            ['nameKm', 'Name (Khmer)'],
            ['jobTitle', 'Job title'],
            ['phone', 'Phone'],
            ['email', 'Email'],
          ] as const
        ).map(([k, label]) => (
          <Field key={k} label={label}>
            <input className={fieldCls} value={f[k]} onChange={(e) => setF((p) => ({ ...p, [k]: e.target.value }))} />
          </Field>
        ))}
        <label className="flex items-center gap-2 self-end pb-2 text-xs">
          <input type="checkbox" checked={f.isPrimary} onChange={(e) => setF((p) => ({ ...p, isPrimary: e.target.checked }))} /> Primary contact
        </label>
      </div>
    </Modal>
  );
}
