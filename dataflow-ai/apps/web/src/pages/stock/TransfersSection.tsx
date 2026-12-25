import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { EmptyState, ErrorState, Icon, Modal, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx, fmtDateTime, fmtInt } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast, useAuth } from '@/stores';
import { useProducts } from './OverviewSection';
import {
  TRANSFER_STATUS_META,
  TransferStatusPill,
  btnDanger,
  btnPrimary,
  btnSecondary,
  cardCls,
  Field,
  fieldCls,
  money,
  openPrintWindow,
  transferNoteHtml,
  useCompanyRole,
  type StockMatrix,
  type Transfer,
  type TransferStatus,
  type TransferSummary,
  type Warehouse,
} from './stockShared';

const TABS: { key: string; statuses?: TransferStatus[]; en: string; km: string }[] = [
  { key: 'open', statuses: ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'IN_TRANSIT', 'PARTIALLY_RECEIVED'], en: 'Open', km: 'កំពុងដំណើរការ' },
  { key: 'PENDING_APPROVAL', statuses: ['PENDING_APPROVAL'], en: 'Pending approval', km: 'រង់ចាំអនុម័ត' },
  { key: 'APPROVED', statuses: ['APPROVED'], en: 'Ready to dispatch', km: 'រួចរាល់ដឹក' },
  { key: 'IN_TRANSIT', statuses: ['IN_TRANSIT', 'PARTIALLY_RECEIVED'], en: 'In transit', km: 'កំពុងដឹក' },
  { key: 'RECEIVED', statuses: ['RECEIVED'], en: 'Received', km: 'បានទទួល' },
  { key: 'closed', statuses: ['REJECTED', 'CANCELLED'], en: 'Rejected / cancelled', km: 'បដិសេធ / លុបចោល' },
  { key: 'all', en: 'All', km: 'ទាំងអស់' },
];

export function TransfersSection({ warehouses }: { warehouses: Warehouse[] }) {
  const { t, km } = useI18n();
  const { company, canWrite } = useCompanyRole();
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState('open');
  const [q, setQ] = useState('');
  const openId = params.get('id');
  const isNew = params.get('new') === '1';
  const statuses = TABS.find((x) => x.key === tab)?.statuses;

  const listQ = useQuery({
    queryKey: ['stock', 'transfers', company?.id, tab, q],
    queryFn: () =>
      api<{ items: TransferSummary[]; statusCounts: Record<string, number> }>('/commerce/stock-transfers', {
        query: { status: statuses?.join(','), q: q || undefined, limit: 200 },
      }),
    enabled: Boolean(company?.id),
  });
  const counts = listQ.data?.statusCounts ?? {};
  const countFor = (s?: TransferStatus[]) => (s ? s.reduce((n, x) => n + (counts[x] ?? 0), 0) : Object.values(counts).reduce((a, b) => a + b, 0));

  const closeModal = () => {
    const next = new URLSearchParams(params);
    next.delete('id');
    next.delete('new');
    next.delete('product');
    setParams(next);
  };

  return (
    <section className={cardCls}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 p-4">
        <div>
          <h2 className="text-base font-bold text-slate-900">{t('Stock transfers', 'ការផ្ទេរស្តុក')}</h2>
          <p className="text-[12px] text-slate-500">{t('Request → approve (when policy requires) → dispatch → receive.', 'ស្នើ → អនុម័ត (បើត្រូវការ) → ដឹក → ទទួល។')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input className={cx(fieldCls, 'w-64')} value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Transfer #, product or reason', 'លេខផ្ទេរ ផលិតផល ឬមូលហេតុ')} aria-label={t('Search transfers', 'ស្វែងរក')} />
          {canWrite && (
            <button type="button" className={btnPrimary} onClick={() => setParams({ new: '1' })}>
              <Icon name="add" className="text-[18px]" /> {t('New transfer', 'ផ្ទេរថ្មី')}
            </button>
          )}
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5 border-b border-slate-100 px-4 py-2" role="tablist">
        {TABS.map((x) => (
          <button
            key={x.key}
            type="button"
            role="tab"
            aria-selected={tab === x.key}
            onClick={() => setTab(x.key)}
            className={cx('inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-[12px] font-semibold', tab === x.key ? 'bg-slate-900 text-white' : 'bg-slate-50 text-slate-600 hover:bg-slate-100')}
          >
            {km ? x.km : x.en}
            <span className={cx('rounded-full px-1.5 text-[11px]', tab === x.key ? 'bg-white/20' : 'bg-white text-slate-500')}>{countFor(x.statuses)}</span>
          </button>
        ))}
      </div>

      {listQ.isError ? (
        <div className="p-4">
          <ErrorState error={listQ.error} onRetry={() => listQ.refetch()} />
        </div>
      ) : !listQ.data ? (
        <div className="space-y-2 p-4">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-10" />
          ))}
        </div>
      ) : (listQ.data?.items.length ?? 0) === 0 ? (
        <EmptyState icon="local_shipping" title={t('No transfers here yet', 'មិនទាន់មានការផ្ទេរ')} description={t('Create a transfer to move stock between warehouses.', 'បង្កើតការផ្ទេរ ដើម្បីផ្លាស់ទីស្តុករវាងឃ្លាំង។')} />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-sm">
            <thead>
              <tr className="bg-slate-50 text-left text-[11px] uppercase tracking-wide text-slate-500">
                <th className="px-4 py-2.5">{t('Transfer #', 'លេខ')}</th>
                <th className="px-3 py-2.5">{t('Route', 'ផ្លូវ')}</th>
                <th className="px-3 py-2.5 text-right">{t('Qty', 'ចំនួន')}</th>
                <th className="px-3 py-2.5 text-right">{t('Value', 'តម្លៃ')}</th>
                <th className="px-3 py-2.5">{t('Status', 'ស្ថានភាព')}</th>
                <th className="px-3 py-2.5">{t('Requested', 'ស្នើដោយ')}</th>
              </tr>
            </thead>
            <tbody>
              {listQ.data!.items.map((x) => (
                <tr key={x.id} className="cursor-pointer border-t border-slate-100 hover:bg-blue-50/40" onClick={() => setParams({ id: x.id })}>
                  <td className="px-4 py-2.5">
                    <button type="button" className="font-mono font-semibold text-blue-700 hover:underline" onClick={() => setParams({ id: x.id })}>
                      {x.transferNumber}
                    </button>
                    {x.reason && <div className="max-w-[240px] truncate text-[11px] text-slate-500">{x.reason}</div>}
                  </td>
                  <td className="px-3 py-2.5">
                    <span className="font-semibold">{x.fromWarehouse.name}</span> <Icon name="arrow_forward" className="mx-1 align-middle text-[14px] text-slate-400" />{' '}
                    <span className="font-semibold">{x.toWarehouse.name}</span>
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono">{fmtInt(x.totalQty)}</td>
                  <td className="px-3 py-2.5 text-right font-mono">{money(x.totalValue)}</td>
                  <td className="px-3 py-2.5">
                    <TransferStatusPill status={x.status} km={km} />
                  </td>
                  <td className="px-3 py-2.5 text-[12px] text-slate-600">
                    {x.requestedByName}
                    <div className="text-[11px] text-slate-400">{fmtDateTime(x.createdAt)}</div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {isNew && <NewTransferModal warehouses={warehouses} initialProductId={params.get('product')} onClose={closeModal} onCreated={(id) => setParams({ id })} />}
      {openId && <TransferDetailModal id={openId} onClose={closeModal} />}
    </section>
  );
}

// ───────────────────────── New transfer ─────────────────────────

function NewTransferModal({
  warehouses,
  initialProductId,
  onClose,
  onCreated,
}: {
  warehouses: Warehouse[];
  initialProductId: string | null;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const productsQ = useProducts();
  const main = warehouses.find((w) => w.type === 'MAIN') ?? warehouses[0];
  const [fromId, setFromId] = useState(main?.id ?? '');
  const [toId, setToId] = useState(warehouses.find((w) => w.id !== main?.id)?.id ?? '');
  const [reason, setReason] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<{ productId: string; qty: string }[]>(initialProductId ? [{ productId: initialProductId, qty: '' }] : [{ productId: '', qty: '' }]);
  useEffect(() => {
    // Warehouses may arrive after the modal opens (deep link ?new=1).
    if (fromId || !warehouses.length) return;
    const m = warehouses.find((w) => w.type === 'MAIN') ?? warehouses[0];
    setFromId(m.id);
    setToId((cur) => cur || (warehouses.find((w) => w.id !== m.id)?.id ?? ''));
  }, [warehouses, fromId]);

  const availQ = useQuery({
    queryKey: ['stock', 'matrix', 'source', fromId],
    queryFn: () => api<StockMatrix>('/commerce/inventory/stock-matrix', { query: { warehouseId: fromId } }),
    enabled: Boolean(fromId),
  });
  const available = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of availQ.data?.rows ?? []) for (const c of r.cells) if (c.warehouseId === fromId) m.set(r.productId, c.onHand);
    return m;
  }, [availQ.data, fromId]);
  const products = productsQ.data ?? [];
  const cost = (id: string) => products.find((p) => p.id === id)?.purchaseCost ?? 0;
  const parsed = lines.filter((l) => l.productId).map((l) => ({ productId: l.productId, qty: Math.trunc(Number(l.qty)) }));
  const totalQty = parsed.reduce((s, l) => s + (l.qty > 0 ? l.qty : 0), 0);
  const totalValue = parsed.reduce((s, l) => s + (l.qty > 0 ? l.qty * cost(l.productId) : 0), 0);
  const dup = new Set(parsed.map((l) => l.productId)).size !== parsed.length;
  const over = parsed.some((l) => l.qty > (available.get(l.productId) ?? 0));
  const valid = fromId && toId && fromId !== toId && parsed.length > 0 && parsed.every((l) => l.qty > 0) && !dup;

  const create = useMutation({
    mutationFn: (submit: boolean) =>
      api<{ transfer: Transfer }>('/commerce/stock-transfers', {
        method: 'POST',
        body: { fromWarehouseId: fromId, toWarehouseId: toId, reason: reason.trim() || null, notes: notes.trim() || null, lines: parsed, submit },
      }),
    onSuccess: (r, submit) => {
      const st = r.transfer.status;
      toast.success(
        !submit
          ? t('Draft saved', 'បានរក្សាទុកសេចក្តីព្រាង')
          : st === 'PENDING_APPROVAL'
            ? t('Submitted — waiting for approval', 'បានដាក់ស្នើ — រង់ចាំការអនុម័ត')
            : t('Submitted and auto-approved — ready to dispatch', 'បានអនុម័តស្វ័យប្រវត្តិ — រួចរាល់ដឹក'),
      );
      qc.invalidateQueries({ queryKey: ['stock'] });
      onCreated(r.transfer.id);
    },
    onError: (e) => {
      toast.error(errorMessage(e));
      qc.invalidateQueries({ queryKey: ['stock', 'transfers'] }); // a failed submit still leaves the draft
    },
  });

  return (
    <Modal
      open
      wide
      onClose={onClose}
      title={t('New stock transfer', 'ផ្ទេរស្តុកថ្មី')}
      footer={
        <>
          <button type="button" className={btnSecondary} onClick={onClose}>
            {t('Cancel', 'បោះបង់')}
          </button>
          <button type="button" className={btnSecondary} disabled={!valid || create.isPending} onClick={() => create.mutate(false)}>
            <Icon name="save" className="text-[16px]" /> {t('Save draft', 'រក្សាទុកព្រាង')}
          </button>
          <button type="button" className={btnPrimary} disabled={!valid || over || create.isPending} onClick={() => create.mutate(true)}>
            <Icon name="send" className="text-[16px]" /> {t('Submit', 'ដាក់ស្នើ')}
          </button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={t('From warehouse', 'ពីឃ្លាំង')}>
            <select className={fieldCls} value={fromId} onChange={(e) => setFromId(e.target.value)}>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('To warehouse', 'ទៅឃ្លាំង')}>
            <select className={fieldCls} value={toId} onChange={(e) => setToId(e.target.value)}>
              <option value="">{t('Choose…', 'ជ្រើសរើស…')}</option>
              {warehouses
                .filter((w) => w.id !== fromId)
                .map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
            </select>
          </Field>
        </div>
        {warehouses.length < 2 && (
          <p className="rounded-xl bg-amber-50 p-3 text-[12px] text-amber-800">{t('Add a second warehouse in “Warehouses & Policies” first.', 'សូមបន្ថែមឃ្លាំងទីពីរជាមុនសិន។')}</p>
        )}

        <div className="rounded-xl border border-slate-200">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-slate-50 text-left text-[11px] uppercase text-slate-500">
                <th className="px-3 py-2">{t('Product', 'ផលិតផល')}</th>
                <th className="w-28 px-3 py-2 text-right">{t('Available', 'មាន')}</th>
                <th className="w-28 px-3 py-2 text-right">{t('Qty', 'ចំនួន')}</th>
                <th className="w-10" />
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => {
                const avail = available.get(l.productId) ?? 0;
                const n = Math.trunc(Number(l.qty));
                return (
                  <tr key={i} className="border-t border-slate-100">
                    <td className="px-3 py-2">
                      <select
                        className={fieldCls}
                        value={l.productId}
                        aria-label={t('Product', 'ផលិតផល')}
                        onChange={(e) => setLines((ls) => ls.map((x, j) => (j === i ? { ...x, productId: e.target.value } : x)))}
                      >
                        <option value="">{t('Choose product…', 'ជ្រើសផលិតផល…')}</option>
                        {products.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.sku} — {p.name} ({fmtInt(available.get(p.id) ?? 0)})
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className={cx('px-3 py-2 text-right font-mono', l.productId && avail <= 0 ? 'text-rose-600' : 'text-slate-600')}>{l.productId ? fmtInt(avail) : '—'}</td>
                    <td className="px-3 py-2">
                      <input
                        className={cx(fieldCls, 'text-right font-mono', n > avail && l.productId ? 'border-rose-400' : '')}
                        type="number"
                        min={1}
                        value={l.qty}
                        aria-label={t('Quantity', 'ចំនួន')}
                        onChange={(e) => setLines((ls) => ls.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)))}
                      />
                    </td>
                    <td className="px-2 text-center">
                      <button type="button" aria-label={t('Remove line', 'លុបជួរ')} className="rounded-lg p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600" onClick={() => setLines((ls) => (ls.length > 1 ? ls.filter((_, j) => j !== i) : [{ productId: '', qty: '' }]))}>
                        <Icon name="delete" className="text-[18px]" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-3 py-2">
            <button type="button" className="inline-flex items-center gap-1 text-[13px] font-semibold text-blue-700 hover:underline" onClick={() => setLines((ls) => [...ls, { productId: '', qty: '' }])}>
              <Icon name="add" className="text-[16px]" /> {t('Add product', 'បន្ថែមផលិតផល')}
            </button>
            <div className="text-[12px] text-slate-600">
              {t('Total', 'សរុប')}: <b>{fmtInt(totalQty)}</b> {t('units', 'ឯកតា')} · <b>{money(totalValue)}</b> {t('at average cost', 'តាមតម្លៃមធ្យម')}
            </div>
          </div>
        </div>
        {dup && <p className="text-[12px] text-rose-600">{t('Each product can appear only once.', 'ផលិតផលនីមួយៗអាចមានតែម្តង។')}</p>}
        {over && <p className="text-[12px] text-rose-600">{t('Some quantities are more than the source warehouse holds. You can save a draft, but not submit.', 'ចំនួនខ្លះលើសស្តុកក្នុងឃ្លាំងប្រភព។ អាចរក្សាទុកព្រាង ប៉ុន្តែមិនអាចដាក់ស្នើ។')}</p>}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={t('Reason', 'មូលហេតុ')}>
            <input className={fieldCls} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder={t('e.g. Weekend restock', 'ឧ. បំពេញស្តុកចុងសប្តាហ៍')} />
          </Field>
          <Field label={t('Notes for the driver / receiver', 'កំណត់សម្គាល់')}>
            <input className={fieldCls} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} />
          </Field>
        </div>
        <p className="text-[11px] text-slate-500">{t('On submit, transfers at or above an approval policy threshold wait for a manager; others are approved automatically.', 'ពេលដាក់ស្នើ ការផ្ទេរដែលលើសកម្រិតគោលការណ៍ត្រូវរង់ចាំអ្នកគ្រប់គ្រង។')}</p>
      </div>
    </Modal>
  );
}

// ───────────────────────── Detail & actions ─────────────────────────

type Dialog = null | 'reject' | 'cancel' | 'dispatch' | 'receive';

function TransferDetailModal({ id, onClose }: { id: string; onClose: () => void }) {
  const { t, km } = useI18n();
  const qc = useQueryClient();
  const user = useAuth((s) => s.user);
  const { company, isManager, canWrite, role } = useCompanyRole();
  const [dialog, setDialog] = useState<Dialog>(null);

  const q = useQuery({
    queryKey: ['stock', 'transfer', id],
    queryFn: () => api<{ transfer: Transfer }>(`/commerce/stock-transfers/${id}`),
  });
  const tr = q.data?.transfer;

  const act = useMutation({
    mutationFn: ({ step, body }: { step: string; body?: unknown }) => api<{ transfer: Transfer }>(`/commerce/stock-transfers/${id}/${step}`, { method: 'POST', body: body ?? {} }),
    onSuccess: (r) => {
      toast.success(`${r.transfer.transferNumber}: ${km ? TRANSFER_STATUS_META[r.transfer.status].km : TRANSFER_STATUS_META[r.transfer.status].en}`);
      qc.setQueryData(['stock', 'transfer', id], r);
      qc.invalidateQueries({ queryKey: ['stock'] });
      qc.invalidateQueries({ queryKey: ['commerce'] });
      setDialog(null);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const isRequester = tr?.requestedById === user?.id;
  const policyRoles = tr?.policy?.approverRoles?.length ? tr.policy.approverRoles : ['OWNER', 'ADMIN'];
  const canDecide = tr?.status === 'PENDING_APPROVAL' && Boolean(role && policyRoles.includes(role)) && (!isRequester || Boolean(tr?.policy?.allowSelfApproval));

  const print = () => {
    if (!tr) return;
    const ok = openPrintWindow({ title: `Stock Transfer Note ${tr.transferNumber}`, companyName: company?.displayName || company?.name || '', bodyHtml: transferNoteHtml(tr) });
    if (!ok) toast.error(t('Allow pop-ups for this site to print.', 'សូមអនុញ្ញាត pop-up ដើម្បីបោះពុម្ព។'));
  };

  return (
    <Modal open wide onClose={onClose} title={tr ? `${t('Transfer', 'ការផ្ទេរ')} ${tr.transferNumber}` : t('Transfer', 'ការផ្ទេរ')}>
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !tr ? (
        <div className="space-y-2">
          <Skeleton className="h-8" />
          <Skeleton className="h-32" />
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <TransferStatusPill status={tr.status} km={km} />
              <span className="font-semibold">{tr.fromWarehouse.name}</span>
              <Icon name="arrow_forward" className="text-[16px] text-slate-400" />
              <span className="font-semibold">{tr.toWarehouse.name}</span>
              <span className="text-slate-500">
                · {fmtInt(tr.totalQty)} {t('units', 'ឯកតា')} · {money(tr.totalValue)}
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={btnSecondary} onClick={print}>
                <Icon name="print" className="text-[16px]" /> {t('Print transfer note', 'បោះពុម្ពប័ណ្ណផ្ទេរ')}
              </button>
            </div>
          </div>

          {tr.status === 'PENDING_APPROVAL' && (
            <div className="rounded-xl bg-amber-50 p-3 text-[13px] text-amber-900">
              <b>{t('Needs approval', 'ត្រូវការការអនុម័ត')}</b>
              {tr.policy && ` — ${tr.policy.name} (${[tr.policy.minTotalValue != null && `≥ ${money(tr.policy.minTotalValue)}`, tr.policy.minTotalQty != null && `≥ ${tr.policy.minTotalQty} ${t('units', 'ឯកតា')}`].filter(Boolean).join(t(' or ', ' ឬ '))})`}
              . {t('Approvers', 'អ្នកអនុម័ត')}: {policyRoles.join(' / ')}
              {!canDecide && isRequester && ` · ${t('You cannot approve your own request.', 'អ្នកមិនអាចអនុម័តសំណើខ្លួនឯងបានទេ។')}`}
            </div>
          )}
          {tr.status === 'REJECTED' && tr.rejectionReason && (
            <div className="rounded-xl bg-rose-50 p-3 text-[13px] text-rose-900">
              <b>{t('Rejected by', 'បដិសេធដោយ')} {tr.rejectedByName}:</b> {tr.rejectionReason}
            </div>
          )}
          {tr.status === 'CANCELLED' && tr.cancelReason && (
            <div className="rounded-xl bg-slate-50 p-3 text-[13px] text-slate-700">
              <b>{t('Cancelled by', 'លុបចោលដោយ')} {tr.cancelledByName}:</b> {tr.cancelReason}
            </div>
          )}

          <div className="overflow-x-auto rounded-xl border border-slate-200">
            <table className="w-full min-w-[620px] text-sm">
              <thead>
                <tr className="bg-slate-50 text-left text-[11px] uppercase text-slate-500">
                  <th className="px-3 py-2">{t('Product', 'ផលិតផល')}</th>
                  <th className="px-3 py-2 text-right">{t('Requested', 'ស្នើ')}</th>
                  <th className="px-3 py-2 text-right">{t('Dispatched', 'បានដឹក')}</th>
                  <th className="px-3 py-2 text-right">{t('Received', 'បានទទួល')}</th>
                  <th className="px-3 py-2 text-right">{t('Short', 'ខ្វះ')}</th>
                  <th className="px-3 py-2 text-right">{t('Unit cost', 'តម្លៃឯកតា')}</th>
                </tr>
              </thead>
              <tbody>
                {tr.lines.map((l) => (
                  <tr key={l.id} className="border-t border-slate-100">
                    <td className="px-3 py-2">
                      <div className="font-semibold">{l.productName}</div>
                      <div className="font-mono text-[11px] text-slate-500">{l.sku}</div>
                    </td>
                    <td className="px-3 py-2 text-right font-mono">{l.qtyRequested}</td>
                    <td className="px-3 py-2 text-right font-mono">{l.qtyDispatched || '—'}</td>
                    <td className="px-3 py-2 text-right font-mono">{l.qtyReceived || '—'}</td>
                    <td className={cx('px-3 py-2 text-right font-mono', l.qtyShort ? 'font-bold text-rose-600' : '')}>{l.qtyShort || '—'}</td>
                    <td className="px-3 py-2 text-right font-mono">{money(l.unitCost)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {(tr.reason || tr.notes) && (
            <div className="grid grid-cols-1 gap-2 text-[13px] sm:grid-cols-2">
              {tr.reason && (
                <div>
                  <span className="text-slate-500">{t('Reason', 'មូលហេតុ')}:</span> {tr.reason}
                </div>
              )}
              {tr.notes && (
                <div>
                  <span className="text-slate-500">{t('Notes', 'កំណត់សម្គាល់')}:</span> {tr.notes}
                </div>
              )}
            </div>
          )}

          {/* Actions */}
          <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-3">
            {tr.status === 'DRAFT' && canWrite && (
              <button type="button" className={btnPrimary} disabled={act.isPending} onClick={() => act.mutate({ step: 'submit' })}>
                <Icon name="send" className="text-[16px]" /> {t('Submit', 'ដាក់ស្នើ')}
              </button>
            )}
            {canDecide && (
              <>
                <button type="button" className={btnPrimary} disabled={act.isPending} onClick={() => act.mutate({ step: 'approve' })}>
                  <Icon name="task_alt" className="text-[16px]" /> {t('Approve', 'អនុម័ត')}
                </button>
                <button type="button" className={btnDanger} onClick={() => setDialog('reject')}>
                  <Icon name="block" className="text-[16px]" /> {t('Reject', 'បដិសេធ')}
                </button>
              </>
            )}
            {tr.status === 'APPROVED' && canWrite && (
              <button type="button" className={btnPrimary} onClick={() => setDialog('dispatch')}>
                <Icon name="local_shipping" className="text-[16px]" /> {t('Dispatch', 'ដឹកចេញ')}
              </button>
            )}
            {(tr.status === 'IN_TRANSIT' || tr.status === 'PARTIALLY_RECEIVED') && canWrite && (
              <button type="button" className={btnPrimary} onClick={() => setDialog('receive')}>
                <Icon name="inventory" className="text-[16px]" /> {t('Receive', 'ទទួល')}
              </button>
            )}
            {['DRAFT', 'PENDING_APPROVAL', 'APPROVED'].includes(tr.status) && canWrite && (isRequester || isManager) && (
              <button type="button" className={btnSecondary} onClick={() => (tr.status === 'DRAFT' ? act.mutate({ step: 'cancel', body: {} }) : setDialog('cancel'))}>
                <Icon name="cancel" className="text-[16px]" /> {t('Cancel transfer', 'លុបចោល')}
              </button>
            )}
          </div>

          {dialog === 'reject' || dialog === 'cancel' ? (
            <ReasonForm
              label={dialog === 'reject' ? t('Why is it rejected?', 'ហេតុអ្វីបដិសេធ?') : t('Why cancel it?', 'ហេតុអ្វីលុបចោល?')}
              busy={act.isPending}
              onCancel={() => setDialog(null)}
              onSubmit={(reason) => act.mutate({ step: dialog, body: { reason } })}
            />
          ) : dialog === 'dispatch' ? (
            <QtyForm
              mode="dispatch"
              transfer={tr}
              busy={act.isPending}
              onCancel={() => setDialog(null)}
              onSubmit={(lines, _close, note) => act.mutate({ step: 'dispatch', body: { lines: lines.map((l) => ({ lineId: l.lineId, qty: l.a })), note } })}
            />
          ) : dialog === 'receive' ? (
            <QtyForm
              mode="receive"
              transfer={tr}
              busy={act.isPending}
              onCancel={() => setDialog(null)}
              onSubmit={(lines, close, note) => act.mutate({ step: 'receive', body: { lines: lines.map((l) => ({ lineId: l.lineId, qtyReceived: l.a, qtyShort: l.b })), close, note } })}
            />
          ) : null}

          {/* History */}
          <div>
            <h3 className="mb-2 text-[13px] font-bold text-slate-900">{t('History', 'ប្រវត្តិ')}</h3>
            <ol className="space-y-2 border-l-2 border-slate-200 pl-4">
              {tr.events.map((e) => (
                <li key={e.id} className="relative text-[12px]">
                  <span className="absolute -left-[21px] top-1 h-2.5 w-2.5 rounded-full bg-blue-500" />
                  <b className="text-slate-900">{e.action.replace(/_/g, ' ').toLowerCase()}</b> · {e.actorName} · <span className="text-slate-500">{fmtDateTime(e.createdAt)}</span>
                  {e.note && <div className="text-slate-600">{e.note}</div>}
                </li>
              ))}
            </ol>
          </div>
        </div>
      )}
    </Modal>
  );
}

function ReasonForm({ label, busy, onCancel, onSubmit }: { label: string; busy: boolean; onCancel: () => void; onSubmit: (reason: string) => void }) {
  const { t } = useI18n();
  const [reason, setReason] = useState('');
  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
      <Field label={label} hint={t('At least 3 characters.', 'យ៉ាងតិច 3 តួ។')}>
        <input className={fieldCls} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} autoFocus />
      </Field>
      <div className="mt-2 flex justify-end gap-2">
        <button type="button" className={btnSecondary} onClick={onCancel}>
          {t('Back', 'ត្រឡប់')}
        </button>
        <button type="button" className={btnDanger} disabled={busy || reason.trim().length < 3} onClick={() => onSubmit(reason.trim())}>
          {t('Confirm', 'បញ្ជាក់')}
        </button>
      </div>
    </div>
  );
}

/** Per-line quantities for dispatch (a = qty shipped) or receive (a = received, b = short). */
function QtyForm({
  mode,
  transfer,
  busy,
  onCancel,
  onSubmit,
}: {
  mode: 'dispatch' | 'receive';
  transfer: Transfer;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (lines: { lineId: string; a: number; b: number }[], close: boolean, note: string | null) => void;
}) {
  const { t } = useI18n();
  const outstanding = (l: Transfer['lines'][number]) => (mode === 'dispatch' ? l.qtyRequested : l.qtyDispatched - l.qtyReceived - l.qtyShort);
  const [vals, setVals] = useState<Record<string, { a: string; b: string }>>({});
  const [close, setClose] = useState(false);
  const [note, setNote] = useState('');
  useEffect(() => {
    setVals(Object.fromEntries(transfer.lines.map((l) => [l.id, { a: String(outstanding(l)), b: '0' }])));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transfer.id, mode]);
  const lines = transfer.lines
    .filter((l) => outstanding(l) > 0)
    .map((l) => ({ line: l, a: Math.trunc(Number(vals[l.id]?.a ?? 0)) || 0, b: Math.trunc(Number(vals[l.id]?.b ?? 0)) || 0 }));
  const invalid = lines.some((x) => x.a < 0 || x.b < 0 || x.a + x.b > outstanding(x.line));
  const nothing = lines.every((x) => x.a + x.b === 0) && !close;
  const leftover = lines.reduce((s, x) => s + outstanding(x.line) - x.a - x.b, 0);

  return (
    <div className="rounded-xl border border-blue-200 bg-blue-50/40 p-3">
      <h3 className="mb-2 text-[13px] font-bold text-slate-900">
        {mode === 'dispatch' ? t('How many are you shipping?', 'ដឹកចេញប៉ុន្មាន?') : t('What arrived?', 'ទទួលបានប៉ុន្មាន?')}
      </h3>
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-[11px] uppercase text-slate-500">
            <th className="py-1">{t('Product', 'ផលិតផល')}</th>
            <th className="py-1 text-right">{mode === 'dispatch' ? t('Requested', 'ស្នើ') : t('Still in transit', 'នៅតាមផ្លូវ')}</th>
            <th className="w-28 py-1 text-right">{mode === 'dispatch' ? t('Ship', 'ដឹក') : t('Received', 'ទទួល')}</th>
            {mode === 'receive' && <th className="w-28 py-1 text-right">{t('Damaged / lost', 'ខូច/បាត់')}</th>}
          </tr>
        </thead>
        <tbody>
          {lines.map((x) => (
            <tr key={x.line.id} className="border-t border-blue-100">
              <td className="py-1.5">{x.line.productName}</td>
              <td className="py-1.5 text-right font-mono">{outstanding(x.line)}</td>
              <td className="py-1.5 pl-2">
                <input
                  className={cx(fieldCls, 'h-9 text-right font-mono')}
                  type="number"
                  min={0}
                  max={outstanding(x.line)}
                  aria-label={`${x.line.productName} ${mode === 'dispatch' ? 'ship' : 'received'}`}
                  value={vals[x.line.id]?.a ?? ''}
                  onChange={(e) => setVals((v) => ({ ...v, [x.line.id]: { ...v[x.line.id], a: e.target.value } }))}
                />
              </td>
              {mode === 'receive' && (
                <td className="py-1.5 pl-2">
                  <input
                    className={cx(fieldCls, 'h-9 text-right font-mono')}
                    type="number"
                    min={0}
                    aria-label={`${x.line.productName} short`}
                    value={vals[x.line.id]?.b ?? ''}
                    onChange={(e) => setVals((v) => ({ ...v, [x.line.id]: { ...v[x.line.id], b: e.target.value } }))}
                  />
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {mode === 'receive' && leftover > 0 && (
        <label className="mt-2 flex items-start gap-2 text-[12px] text-slate-700">
          <input type="checkbox" checked={close} onChange={(e) => setClose(e.target.checked)} className="mt-0.5" />
          <span>
            {t(`Close the transfer: write off the ${leftover} unit(s) not entered as lost in transit.`, `បិទការផ្ទេរ៖ កាត់ចោល ${leftover} ឯកតាដែលមិនបានមកដល់។`)}{' '}
            {t('Otherwise it stays partially received for a later delivery.', 'បើមិនដូច្នោះទេ នឹងរង់ចាំការដឹកបន្ទាប់។')}
          </span>
        </label>
      )}
      <div className="mt-2">
        <Field label={t('Note (optional)', 'កំណត់សម្គាល់')}>
          <input className={fieldCls} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
        </Field>
      </div>
      {invalid && <p className="mt-1 text-[12px] text-rose-600">{t('A line has more than is outstanding.', 'ជួរខ្លះលើសចំនួនដែលនៅសល់។')}</p>}
      <div className="mt-2 flex justify-end gap-2">
        <button type="button" className={btnSecondary} onClick={onCancel}>
          {t('Back', 'ត្រឡប់')}
        </button>
        <button
          type="button"
          className={btnPrimary}
          disabled={busy || invalid || nothing}
          onClick={() => onSubmit(lines.map((x) => ({ lineId: x.line.id, a: x.a, b: x.b })), close, note.trim() || null)}
        >
          {mode === 'dispatch' ? t('Confirm dispatch', 'បញ្ជាក់ការដឹក') : t('Confirm receipt', 'បញ្ជាក់ការទទួល')}
        </button>
      </div>
    </div>
  );
}
