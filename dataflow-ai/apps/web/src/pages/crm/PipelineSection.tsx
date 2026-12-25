import { VatChoice } from '@/components/commerce/VatChoice';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { EmptyState, ErrorState, Icon, Modal, Skeleton } from '@/components/ui';
import { api, downloadUrl, errorMessage } from '@/lib/api';
import { cx, fmtDate } from '@/lib/format';
import { toast } from '@/stores';
import { DocumentShareModal } from '@/components/documents/DocumentShareModal';
import {
  ActivityList,
  Chip,
  Drawer,
  Field,
  QUOTE_STATUS_CLS,
  SOURCE_LABEL,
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
  type Activity,
  type Opportunity,
  type Quotation,
  type Stage,
  type Task,
} from './crmShared';

interface PipelineResponse {
  stages: (Stage & { count: number; value: number })[];
  opportunities: Opportunity[];
}
interface OppDetail {
  opportunity: Opportunity & { stage: Stage };
  quotations: Quotation[];
  activities: Activity[];
  tasks: Task[];
  customer: { id: string; name: string; nameKm: string | null; phone: string | null } | null;
  lead: { id: string; name: string; source: string; createdAt: string } | null;
  order: { id: string; orderNumber: string; status: string; paymentStatus: string; grandTotal: number | null; paidAmount: number | null; invoiceDocumentId: string | null } | null;
  canReassign: boolean;
}

/** Moving into a stage with a requirement asks for the missing information first. */
interface PendingMove {
  opp: Opportunity;
  stage: Stage;
}

const OPEN_STAGE_PALETTE = [
  { bar: 'bg-sky-500', dot: 'bg-sky-500', pill: 'bg-sky-50 text-sky-700 border-sky-200' },
  { bar: 'bg-blue-600', dot: 'bg-blue-600', pill: 'bg-blue-50 text-blue-700 border-blue-200' },
  { bar: 'bg-indigo-600', dot: 'bg-indigo-600', pill: 'bg-indigo-50 text-indigo-700 border-indigo-200' },
  { bar: 'bg-amber-500', dot: 'bg-amber-500', pill: 'bg-amber-50 text-amber-700 border-amber-200' },
  { bar: 'bg-violet-600', dot: 'bg-violet-600', pill: 'bg-violet-50 text-violet-700 border-violet-200' },
];

function stageStyle(s: Stage, idx: number) {
  if (s.kind === 'WON') return { bar: 'bg-emerald-600', dot: 'bg-emerald-600', pill: 'bg-emerald-50 text-emerald-700 border-emerald-200' };
  if (s.kind === 'LOST') return { bar: 'bg-rose-500', dot: 'bg-rose-500', pill: 'bg-rose-50 text-rose-700 border-rose-200' };
  return OPEN_STAGE_PALETTE[idx % OPEN_STAGE_PALETTE.length];
}

function initialsOf(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? '')
    .join('') || 'D';
}

export function PipelineSection() {
  const t = useT();
  const lang = useLang();
  const me = useCrmMe();
  const qc = useQueryClient();
  const [owner, setOwner] = useState('');
  const [query, setQuery] = useState('');
  const [showLost, setShowLost] = useState(false);
  const [dragOppId, setDragOppId] = useState<string | null>(null);
  const [dropStageId, setDropStageId] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingMove | null>(null);
  const [creating, setCreating] = useState(false);

  const q = useQuery({ queryKey: ['crm', 'pipeline', owner], queryFn: () => api<PipelineResponse>('/crm/pipeline', { query: { ownerUserId: owner || undefined } }) });
  const move = useMutation({
    mutationFn: (v: { oppId: string; stageId: string; lossReason?: string; outcomeNote?: string }) => api(`/crm/opportunities/${v.oppId}/stage`, { method: 'POST', body: v }),
    onSuccess: () => (setPending(null), qc.invalidateQueries({ queryKey: ['crm'] })),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const canWrite = me.data?.viewer.canWrite ?? false;

  const requestMove = (opp: Opportunity, stage: Stage) => {
    if (opp.stageId === stage.id) return;
    if (stage.requirement === 'LOSS_REASON' || (stage.requirement === 'OUTCOME' && !opp.orderId)) setPending({ opp, stage });
    else move.mutate({ oppId: opp.id, stageId: stage.id });
  };

  const allStages = q.data?.stages ?? [];
  const visibleStages = showLost ? allStages : allStages.filter((s) => s.kind !== 'LOST');
  const lostCount = allStages.filter((s) => s.kind === 'LOST').reduce((sum, s) => sum + s.count, 0);
  const searchLower = query.trim().toLowerCase();
  const allOpps = (q.data?.opportunities ?? []).filter((o) => {
    if (!searchLower) return true;
    return (
      o.title.toLowerCase().includes(searchLower) ||
      (o.customer?.name ?? '').toLowerCase().includes(searchLower) ||
      (o.ownerUserName ?? '').toLowerCase().includes(searchLower)
    );
  });

  return (
    <div className="flex flex-col gap-4">
      {/* Modern Pipeline Toolbar */}
      <div className={cx(cardCls, 'flex flex-wrap items-center gap-2.5 p-3')}>
        <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
          <Icon name="search" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[18px] text-slate-400" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={lang === 'km' ? 'ស្វែងរកឱកាស ឬអតិថិជន…' : 'Search deals or customers…'}
            className="h-10 w-full rounded-xl border border-slate-200 bg-slate-50 pl-9 pr-3 text-sm text-slate-800 placeholder:text-slate-400 focus:border-blue-400 focus:bg-white focus:outline-none"
          />
        </div>
        {me.data?.viewer.seesAll && (
          <select aria-label={t('Owner')} value={owner} onChange={(e) => setOwner(e.target.value)} className={pillInput}>
            <option value="">{t('Owner')}: {t('All')}</option>
            {me.data.assignable.map((a) => (
              <option key={a.userId} value={a.userId}>
                {a.name}
              </option>
            ))}
          </select>
        )}
        <button
          type="button"
          onClick={() => setShowLost((v) => !v)}
          className={cx(
            'inline-flex h-10 items-center gap-1.5 rounded-xl border px-3.5 text-xs font-semibold transition-colors',
            showLost ? 'border-rose-200 bg-rose-50 text-rose-700' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50',
          )}
        >
          <Icon name={showLost ? 'visibility' : 'visibility_off'} className="text-[16px]" />
          {lang === 'km' ? `បាត់បង់ (${lostCount})` : `Lost (${lostCount})`}
        </button>
        {canWrite && (
          <button type="button" className={cx(btnPrimary, 'ml-auto')} onClick={() => setCreating(true)}>
            <Icon name="add" className="text-[18px]" /> {t('New opportunity')}
          </button>
        )}
      </div>

      {q.isLoading ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <Skeleton key={i} className="h-72 rounded-2xl" />
          ))}
        </div>
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <div className="overflow-x-auto pb-3">
          <div className="grid min-w-[1040px] grid-flow-col auto-cols-[minmax(240px,1fr)] gap-3">
            {visibleStages.map((s, si) => {
              const cards = allOpps.filter((o) => o.stageId === s.id);
              const style = stageStyle(s, si);
              const isDropTarget = dropStageId === s.id && dragOppId !== null;
              const stageSum = cards.reduce((acc, c) => acc + Number(c.value || 0), 0);
              return (
                <section
                  key={s.id}
                  aria-label={stageLabel(s, lang)}
                  onDragOver={(e) => {
                    if (!canWrite) return;
                    e.preventDefault();
                    setDropStageId(s.id);
                  }}
                  onDragLeave={() => {
                    if (dropStageId === s.id) setDropStageId(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDropStageId(null);
                    const oppId = e.dataTransfer.getData('text/plain') || dragOppId;
                    setDragOppId(null);
                    if (!oppId || !canWrite) return;
                    const opp = (q.data?.opportunities ?? []).find((x) => x.id === oppId);
                    if (opp && !(opp.stage?.kind === 'WON' && opp.orderId)) {
                      requestMove(opp, s);
                    }
                  }}
                  className={cx(
                    'flex min-h-[380px] flex-col overflow-hidden rounded-2xl border bg-slate-50/80 transition-colors',
                    isDropTarget ? 'border-blue-400 bg-blue-50/50 ring-2 ring-blue-200' : 'border-slate-200',
                  )}
                >
                  {/* Crisp 3px colored stage bar */}
                  <div className={cx('h-1 w-full', style.bar)} />

                  {/* Column Header */}
                  <header className="flex items-center justify-between gap-2 border-b border-slate-200/80 bg-white px-3.5 py-3">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className={cx('h-2.5 w-2.5 shrink-0 rounded-full', style.dot)} />
                      <h3 className="truncate text-sm font-bold text-slate-900">{stageLabel(s, lang)}</h3>
                      <span className={cx('shrink-0 rounded-md border px-1.5 py-0.5 font-code-mono text-[11px] font-bold leading-none', style.pill)}>
                        {cards.length}
                      </span>
                    </div>
                    <div className="shrink-0 text-right">
                      <div className="font-code-mono text-xs font-bold text-slate-800">{money(stageSum)}</div>
                      <div className="text-[10px] font-medium text-slate-400">{s.probabilityPct}%</div>
                    </div>
                  </header>

                  {/* Cards List */}
                  <div className="flex flex-1 flex-col gap-2.5 p-2.5">
                    {cards.map((o) => {
                      const prev = allStages[allStages.findIndex((x) => x.id === s.id) - 1];
                      const next = allStages[allStages.findIndex((x) => x.id === s.id) + 1];
                      const locked = s.kind === 'WON' && !!o.orderId;
                      const isOverdue = Boolean(o.nextFollowUpAt && new Date(o.nextFollowUpAt).getTime() < Date.now());
                      const customerTitle = o.customer?.name ?? o.title;
                      return (
                        <article
                          key={o.id}
                          draggable={canWrite && !locked}
                          onDragStart={(e) => {
                            setDragOppId(o.id);
                            e.dataTransfer.setData('text/plain', o.id);
                            e.dataTransfer.effectAllowed = 'move';
                          }}
                          onDragEnd={() => {
                            setDragOppId(null);
                            setDropStageId(null);
                          }}
                          className={cx(
                            'group rounded-xl border border-slate-200 bg-white p-3.5 transition-all hover:border-blue-300',
                            canWrite && !locked && 'cursor-grab active:cursor-grabbing',
                            dragOppId === o.id && 'opacity-50',
                          )}
                        >
                          <button type="button" className="block w-full text-left" onClick={() => setOpenId(o.id)}>
                            <div className="flex items-start gap-2.5">
                              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-xs font-bold text-blue-700">
                                {initialsOf(customerTitle)}
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="truncate text-sm font-bold text-slate-900 group-hover:text-blue-700">{customerTitle}</div>
                                <div className="truncate text-xs text-slate-500">{o.title}</div>
                              </div>
                            </div>

                            <div className="mt-3 flex items-center justify-between gap-2">
                              <span className="rounded-lg bg-emerald-50 px-2 py-0.5 font-code-mono text-sm font-bold text-emerald-700">
                                {money(o.value, o.currency)}
                              </span>
                              <span className="inline-flex items-center gap-1 truncate text-[11px] font-medium text-slate-500">
                                <Icon name="person" className="text-[14px] text-slate-400" />
                                {o.ownerUserName ?? '—'}
                              </span>
                            </div>

                            {(o.nextFollowUpAt || o.orderId) && (
                              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                                {o.nextFollowUpAt && (
                                  <span
                                    className={cx(
                                      'inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-semibold',
                                      isOverdue ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-700',
                                    )}
                                  >
                                    <Icon name="event" className="text-[13px]" />
                                    {fmtDate(o.nextFollowUpAt)}
                                  </span>
                                )}
                                {o.orderId && (
                                  <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                                    <Icon name="shopping_cart" className="text-[13px]" />
                                    {lang === 'km' ? 'មានការបញ្ជាទិញ' : 'Order'}
                                  </span>
                                )}
                              </div>
                            )}
                          </button>

                          {canWrite && !locked && (
                            <div className="mt-3 flex items-center justify-between gap-1.5 border-t border-slate-100 pt-2.5">
                              <button
                                type="button"
                                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-600 transition-colors hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 disabled:opacity-35"
                                disabled={!prev || move.isPending}
                                onClick={() => prev && requestMove(o, prev)}
                                aria-label={`Move ${o.title} to ${prev?.name ?? ''}`}
                              >
                                <Icon name="chevron_left" className="text-[16px]" />
                              </button>
                              <select
                                aria-label={`Stage for ${o.title}`}
                                className="h-7 min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2 text-xs font-medium text-slate-700 focus:border-blue-400 focus:bg-white focus:outline-none"
                                value={s.id}
                                onChange={(e) => requestMove(o, allStages.find((x) => x.id === e.target.value)!)}
                              >
                                {allStages.map((x) => (
                                  <option key={x.id} value={x.id}>
                                    {stageLabel(x, lang)}
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-600 transition-colors hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 disabled:opacity-35"
                                disabled={!next || move.isPending}
                                onClick={() => next && requestMove(o, next)}
                                aria-label={`Move ${o.title} to ${next?.name ?? ''}`}
                              >
                                <Icon name="chevron_right" className="text-[16px]" />
                              </button>
                            </div>
                          )}
                        </article>
                      );
                    })}

                    {!cards.length && (
                      <div className="flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-slate-200/90 px-3 py-8 text-center">
                        <span className="text-xs font-medium text-slate-400">
                          {isDropTarget
                            ? lang === 'km'
                              ? 'ទម្លាក់នៅទីនេះ'
                              : 'Drop here'
                            : lang === 'km'
                              ? 'គ្មានឱកាសលក់'
                              : 'No deals'}
                        </span>
                        {canWrite && s.kind === 'OPEN' && !isDropTarget && (
                          <button
                            type="button"
                            onClick={() => setCreating(true)}
                            className="mt-2 inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-xs font-semibold text-blue-600 ring-1 ring-slate-200 transition-colors hover:bg-blue-50 hover:ring-blue-200"
                          >
                            <Icon name="add" className="text-[14px]" /> {lang === 'km' ? 'បន្ថែម' : 'Add'}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </section>
              );
            })}
          </div>
        </div>
      )}
      {!q.isLoading && !q.isError && !(q.data?.opportunities.length ?? 0) && (
        <EmptyState icon="view_kanban" title="No opportunities yet" description="Convert a qualified lead, or create an opportunity for an existing customer." />
      )}

      <StageRequirementModal pending={pending} onClose={() => setPending(null)} onSubmit={(v) => pending && move.mutate({ oppId: pending.opp.id, stageId: pending.stage.id, ...v })} busy={move.isPending} />
      <NewOpportunityModal open={creating} onClose={() => setCreating(false)} />
      <OpportunityDrawer id={openId} onClose={() => setOpenId(null)} />
    </div>
  );
}

function StageRequirementModal({ pending, onClose, onSubmit, busy }: { pending: PendingMove | null; onClose: () => void; onSubmit: (v: { lossReason?: string; outcomeNote?: string }) => void; busy: boolean }) {
  const [text, setText] = useState('');
  const isLoss = pending?.stage.requirement === 'LOSS_REASON';
  return (
    <Modal
      open={!!pending}
      onClose={onClose}
      title={isLoss ? 'Why was this opportunity lost?' : 'Document the outcome'}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className={btnSecondary} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} disabled={busy || text.trim().length < (isLoss ? 2 : 5)} onClick={() => (onSubmit(isLoss ? { lossReason: text } : { outcomeNote: text }), setText(''))}>
            Move to {pending?.stage.name}
          </button>
        </div>
      }
    >
      {isLoss ? (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-1.5">
            {['Price too high', 'Bought from competitor', 'No budget', 'No response', 'Product not available'].map((r) => (
              <button key={r} type="button" className={cx('rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1', text === r ? 'bg-indigo-600 text-white ring-indigo-600' : 'bg-white text-slate-700 ring-slate-200')} onClick={() => setText(r)}>
                {r}
              </button>
            ))}
          </div>
          <input aria-label="Loss reason" className={fieldCls} value={text} onChange={(e) => setText(e.target.value)} placeholder="Or type the reason" />
        </div>
      ) : (
        <div className="space-y-2 text-xs text-slate-600">
          <p>
            The usual way to win is to <b>accept a quotation</b>, which creates the sales order. If the sale happened another way (e.g. a POS order already made), describe it here. This
            note does not create an order or revenue.
          </p>
          <textarea aria-label="Outcome note" className={areaCls} rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. Customer paid in shop, POS order ORD-00123" />
        </div>
      )}
    </Modal>
  );
}

interface ProductOption {
  id: string;
  name: string;
  sku: string;
  sellingPrice: number;
}
function useProducts(enabled: boolean) {
  return useQuery({ queryKey: ['crm', 'products'], queryFn: () => api<{ items: ProductOption[] }>('/commerce/products'), enabled, staleTime: 60_000 });
}

function NewOpportunityModal({ open, onClose, presetCustomer }: { open: boolean; onClose: () => void; presetCustomer?: { id: string; name: string } }) {
  const t = useT();
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [customer, setCustomer] = useState<{ id: string; name: string } | null>(presetCustomer ?? null);
  const [title, setTitle] = useState('');
  const [value, setValue] = useState('');
  const [close, setClose] = useState('');
  const customersQ = useQuery({
    queryKey: ['crm', 'customer-pick', search],
    queryFn: () => api<{ items: { id: string; name: string; phone: string | null }[] }>('/crm/customers', { query: { q: search || undefined, take: 20 } }),
    enabled: open && !presetCustomer,
  });
  const m = useMutation({
    mutationFn: () => api('/crm/opportunities', { method: 'POST', body: { title, customerId: (presetCustomer ?? customer)!.id, value: value ? Number(value) : 0, expectedCloseDate: close || null } }),
    onSuccess: () => {
      toast.success('Opportunity created');
      qc.invalidateQueries({ queryKey: ['crm'] });
      setTitle('');
      setValue('');
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const chosen = presetCustomer ?? customer;
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('New opportunity')}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className={btnSecondary} onClick={onClose}>
            {t('Cancel')}
          </button>
          <button type="button" className={btnPrimary} disabled={!chosen || !title.trim() || m.isPending} onClick={() => m.mutate()}>
            {t('Save')}
          </button>
        </div>
      }
    >
      <div className="space-y-3">
        {presetCustomer ? (
          <div className="text-xs">
            Customer: <b>{presetCustomer.name}</b>
          </div>
        ) : (
          <Field label="Customer *">
            {customer ? (
              <div className="flex items-center justify-between rounded-xl bg-indigo-50 px-3 py-2 text-xs">
                <b>{customer.name}</b>
                <button type="button" className={btnGhost} onClick={() => setCustomer(null)}>
                  Change
                </button>
              </div>
            ) : (
              <>
                <input className={fieldCls} placeholder="Search customers by name or phone" value={search} onChange={(e) => setSearch(e.target.value)} />
                <ul className="mt-1 max-h-40 overflow-y-auto rounded-xl ring-1 ring-slate-100">
                  {(customersQ.data?.items ?? []).map((c) => (
                    <li key={c.id}>
                      <button type="button" className="w-full px-3 py-1.5 text-left text-xs hover:bg-slate-50" onClick={() => setCustomer(c)}>
                        {c.name} <span className="text-slate-500">{c.phone}</span>
                      </button>
                    </li>
                  ))}
                  {customersQ.data && !customersQ.data.items.length && <li className="px-3 py-2 text-[11px] text-slate-500">No customers in your scope match. Create the customer first.</li>}
                </ul>
              </>
            )}
          </Field>
        )}
        <Field label="Title *">
          <input className={fieldCls} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Monthly office supply" />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Value (USD)">
            <input className={fieldCls} type="number" min={0} value={value} onChange={(e) => setValue(e.target.value)} />
          </Field>
          <Field label="Expected close">
            <input className={fieldCls} type="date" value={close} onChange={(e) => setClose(e.target.value)} />
          </Field>
        </div>
      </div>
    </Modal>
  );
}
export { NewOpportunityModal };

function QuotationModal({ open, onClose, opp }: { open: boolean; onClose: () => void; opp: Opportunity }) {
  const t = useT();
  const qc = useQueryClient();
  const productsQ = useProducts(open);
  const [lines, setLines] = useState<{ productId: string | null; name: string; quantity: number; unitPrice: number }[]>(() =>
    opp.products.length ? opp.products.map((p) => ({ productId: p.productId ?? null, name: p.name, quantity: p.quantity, unitPrice: p.unitPrice })) : [{ productId: null, name: '', quantity: 1, unitPrice: 0 }],
  );
  const [tax, setTax] = useState(10);
  const [validUntil, setValidUntil] = useState(() => new Date(Date.now() + 14 * 86400_000).toISOString().slice(0, 10));
  const [notes, setNotes] = useState('');
  const sub = lines.reduce((s, l) => s + l.quantity * l.unitPrice, 0);
  const m = useMutation({
    mutationFn: () => api(`/crm/opportunities/${opp.id}/quotations`, { method: 'POST', body: { items: lines, taxRatePct: tax, validUntil, notes: notes || null } }),
    onSuccess: () => (toast.success('Quotation drafted'), qc.invalidateQueries({ queryKey: ['crm'] }), onClose()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const setLine = (i: number, patch: Partial<(typeof lines)[number]>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  return (
    <Modal
      open={open}
      onClose={onClose}
      wide
      title={t('New quotation')}
      footer={
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-slate-600">
            Subtotal {money(sub)} · VAT {tax}% · <b>Total {money(sub * (1 + tax / 100))}</b>
          </span>
          <div className="flex gap-2">
            <button type="button" className={btnSecondary} onClick={onClose}>
              {t('Cancel')}
            </button>
            <button type="button" className={btnPrimary} disabled={m.isPending || !lines.length || lines.some((l) => !l.name.trim() || l.quantity < 1)} onClick={() => m.mutate()}>
              {t('Save')}
            </button>
          </div>
        </div>
      }
    >
      <div className="space-y-2">
        {lines.map((l, i) => (
          <div key={i} className="grid grid-cols-12 items-end gap-2">
            <Field label="Product" className="col-span-5">
              <select
                className={fieldCls}
                value={l.productId ?? ''}
                onChange={(e) => {
                  const p = productsQ.data?.items.find((x) => x.id === e.target.value);
                  setLine(i, p ? { productId: p.id, name: p.name, unitPrice: p.sellingPrice } : { productId: null });
                }}
              >
                <option value="">Custom item</option>
                {(productsQ.data?.items ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.sku})
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Description" className="col-span-3">
              <input className={fieldCls} value={l.name} onChange={(e) => setLine(i, { name: e.target.value })} />
            </Field>
            <Field label="Qty" className="col-span-1">
              <input className={fieldCls} type="number" min={1} value={l.quantity} onChange={(e) => setLine(i, { quantity: Math.max(1, Number(e.target.value) || 1) })} />
            </Field>
            <Field label="Unit price" className="col-span-2">
              <input className={fieldCls} type="number" min={0} step="0.01" value={l.unitPrice} onChange={(e) => setLine(i, { unitPrice: Math.max(0, Number(e.target.value) || 0) })} />
            </Field>
            <button type="button" className={cx(btnGhost, 'col-span-1 mb-0.5')} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} aria-label="Remove line" disabled={lines.length === 1}>
              <Icon name="delete" className="text-[16px]" />
            </button>
          </div>
        ))}
        <button type="button" className={btnGhost} onClick={() => setLines((ls) => [...ls, { productId: null, name: '', quantity: 1, unitPrice: 0 }])}>
          <Icon name="add" className="text-[16px]" /> Add line
        </button>
        <div className="grid grid-cols-3 gap-3 pt-2">
          <Field label="VAT %">
            <VatChoice value={tax} onChange={setTax} className={fieldCls} />
          </Field>
          <Field label="Valid until">
            <input className={fieldCls} type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} />
          </Field>
          <Field label="Notes">
            <input className={fieldCls} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
        </div>
      </div>
    </Modal>
  );
}

export function OpportunityDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const t = useT();
  const lang = useLang();
  const me = useCrmMe();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['crm', 'opportunity', id], queryFn: () => api<OppDetail>(`/crm/opportunities/${id}`), enabled: !!id });
  const [quoting, setQuoting] = useState(false);
  const [accepting, setAccepting] = useState<Quotation | null>(null);
  const [sharingQuote, setSharingQuote] = useState<Quotation | null>(null);
  const [selectedQuoteTplId, setSelectedQuoteTplId] = useState('');
  const [note, setNote] = useState('');
  const [followUp, setFollowUp] = useState('');
  const refresh = () => qc.invalidateQueries({ queryKey: ['crm'] });
  const err = (e: unknown) => toast.error(errorMessage(e));
  const quoteTemplatesQ = useQuery({
    queryKey: ['doc-studio', 'quotation-templates'],
    queryFn: () => api<{ items: { id: string; name: string; nameKm: string | null; docType: string; paperSize: string }[] }>('/documents/templates'),
    enabled: !!id,
  });
  const quoteTemplates = (quoteTemplatesQ.data?.items ?? []).filter((tpl) => tpl.docType === 'QUOTATION');
  const quoteStatus = useMutation({ mutationFn: (v: { id: string; status: string; rejectReason?: string }) => api(`/crm/quotations/${v.id}`, { method: 'PATCH', body: v }), onSuccess: refresh, onError: err });
  const pdf = useMutation({
    mutationFn: (qid: string) =>
      api<{ document: { id: string } }>(`/crm/quotations/${qid}/document`, {
        method: 'POST',
        body: { templateId: selectedQuoteTplId || undefined, regenerate: true },
      }),
    onSuccess: (r) => (refresh(), downloadUrl(`/documents/documents/${r.document.id}/pdf`)),
    onError: err,
  });
  const accept = useMutation({
    mutationFn: (v: { id: string; generateInvoice: boolean }) => api<{ order: { orderNumber: string }; created: boolean }>(`/crm/quotations/${v.id}/accept`, { method: 'POST', body: { customerAccepted: true, generateInvoice: v.generateInvoice } }),
    onSuccess: (r) => (toast.success(r.created ? `Sales order ${r.order.orderNumber} created` : `Already accepted — order ${r.order.orderNumber}`), setAccepting(null), refresh()),
    onError: err,
  });
  const log = useMutation({ mutationFn: () => api(`/crm/opportunities/${id}/activities`, { method: 'POST', body: { type: 'NOTE', body: note } }), onSuccess: () => (setNote(''), refresh()), onError: err });
  const task = useMutation({
    mutationFn: () => api('/crm/tasks', { method: 'POST', body: { type: 'FOLLOW_UP', title: `Follow up: ${q.data?.opportunity.title}`, dueAt: new Date(followUp).toISOString(), opportunityId: id } }),
    onSuccess: () => (toast.success('Follow-up scheduled'), setFollowUp(''), refresh()),
    onError: err,
  });
  const assign = useMutation({ mutationFn: (ownerUserId: string) => api(`/crm/opportunities/${id}/assign`, { method: 'POST', body: { ownerUserId } }), onSuccess: refresh, onError: err });

  const d = q.data;
  const o = d?.opportunity;
  const canWrite = me.data?.viewer.canWrite ?? false;
  const isOpen = o?.stage.kind === 'OPEN';

  return (
    <Drawer open={!!id} onClose={onClose} title={o?.title ?? 'Opportunity'}>
      {q.isLoading ? (
        <Skeleton className="h-40" />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : o && d ? (
        <div className="space-y-4 text-xs">
          <div className={cx(cardCls, 'space-y-1.5 p-4')}>
            <div className="flex flex-wrap items-center gap-2">
              <Chip cls={o.stage.kind === 'WON' ? 'bg-emerald-50 text-emerald-700' : o.stage.kind === 'LOST' ? 'bg-slate-100 text-slate-600' : 'bg-indigo-50 text-indigo-700'}>{stageLabel(o.stage, lang)}</Chip>
              <span className="text-lg font-bold text-slate-900">{money(o.value, o.currency)}</span>
              <span className="text-slate-500">{o.probabilityPct}% probability</span>
            </div>
            {d.customer && (
              <div>
                Customer:{' '}
                <Link to={`/app/crm/customers/${d.customer.id}`} className="font-bold text-indigo-700 hover:underline">
                  {d.customer.name}
                </Link>
                {d.customer.phone ? ` · ${d.customer.phone}` : ''}
              </div>
            )}
            {d.lead && (
              <div className="text-slate-500">
                From lead {d.lead.name} · {SOURCE_LABEL[d.lead.source] ?? d.lead.source} · {fmtDate(d.lead.createdAt)}
              </div>
            )}
            {o.expectedCloseDate && <div className="text-slate-500">Expected close {fmtDate(o.expectedCloseDate)}</div>}
            {o.lossReason && <div className="text-rose-700">Lost: {o.lossReason}</div>}
            {o.outcomeNote && <div className="text-emerald-800">Outcome: {o.outcomeNote}</div>}
            <div className="flex items-center gap-2 pt-1">
              <span className="text-slate-500">{t('Owner')}:</span>
              {d.canReassign && me.data ? (
                <select aria-label="Owner" className="h-7 rounded-full border border-slate-200 px-2 text-[11px]" value={o.ownerUserId ?? ''} onChange={(e) => e.target.value && assign.mutate(e.target.value)}>
                  {!o.ownerUserId && <option value="">{t('Unassigned')}</option>}
                  {me.data.assignable.map((a) => (
                    <option key={a.userId} value={a.userId}>
                      {a.name}
                    </option>
                  ))}
                </select>
              ) : (
                <b>{o.ownerUserName ?? t('Unassigned')}</b>
              )}
            </div>
          </div>

          {d.order && (
            <div className="rounded-2xl bg-emerald-50 p-3 text-emerald-900 ring-1 ring-emerald-200">
              <Icon name="shopping_cart" className="mr-1 align-middle text-[16px]" />
              Sales order <b>{d.order.orderNumber}</b> · {d.order.status.toLowerCase()} · payment {d.order.paymentStatus.toLowerCase()}
              {d.order.grandTotal !== null && ` · ${money(d.order.grandTotal)} (paid ${money(d.order.paidAmount)})`}.{' '}
              <Link to="/app/commerce" className="font-bold underline">
                Open in Sales & Commerce
              </Link>
            </div>
          )}

          <section className={cardCls}>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-2.5">
              <h3 className="font-bold text-slate-900">{t('Quotations')}</h3>
              <div className="flex flex-wrap items-center gap-1.5">
                <Link
                  to={`/app/documents/designer/new?docType=QUOTATION&returnTo=${encodeURIComponent('/app/crm/pipeline')}`}
                  className={btnGhost}
                  title={lang === 'km' ? 'រចនាគំរូសម្រង់តម្លៃផ្ទាល់ខ្លួន' : 'Design your own quotation template'}
                >
                  <Icon name="design_services" className="text-[15px]" /> {lang === 'km' ? 'រចនាគំរូ' : 'Design Template'}
                </Link>
                {canWrite && isOpen && (
                  <button type="button" className={btnSecondary} onClick={() => setQuoting(true)}>
                    <Icon name="request_quote" className="text-[16px]" /> {t('New quotation')}
                  </button>
                )}
              </div>
            </div>
            {quoteTemplates.length > 0 && d.quotations.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/70 px-4 py-2 text-xs">
                <span className="inline-flex items-center gap-1 font-semibold text-slate-600">
                  <Icon name="layers" className="text-[15px] text-primary" /> {lang === 'km' ? 'គំរូ PDF សម្រង់តម្លៃ៖' : 'PDF Template:'}
                </span>
                <div className="flex items-center gap-1.5">
                  <select
                    value={selectedQuoteTplId}
                    onChange={(e) => setSelectedQuoteTplId(e.target.value)}
                    className="h-8 rounded-full border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700"
                  >
                    <option value="">{lang === 'km' ? 'គំរូលំនាំដើម (Standard Bilingual)' : 'Default (Standard Bilingual)'}</option>
                    {quoteTemplates.map((tpl) => (
                      <option key={tpl.id} value={tpl.id}>
                        {lang === 'km' && tpl.nameKm ? tpl.nameKm : tpl.name} ({tpl.paperSize})
                      </option>
                    ))}
                  </select>
                  <Link
                    to="/app/commerce?tab=templates"
                    className="inline-flex h-8 items-center gap-1 rounded-full bg-white px-2.5 text-[11px] font-bold text-primary ring-1 ring-slate-200 hover:bg-indigo-50"
                  >
                    <Icon name="auto_awesome_mosaic" className="text-[14px]" /> {lang === 'km' ? 'មើលគំរូទាំងអស់' : 'Browse'}
                  </Link>
                </div>
              </div>
            )}
            {!d.quotations.length ? (
              <p className="p-4 text-slate-500">No quotation yet.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {d.quotations.map((qt) => (
                  <li key={qt.id} className="space-y-1.5 p-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <b>{qt.quoteNumber}</b>
                      <Chip cls={QUOTE_STATUS_CLS[qt.status]}>{qt.status.toLowerCase()}</Chip>
                      <span className="ml-auto font-bold">{money(qt.grandTotal, qt.currency)}</span>
                    </div>
                    <div className="text-slate-500">
                      {qt.items.map((i) => `${i.quantity}× ${i.name}`).join(', ')} {qt.validUntil ? `· valid until ${fmtDate(qt.validUntil)}` : ''}
                    </div>
                    {canWrite && (
                      <div className="flex flex-wrap gap-1.5">
                        <button type="button" className={btnGhost} disabled={pdf.isPending} onClick={() => pdf.mutate(qt.id)}>
                          <Icon name="picture_as_pdf" className="text-[15px]" /> PDF
                        </button>
                        {qt.status !== 'DRAFT' && qt.status !== 'EXPIRED' && (
                          <button type="button" className={btnGhost} onClick={() => setSharingQuote(qt)}>
                            <Icon name="share" className="text-[15px]" /> Share Link
                          </button>
                        )}
                        {qt.status === 'DRAFT' && (
                          <button type="button" className={btnGhost} onClick={() => quoteStatus.mutate({ id: qt.id, status: 'SENT' })}>
                            <Icon name="send" className="text-[15px]" /> Mark sent
                          </button>
                        )}
                        {qt.status === 'ACCEPTED' && !qt.orderId && (
                          // Accepted on the customer's link before orders were made automatically: finish it here.
                          <button type="button" className={btnPrimary} onClick={() => setAccepting(qt)}>
                            <Icon name="point_of_sale" className="text-[15px]" /> {t('Make the sale')}
                          </button>
                        )}
                        {(qt.status === 'ACCEPTED' || qt.orderId) && (
                          <Link to="/app/commerce?tab=quotations" className={btnGhost}>
                            <Icon name="request_quote" className="text-[15px]" /> {t('Manage in Quotations')}
                          </Link>
                        )}
                        {(qt.status === 'DRAFT' || qt.status === 'SENT') && (
                          <>
                            <button type="button" className={btnPrimary} onClick={() => setAccepting(qt)}>
                              <Icon name="task_alt" className="text-[15px]" /> {t('Customer accepted')}
                            </button>
                            <button type="button" className={btnGhost} onClick={() => quoteStatus.mutate({ id: qt.id, status: 'REJECTED', rejectReason: window.prompt('Why did the customer reject it?') ?? undefined })}>
                              Rejected
                            </button>
                          </>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {canWrite && (
            <div className={cx(cardCls, 'space-y-2 p-4')}>
              <div className="flex gap-2">
                <input aria-label="Follow-up date" type="datetime-local" className={fieldCls} value={followUp} onChange={(e) => setFollowUp(e.target.value)} />
                <button type="button" className={btnSecondary} disabled={!followUp || task.isPending} onClick={() => task.mutate()}>
                  <Icon name="alarm_add" className="text-[16px]" /> Follow-up
                </button>
              </div>
              <textarea aria-label="Note" className={areaCls} rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a note" />
              <div className="flex justify-end">
                <button type="button" className={btnPrimary} disabled={!note.trim() || log.isPending} onClick={() => log.mutate()}>
                  {t('Log activity')}
                </button>
              </div>
            </div>
          )}

          {d.tasks.length > 0 && (
            <div>
              <h3 className="mb-2 font-bold text-slate-900">{t('Tasks & Follow-ups')}</h3>
              <ul className="space-y-1">
                {d.tasks.map((tk) => (
                  <li key={tk.id} className="flex justify-between rounded-xl bg-white px-3 py-2 ring-1 ring-slate-200/70">
                    <span className={tk.status !== 'OPEN' ? 'text-slate-400 line-through' : ''}>{tk.title}</span>
                    <span className="text-slate-500">{tk.dueAt ? fmtDate(tk.dueAt) : ''}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div>
            <h3 className="mb-2 font-bold text-slate-900">{t('Timeline')}</h3>
            <ActivityList items={d.activities} />
          </div>

          {quoting && <QuotationModal open={quoting} onClose={() => setQuoting(false)} opp={o} />}
          <AcceptModal quotation={accepting} onClose={() => setAccepting(null)} busy={accept.isPending} onConfirm={(generateInvoice) => accepting && accept.mutate({ id: accepting.id, generateInvoice })} />
          <DocumentShareModal
            open={Boolean(sharingQuote)}
            onClose={() => setSharingQuote(null)}
            targetLabel={sharingQuote?.quoteNumber ?? ''}
            targetType="QUOTATION"
            quotationId={sharingQuote?.id ?? null}
          />
        </div>
      ) : null}
    </Drawer>
  );
}

function AcceptModal({ quotation, onClose, onConfirm, busy }: { quotation: Quotation | null; onClose: () => void; onConfirm: (generateInvoice: boolean) => void; busy: boolean }) {
  const [invoice, setInvoice] = useState(true);
  return (
    <Modal
      open={!!quotation}
      onClose={onClose}
      title="Customer accepted the quotation?"
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className={btnSecondary} onClick={onClose}>
            Not yet
          </button>
          <button type="button" className={btnPrimary} disabled={busy} onClick={() => onConfirm(invoice)}>
            Create sales order
          </button>
        </div>
      }
    >
      <div className="space-y-3 text-xs text-slate-700">
        <p>
          This creates <b>one confirmed sales order</b> for {quotation?.quoteNumber} ({money(quotation?.grandTotal ?? null, quotation?.currency)}) in Sales & Commerce, deducts stock and marks the
          opportunity as Won. Payments are then recorded on the order as usual. Pressing this twice never creates a second order.
        </p>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={invoice} onChange={(e) => setInvoice(e.target.checked)} /> Issue the sales invoice now (Document Studio)
        </label>
      </div>
    </Modal>
  );
}
