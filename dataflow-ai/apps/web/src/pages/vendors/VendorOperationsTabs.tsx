import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { EmptyState, Icon, Modal, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany } from '@/stores';

const money = (n: number) => `$${(Math.round(n * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const inputCls = 'h-9 w-full rounded-xl border border-slate-200 bg-white px-3 text-[13px] text-slate-900 focus:border-blue-500 focus:outline-none';
const btnBlue = 'inline-flex h-9 items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 text-xs font-bold text-white hover:bg-blue-700 disabled:opacity-50';
const btnGhost = 'inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50';

function StatusBadge({ status }: { status: string }) {
  const tone =
    ['APPROVED', 'PAID', 'RECEIVED', 'MATCHED', 'AWARDED', 'PASSED', 'COMPLETED', 'CONVERTED', 'APPLIED'].includes(status)
      ? 'bg-emerald-50 text-emerald-700 ring-emerald-200'
      : ['VARIANCE_HOLD', 'REJECTED', 'FAILED', 'CANCELLED', 'VOIDED', 'OVERDUE'].includes(status)
        ? 'bg-rose-50 text-rose-700 ring-rose-200'
        : 'bg-amber-50 text-amber-800 ring-amber-200';
  return <span className={cx('inline-flex rounded-full px-2 py-0.5 text-[11px] font-bold ring-1', tone)}>{status.replace(/_/g, ' ')}</span>;
}

/* ───────────────────────── Purchase Requests Tab ───────────────────────── */

export function PurchaseRequestsTab() {
  const { t } = useI18n();
  const company = useActiveCompany();
  const qc = useQueryClient();
  const [openNew, setOpenNew] = useState(false);
  const [purchaseType, setPurchaseType] = useState<'INVENTORY' | 'EXPENSE' | 'SERVICE' | 'FIXED_ASSET'>('INVENTORY');
  const [department, setDepartment] = useState('');
  const [vendorName, setVendorName] = useState('');
  const [description, setDescription] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [estimatedPrice, setEstimatedPrice] = useState('');

  const q = useQuery({
    queryKey: ['procurement', 'requests', company?.id],
    queryFn: () =>
      api<{
        items: {
          id: string;
          requestNumber: string;
          purchaseType: string;
          department: string | null;
          vendorName: string | null;
          requesterName: string;
          estimatedTotal: number;
          status: string;
          createdAt: string;
          lines: { id: string; description: string; quantity: number; estimatedPrice: number }[];
        }[];
      }>('/procurement/requests'),
    enabled: Boolean(company?.id),
  });

  const create = useMutation({
    mutationFn: () =>
      api('/procurement/requests', {
        method: 'POST',
        body: {
          purchaseType,
          department: department.trim() || null,
          vendorName: vendorName.trim() || null,
          items: [{ description: description.trim(), quantity: Number(quantity) || 1, estimatedPrice: Number(estimatedPrice) || 0 }],
        },
      }),
    onSuccess: () => {
      toast.success(t('Purchase request submitted', 'បានដាក់សំណើទិញ'));
      setOpenNew(false);
      setDescription('');
      setEstimatedPrice('');
      void qc.invalidateQueries({ queryKey: ['procurement'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const decide = useMutation({
    mutationFn: (p: { id: string; approve: boolean }) => api(`/procurement/requests/${p.id}/decide`, { method: 'POST', body: { approve: p.approve } }),
    onSuccess: () => {
      toast.success(t('Decision recorded', 'បានកត់ត្រាការសម្រេច'));
      void qc.invalidateQueries({ queryKey: ['procurement'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const toPo = useMutation({
    mutationFn: (id: string) => api(`/procurement/requests/${id}/to-po`, { method: 'POST', body: {} }),
    onSuccess: () => {
      toast.success(t('Converted to Purchase Order', 'បានបំប្លែងជាប័ណ្ណបញ្ជាទិញ (PO)'));
      void qc.invalidateQueries({ queryKey: ['procurement'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const items = q.data?.items ?? [];

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-xs text-slate-500">
          {t('Employees submit purchase requests; managers approve with segregation-of-duties enforcement.', 'បុគ្គលិកដាក់សំណើទិញ និងអ្នកគ្រប់គ្រងអនុម័តដោយគោរពគោលការណ៍បំបែកភារកិច្ច។')}
        </p>
        <button type="button" className={btnBlue} onClick={() => setOpenNew(true)}>
          <Icon name="add" className="text-[16px]" /> {t('New Purchase Request', 'សំណើទិញថ្មី')}
        </button>
      </div>
      <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
        {q.isLoading ? (
          <Skeleton className="m-4 h-36" />
        ) : items.length === 0 ? (
          <EmptyState icon="assignment" title={t('No purchase requests yet', 'មិនទាន់មានសំណើទិញទេ')} />
        ) : (
          <table className="w-full text-[13px]">
            <thead className="border-b border-slate-100 bg-slate-50 text-left text-[11px] font-bold uppercase text-slate-500">
              <tr>
                <th className="px-4 py-2.5">PR #</th>
                <th className="px-3 py-2.5">{t('Requester / Dept', 'អ្នកស្នើ / ផ្នែក')}</th>
                <th className="px-3 py-2.5">{t('Items', 'ទំនិញ')}</th>
                <th className="px-3 py-2.5 text-right">{t('Est. Total', 'ប៉ាន់ស្មាន')}</th>
                <th className="px-3 py-2.5">{t('Status', 'ស្ថានភាព')}</th>
                <th className="px-4 py-2.5 text-right">{t('Actions', 'សកម្មភាព')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((r) => (
                <tr key={r.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-2.5 font-code-mono font-bold text-slate-800">{r.requestNumber}</td>
                  <td className="px-3 py-2.5">
                    <div className="font-semibold text-slate-900">{r.requesterName}</div>
                    <div className="text-[11px] text-slate-400">{[r.department, r.purchaseType].filter(Boolean).join(' · ')}</div>
                  </td>
                  <td className="px-3 py-2.5 text-slate-700">{r.lines.map((l) => `${l.description} ×${l.quantity}`).join(', ')}</td>
                  <td className="px-3 py-2.5 text-right font-semibold tabular-nums">{money(r.estimatedTotal)}</td>
                  <td className="px-3 py-2.5"><StatusBadge status={r.status} /></td>
                  <td className="px-4 py-2.5 text-right">
                    <div className="inline-flex gap-1.5">
                      {r.status === 'PENDING' && (
                        <>
                          <button type="button" className="rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-emerald-700" onClick={() => decide.mutate({ id: r.id, approve: true })}>
                            {t('Approve', 'អនុម័ត')}
                          </button>
                          <button type="button" className="rounded-lg bg-rose-50 px-2.5 py-1 text-[11px] font-bold text-rose-700 hover:bg-rose-100" onClick={() => decide.mutate({ id: r.id, approve: false })}>
                            {t('Reject', 'បដិសេធ')}
                          </button>
                        </>
                      )}
                      {r.status === 'APPROVED' && (
                        <button type="button" className="rounded-lg bg-blue-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-blue-700" onClick={() => toPo.mutate(r.id)}>
                          {t('Create PO →', 'បង្កើត PO →')}
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <Modal open={openNew} onClose={() => setOpenNew(false)} title={t('New Purchase Request', 'ដាក់សំណើទិញថ្មី')}>
        <div className="space-y-3 text-sm">
          <div className="grid grid-cols-2 gap-2">
            <select className={inputCls} value={purchaseType} onChange={(e) => setPurchaseType(e.target.value as typeof purchaseType)}>
              <option value="INVENTORY">Inventory</option>
              <option value="EXPENSE">Expense</option>
              <option value="SERVICE">Service</option>
              <option value="FIXED_ASSET">Fixed Asset</option>
            </select>
            <input className={inputCls} value={department} onChange={(e) => setDepartment(e.target.value)} placeholder={t('Department (optional)', 'ផ្នែក (ស្រេចចិត្ត)')} />
          </div>
          <input className={inputCls} value={vendorName} onChange={(e) => setVendorName(e.target.value)} placeholder={t('Preferred vendor (optional)', 'អ្នកផ្គត់ផ្គង់ដែលចង់បាន (ស្រេចចិត្ត)')} />
          <input className={inputCls} value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t('Item / Service description *', 'បរិយាយទំនិញ / សេវា *')} />
          <div className="grid grid-cols-2 gap-2">
            <input className={inputCls} inputMode="numeric" value={quantity} onChange={(e) => setQuantity(e.target.value.replace(/\D/g, ''))} placeholder="Qty" />
            <input className={inputCls} inputMode="decimal" value={estimatedPrice} onChange={(e) => setEstimatedPrice(e.target.value.replace(/[^0-9.]/g, ''))} placeholder="Est. unit price $" />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" className={btnGhost} onClick={() => setOpenNew(false)}>{t('Cancel', 'បោះបង់')}</button>
            <button type="button" className={btnBlue} disabled={!description.trim() || create.isPending} onClick={() => create.mutate()}>{t('Submit Request', 'ដាក់សំណើ')}</button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

/* ───────────────────────── Vendor Quotations (RFQ) Tab ───────────────────────── */

export function VendorQuotationsTab() {
  const { t } = useI18n();
  const company = useActiveCompany();
  const qc = useQueryClient();
  const [title, setTitle] = useState('');
  const [quoteModalRfqId, setQuoteModalRfqId] = useState<string | null>(null);
  const [vendorId, setVendorId] = useState('');
  const [desc, setDesc] = useState('');
  const [qty, setQty] = useState('10');
  const [price, setPrice] = useState('');
  const [leadDays, setLeadDays] = useState('3');

  const rfqsQ = useQuery({
    queryKey: ['procurement', 'rfqs', company?.id],
    queryFn: () =>
      api<{
        items: {
          id: string;
          rfqNumber: string;
          title: string;
          status: string;
          quotes: { id: string; vendorName: string; totalAmount: number; leadTimeDays: number; paymentTermsDays: number; weightedScore: number; selected: boolean }[];
        }[];
      }>('/procurement/rfqs'),
    enabled: Boolean(company?.id),
  });
  const vendorsQ = useQuery({
    queryKey: ['procurement', 'vendors', company?.id],
    queryFn: () => api<{ items: { id: string; companyName: string }[] }>('/procurement/vendors'),
    enabled: Boolean(company?.id),
  });

  const createRfqMut = useMutation({
    mutationFn: () => api('/procurement/rfqs', { method: 'POST', body: { title: title.trim() } }),
    onSuccess: () => {
      toast.success(t('RFQ created', 'បានបង្កើត RFQ'));
      setTitle('');
      void qc.invalidateQueries({ queryKey: ['procurement', 'rfqs'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const addQuoteMut = useMutation({
    mutationFn: () =>
      api(`/procurement/rfqs/${quoteModalRfqId}/quotes`, {
        method: 'POST',
        body: {
          vendorId,
          leadTimeDays: Number(leadDays) || 3,
          lines: [{ description: desc.trim() || 'Quoted item', quantity: Number(qty) || 1, unitPrice: Number(price) || 0 }],
        },
      }),
    onSuccess: () => {
      toast.success(t('Vendor quote added & scored', 'បានបន្ថែមសម្រង់តម្លៃ និងគណនាពិន្ទុ'));
      setQuoteModalRfqId(null);
      setPrice('');
      void qc.invalidateQueries({ queryKey: ['procurement', 'rfqs'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const awardMut = useMutation({
    mutationFn: (p: { rfqId: string; quoteId: string }) => api(`/procurement/rfqs/${p.rfqId}/award/${p.quoteId}`, { method: 'POST', body: {} }),
    onSuccess: () => {
      toast.success(t('Vendor awarded & Purchase Order created', 'បានជ្រើសអ្នកផ្គត់ផ្គង់ និងបង្កើត PO'));
      void qc.invalidateQueries({ queryKey: ['procurement'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const rfqs = rfqsQ.data?.items ?? [];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-slate-200 bg-white p-3">
        <input className={cx(inputCls, 'max-w-md flex-1')} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t('New RFQ title (e.g. Monthly Packaging Supplies)', 'ចំណងជើង RFQ ថ្មី (ឧ. សម្ភារៈវេចខ្ចប់ប្រចាំខែ)')} />
        <button type="button" className={btnBlue} disabled={!title.trim() || createRfqMut.isPending} onClick={() => createRfqMut.mutate()}>
          <Icon name="add" className="text-[16px]" /> {t('Create RFQ', 'បង្កើត RFQ')}
        </button>
      </div>

      {rfqsQ.isLoading ? (
        <Skeleton className="h-40" />
      ) : rfqs.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-6">
          <EmptyState icon="compare_arrows" title={t('No RFQs yet', 'មិនទាន់មានការប្រៀបធៀបសម្រង់តម្លៃទេ')} description={t('Create an RFQ above to compare quotes from multiple vendors using weighted scoring.', 'បង្កើត RFQ ខាងលើ ដើម្បីប្រៀបធៀបតម្លៃ ពេលដឹក និងលក្ខខណ្ឌពីអ្នកផ្គត់ផ្គង់ច្រើន។')} />
        </div>
      ) : (
        rfqs.map((rfq) => (
          <div key={rfq.id} className="rounded-2xl border border-slate-200 bg-white p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <span className="font-code-mono text-xs font-bold text-blue-700">{rfq.rfqNumber}</span>
                <h3 className="text-sm font-bold text-slate-900">{rfq.title}</h3>
              </div>
              <div className="flex items-center gap-2">
                <StatusBadge status={rfq.status} />
                {rfq.status !== 'AWARDED' && (
                  <button type="button" className={btnGhost} onClick={() => setQuoteModalRfqId(rfq.id)}>
                    <Icon name="add" className="text-[15px]" /> {t('Add Vendor Quote', 'បន្ថែមសម្រង់')}
                  </button>
                )}
              </div>
            </div>
            {rfq.quotes.length === 0 ? (
              <p className="text-xs text-slate-400">{t('No vendor quotes recorded yet.', 'មិនទាន់មានសម្រង់តម្លៃពីអ្នកផ្គត់ផ្គង់ទេ។')}</p>
            ) : (
              <table className="w-full text-[13px]">
                <thead className="border-b border-slate-100 text-left text-[11px] font-bold uppercase text-slate-500">
                  <tr>
                    <th className="py-2">{t('Vendor', 'អ្នកផ្គត់ផ្គង់')}</th>
                    <th className="py-2 text-right">{t('Total', 'សរុប')}</th>
                    <th className="py-2 text-right">{t('Lead time', 'រយៈពេលដឹក')}</th>
                    <th className="py-2 text-right">{t('Terms', 'លក្ខខណ្ឌ')}</th>
                    <th className="py-2 text-right">{t('Weighted Score', 'ពិន្ទុវាយតម្លៃ')}</th>
                    <th className="py-2 text-right" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {rfq.quotes.map((q, idx) => (
                    <tr key={q.id} className={cx(q.selected && 'bg-emerald-50/60')}>
                      <td className="py-2 font-semibold text-slate-900">
                        {q.vendorName} {idx === 0 && !q.selected && <span className="ml-1 rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-bold text-indigo-700">AI Best</span>}
                      </td>
                      <td className="py-2 text-right font-code-mono font-bold">{money(q.totalAmount)}</td>
                      <td className="py-2 text-right">{q.leadTimeDays}d</td>
                      <td className="py-2 text-right">Net {q.paymentTermsDays}</td>
                      <td className="py-2 text-right font-code-mono font-bold text-blue-700">{q.weightedScore.toFixed(1)} / 100</td>
                      <td className="py-2 text-right">
                        {q.selected ? (
                          <StatusBadge status="AWARDED" />
                        ) : rfq.status !== 'AWARDED' ? (
                          <button type="button" className="rounded-lg bg-blue-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-blue-700" onClick={() => awardMut.mutate({ rfqId: rfq.id, quoteId: q.id })}>
                            {t('Award → PO', 'ជ្រើស → PO')}
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        ))
      )}

      <Modal open={Boolean(quoteModalRfqId)} onClose={() => setQuoteModalRfqId(null)} title={t('Add Vendor Quotation', 'បន្ថែមសម្រង់តម្លៃអ្នកផ្គត់ផ្គង់')}>
        <div className="space-y-3 text-sm">
          <select className={inputCls} value={vendorId} onChange={(e) => setVendorId(e.target.value)}>
            <option value="">{t('Choose vendor *', 'ជ្រើសអ្នកផ្គត់ផ្គង់ *')}</option>
            {(vendorsQ.data?.items ?? []).map((v) => <option key={v.id} value={v.id}>{v.companyName}</option>)}
          </select>
          <input className={inputCls} value={desc} onChange={(e) => setDesc(e.target.value)} placeholder={t('Item description', 'បរិយាយទំនិញ')} />
          <div className="grid grid-cols-3 gap-2">
            <input className={inputCls} inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ''))} placeholder="Qty" />
            <input className={inputCls} inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value.replace(/[^0-9.]/g, ''))} placeholder="Unit $" />
            <input className={inputCls} inputMode="numeric" value={leadDays} onChange={(e) => setLeadDays(e.target.value.replace(/\D/g, ''))} placeholder="Lead days" />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" className={btnGhost} onClick={() => setQuoteModalRfqId(null)}>{t('Cancel', 'បោះបង់')}</button>
            <button type="button" className={btnBlue} disabled={!vendorId || !price || addQuoteMut.isPending} onClick={() => addQuoteMut.mutate()}>{t('Save Quote', 'រក្សាទុក')}</button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

/* ───────────────────────── Purchase Orders & Goods Receipts Tabs ───────────────────────── */

export function PurchaseOrdersTab() {
  const { t } = useI18n();
  const company = useActiveCompany();
  const qc = useQueryClient();
  const [receivePo, setReceivePo] = useState<{ id: string; poNumber: string; vendorName: string; lines: { id: string; productId: string | null; description: string; orderedQty: number; receivedQty: number; unitPrice: number }[] } | null>(null);
  const [recQtyMap, setRecQtyMap] = useState<Record<string, string>>({});
  const [rejQtyMap, setRejQtyMap] = useState<Record<string, string>>({});

  const q = useQuery({
    queryKey: ['procurement', 'purchase-orders', company?.id],
    queryFn: () =>
      api<{
        items: {
          id: string;
          poNumber: string;
          vendorName: string;
          warehouseName: string | null;
          orderDate: string;
          totalAmount: number;
          status: string;
          lines: { id: string; productId: string | null; description: string; orderedQty: number; receivedQty: number; returnedQty: number; billedQty: number; unitPrice: number }[];
        }[];
      }>('/procurement/purchase-orders'),
    enabled: Boolean(company?.id),
  });

  const statusMut = useMutation({
    mutationFn: (p: { id: string; status: string }) => api(`/procurement/purchase-orders/${p.id}/status`, { method: 'PATCH', body: { status: p.status } }),
    onSuccess: () => {
      toast.success(t('PO status updated', 'បានកែស្ថានភាព PO'));
      void qc.invalidateQueries({ queryKey: ['procurement'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const receiveMut = useMutation({
    mutationFn: () => {
      const lines = (receivePo?.lines ?? [])
        .filter((l) => l.productId && (Number(recQtyMap[l.id] ?? 0) > 0 || Number(rejQtyMap[l.id] ?? 0) > 0))
        .map((l) => ({
          poLineId: l.id,
          productId: l.productId!,
          quantity: Number(recQtyMap[l.id] ?? 0),
          rejectedQty: Number(rejQtyMap[l.id] ?? 0),
          unitCost: l.unitPrice,
        }));
      return api('/procurement/receipts', {
        method: 'POST',
        body: { purchaseOrderId: receivePo?.id, supplierName: receivePo?.vendorName, lines },
      });
    },
    onSuccess: () => {
      toast.success(t('Goods received — stock & GRNI updated', 'បានទទួលទំនិញ — ស្តុក និង GRNI ត្រូវបានកត់ត្រា'));
      setReceivePo(null);
      void qc.invalidateQueries({ queryKey: ['procurement'] });
      void qc.invalidateQueries({ queryKey: ['commerce'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const items = q.data?.items ?? [];

  return (
    <div className="space-y-3">
      <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
        {q.isLoading ? (
          <Skeleton className="m-4 h-40" />
        ) : items.length === 0 ? (
          <EmptyState icon="shopping_bag" title={t('No purchase orders yet', 'មិនទាន់មានប័ណ្ណបញ្ជាទិញ (PO) ទេ')} description={t('Use "New Purchase" above or convert an approved Purchase Request / RFQ.', 'ប្រើប៊ូតុង «ការទិញថ្មី» ខាងលើ ឬបំប្លែងពីសំណើទិញ / RFQ។')} />
        ) : (
          <table className="w-full text-[13px]">
            <thead className="border-b border-slate-100 bg-slate-50 text-left text-[11px] font-bold uppercase text-slate-500">
              <tr>
                <th className="px-4 py-2.5">PO #</th>
                <th className="px-3 py-2.5">{t('Vendor / Warehouse', 'អ្នកផ្គត់ផ្គង់ / ឃ្លាំង')}</th>
                <th className="px-3 py-2.5">{t('Ordered / Rec / Billed', 'បញ្ជា / ទទួល / វិក្កយបត្រ')}</th>
                <th className="px-3 py-2.5 text-right">{t('Total', 'សរុប')}</th>
                <th className="px-3 py-2.5">{t('Status', 'ស្ថានភាព')}</th>
                <th className="px-4 py-2.5 text-right">{t('Actions', 'សកម្មភាព')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((po) => {
                const ord = po.lines.reduce((s, l) => s + l.orderedQty, 0);
                const rec = po.lines.reduce((s, l) => s + l.receivedQty, 0);
                const bil = po.lines.reduce((s, l) => s + l.billedQty, 0);
                return (
                  <tr key={po.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5 font-code-mono font-bold text-slate-800">{po.poNumber}</td>
                    <td className="px-3 py-2.5">
                      <div className="font-semibold text-slate-900">{po.vendorName}</div>
                      <div className="text-[11px] text-slate-400">{po.warehouseName ?? 'Main Warehouse'} · {po.orderDate.slice(0, 10)}</div>
                    </td>
                    <td className="px-3 py-2.5 font-code-mono text-xs text-slate-600">{ord} / {rec} / {bil}</td>
                    <td className="px-3 py-2.5 text-right font-semibold tabular-nums">{money(po.totalAmount)}</td>
                    <td className="px-3 py-2.5"><StatusBadge status={po.status} /></td>
                    <td className="px-4 py-2.5 text-right">
                      <div className="inline-flex gap-1.5">
                        {po.status === 'PENDING_APPROVAL' && (
                          <button type="button" className="rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-bold text-white" onClick={() => statusMut.mutate({ id: po.id, status: 'APPROVED' })}>
                            {t('Approve', 'អនុម័ត')}
                          </button>
                        )}
                        {po.status === 'APPROVED' && (
                          <button type="button" className="rounded-lg bg-indigo-50 px-2.5 py-1 text-[11px] font-bold text-indigo-700" onClick={() => statusMut.mutate({ id: po.id, status: 'SENT' })}>
                            {t('Mark Sent', 'បានផ្ញើ')}
                          </button>
                        )}
                        {['APPROVED', 'SENT', 'PARTIAL_RECEIVED'].includes(po.status) && po.lines.some((l) => l.productId && l.receivedQty < l.orderedQty) && (
                          <button
                            type="button"
                            className="rounded-lg bg-blue-600 px-2.5 py-1 text-[11px] font-bold text-white"
                            onClick={() => {
                              const m: Record<string, string> = {};
                              for (const l of po.lines) m[l.id] = String(Math.max(0, l.orderedQty - l.receivedQty));
                              setRecQtyMap(m);
                              setRejQtyMap({});
                              setReceivePo(po);
                            }}
                          >
                            {t('Receive Goods', 'ទទួលទំនិញ')}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      <Modal open={Boolean(receivePo)} onClose={() => setReceivePo(null)} title={`${t('Receive Goods (GRN)', 'ទទួលទំនិញចូលឃ្លាំង')} · ${receivePo?.poNumber ?? ''}`}>
        <div className="space-y-3 text-sm">
          {(receivePo?.lines ?? []).filter((l) => l.productId).map((l) => (
            <div key={l.id} className="grid grid-cols-[1fr_80px_80px] items-center gap-2 rounded-xl border border-slate-200 p-2.5">
              <div>
                <div className="font-semibold text-slate-900">{l.description}</div>
                <div className="text-[11px] text-slate-400">Ordered {l.orderedQty} · Received {l.receivedQty}</div>
              </div>
              <input className={cx(inputCls, 'text-right')} inputMode="numeric" value={recQtyMap[l.id] ?? ''} onChange={(e) => setRecQtyMap((p) => ({ ...p, [l.id]: e.target.value.replace(/\D/g, '') }))} placeholder="Good" title="Accepted Qty" />
              <input className={cx(inputCls, 'text-right')} inputMode="numeric" value={rejQtyMap[l.id] ?? ''} onChange={(e) => setRejQtyMap((p) => ({ ...p, [l.id]: e.target.value.replace(/\D/g, '') }))} placeholder="Dmg" title="Damaged / Rejected Qty" />
            </div>
          ))}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" className={btnGhost} onClick={() => setReceivePo(null)}>{t('Cancel', 'បោះបង់')}</button>
            <button type="button" className={btnBlue} disabled={receiveMut.isPending} onClick={() => receiveMut.mutate()}>{t('Confirm Receipt & Post GRNI', 'បញ្ជាក់ការទទួល & កត់ត្រា GRNI')}</button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

export function GoodsReceiptsTab() {
  const { t } = useI18n();
  const company = useActiveCompany();
  const q = useQuery({
    queryKey: ['procurement', 'receipts', company?.id],
    queryFn: () =>
      api<{
        items: {
          id: string;
          receiptNumber: string;
          supplierName: string | null;
          purchaseOrderRef: string | null;
          warehouse: string;
          inspectionStatus: string;
          grniJournalId: string | null;
          createdAt: string;
          lines: { id: string; productName: string; quantity: number; rejectedQty: number }[];
        }[];
      }>('/procurement/receipts'),
    enabled: Boolean(company?.id),
  });
  const items = q.data?.items ?? [];
  return (
    <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
      {q.isLoading ? (
        <Skeleton className="m-4 h-40" />
      ) : items.length === 0 ? (
        <EmptyState icon="move_to_inbox" title={t('No goods receipts yet', 'មិនទាន់មានបង្កាន់ដៃទទួលទំនិញទេ')} />
      ) : (
        <table className="w-full text-[13px]">
          <thead className="border-b border-slate-100 bg-slate-50 text-left text-[11px] font-bold uppercase text-slate-500">
            <tr>
              <th className="px-4 py-2.5">GRN #</th>
              <th className="px-3 py-2.5">{t('Vendor / PO', 'អ្នកផ្គត់ផ្គង់ / PO')}</th>
              <th className="px-3 py-2.5">{t('Warehouse', 'ឃ្លាំង')}</th>
              <th className="px-3 py-2.5">{t('Items Received', 'ទំនិញទទួលបាន')}</th>
              <th className="px-3 py-2.5">{t('Inspection', 'ត្រួតពិនិត្យ')}</th>
              <th className="px-4 py-2.5 text-right">GRNI GL</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {items.map((g) => (
              <tr key={g.id} className="hover:bg-slate-50/70">
                <td className="px-4 py-2.5 font-code-mono font-bold text-slate-800">{g.receiptNumber}</td>
                <td className="px-3 py-2.5">
                  <div className="font-semibold text-slate-900">{g.supplierName || '—'}</div>
                  <div className="font-code-mono text-[11px] text-slate-400">{g.purchaseOrderRef || g.createdAt.slice(0, 10)}</div>
                </td>
                <td className="px-3 py-2.5 text-slate-700">{g.warehouse}</td>
                <td className="px-3 py-2.5 text-slate-700">{g.lines.map((l) => `${l.productName} ×${l.quantity}${l.rejectedQty > 0 ? ` (dmg ${l.rejectedQty})` : ''}`).join(', ')}</td>
                <td className="px-3 py-2.5"><StatusBadge status={g.inspectionStatus} /></td>
                <td className="px-4 py-2.5 text-right">{g.grniJournalId ? <StatusBadge status="POSTED" /> : <span className="text-xs text-slate-400">—</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/* ───────────────────────── Vendor Bills, AI Extract & 3-Way Matching Tab ───────────────────────── */

export function VendorBillsTab() {
  const { t } = useI18n();
  const company = useActiveCompany();
  const qc = useQueryClient();
  const [openOcr, setOpenOcr] = useState(false);
  const [rawText, setRawText] = useState('');
  const [payBill, setPayBill] = useState<{ id: string; billNumber: string; supplierName: string; balance: number; disputedAmount: number } | null>(null);
  const [payAmt, setPayAmt] = useState('');
  const [payMethod, setPayMethod] = useState<'BANK_TRANSFER' | 'CASH' | 'KHQR'>('BANK_TRANSFER');

  const q = useQuery({
    queryKey: ['procurement', 'bills', company?.id],
    queryFn: () =>
      api<{
        items: {
          id: string;
          billNumber: string;
          vendorInvoiceRef: string | null;
          supplierName: string;
          category: string;
          billDate: string;
          dueDate: string | null;
          totalAmount: number;
          paidAmount: number;
          balance: number;
          disputedAmount: number;
          status: string;
          matchStatus: string;
        }[];
      }>('/procurement/bills'),
    enabled: Boolean(company?.id),
  });

  const extractMut = useMutation({
    mutationFn: () => api<{ draft: { supplierName?: string; vendorInvoiceRef?: string; lines?: { description: string; quantity: number; unitPrice: number }[] } }>('/procurement/bills/extract-draft', { method: 'POST', body: { rawText } }),
    onSuccess: async (r) => {
      const d = r.draft;
      await api('/procurement/bills', {
        method: 'POST',
        body: {
          supplierName: d.supplierName || 'Extracted Vendor',
          vendorInvoiceRef: d.vendorInvoiceRef || null,
          asDraft: true,
          notes: 'AI-extracted draft — please verify before approving',
          lines: d.lines?.length ? d.lines : [{ description: 'Invoice item', quantity: 1, unitPrice: 0 }],
        },
      });
      toast.success(t('AI extracted bill saved as DRAFT for review', 'AI បានស្រង់វិក្កយបត្រទុកជា DRAFT សម្រាប់ពិនិត្យ'));
      setOpenOcr(false);
      setRawText('');
      void qc.invalidateQueries({ queryKey: ['procurement'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const overrideMut = useMutation({
    mutationFn: (id: string) => api(`/procurement/bills/${id}/match-override`, { method: 'POST', body: {} }),
    onSuccess: () => {
      toast.success(t('3-way match variance approved', 'បានអនុម័តការផ្ទៀងផ្ទាត់ 3-Way Match'));
      void qc.invalidateQueries({ queryKey: ['procurement'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const payMut = useMutation({
    mutationFn: () =>
      api('/procurement/payments', {
        method: 'POST',
        body: {
          vendorName: payBill!.supplierName,
          method: payMethod,
          amount: Number(payAmt),
          allocations: [{ billId: payBill!.id, amount: Number(payAmt) }],
        },
      }),
    onSuccess: () => {
      toast.success(t('Payment recorded & posted to GL', 'បានកត់ត្រាការបង់ប្រាក់ និងចូលគណនេយ្យ'));
      setPayBill(null);
      void qc.invalidateQueries({ queryKey: ['procurement'] });
      void qc.invalidateQueries({ queryKey: ['accounting'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const items = q.data?.items ?? [];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-slate-500">
          {t('Duplicate invoice protection + 3-way matching (PO ↔ GRN ↔ Bill) with variance holds.', 'ការពារវិក្កយបត្រស្ទួន និងផ្ទៀងផ្ទាត់ 3-Way Match (PO ↔ GRN ↔ Bill) ដោយស្វ័យប្រវត្តិ។')}
        </p>
        <button type="button" className={btnBlue} onClick={() => setOpenOcr(true)}>
          <Icon name="auto_awesome" className="text-[16px]" /> {t('AI Extract Invoice Draft', 'AI ស្រង់វិក្កយបត្រ (Draft)')}
        </button>
      </div>
      <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
        {q.isLoading ? (
          <Skeleton className="m-4 h-40" />
        ) : items.length === 0 ? (
          <EmptyState icon="receipt_long" title={t('No vendor bills yet', 'មិនទាន់មានវិក្កយបត្រអ្នកផ្គត់ផ្គង់ទេ')} />
        ) : (
          <table className="w-full text-[13px]">
            <thead className="border-b border-slate-100 bg-slate-50 text-left text-[11px] font-bold uppercase text-slate-500">
              <tr>
                <th className="px-4 py-2.5">Bill #</th>
                <th className="px-3 py-2.5">{t('Vendor', 'អ្នកផ្គត់ផ្គង់')}</th>
                <th className="px-3 py-2.5">{t('3-Way Match', 'ផ្ទៀងផ្ទាត់')}</th>
                <th className="px-3 py-2.5 text-right">{t('Total / Owed', 'សរុប / នៅជំពាក់')}</th>
                <th className="px-3 py-2.5">{t('Status', 'ស្ថានភាព')}</th>
                <th className="px-4 py-2.5 text-right">{t('Actions', 'សកម្មភាព')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((b) => (
                <tr key={b.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-2.5">
                    <div className="font-code-mono font-bold text-slate-800">{b.billNumber}</div>
                    {b.vendorInvoiceRef && <div className="text-[11px] text-slate-400">Ref: {b.vendorInvoiceRef}</div>}
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="font-semibold text-slate-900">{b.supplierName}</div>
                    <div className="text-[11px] text-slate-400">{b.category} · Due {b.dueDate ? b.dueDate.slice(0, 10) : '—'}</div>
                  </td>
                  <td className="px-3 py-2.5">
                    <StatusBadge status={b.matchStatus} />
                    {b.disputedAmount > 0 && <div className="mt-0.5 text-[11px] font-semibold text-rose-600">Hold: {money(b.disputedAmount)}</div>}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums">
                    <div className="font-semibold text-slate-900">{money(b.totalAmount)}</div>
                    {b.balance > 0.009 && <div className="text-[11px] font-bold text-amber-700">{t('Owed', 'ជំពាក់')} {money(b.balance)}</div>}
                  </td>
                  <td className="px-3 py-2.5"><StatusBadge status={b.status} /></td>
                  <td className="px-4 py-2.5 text-right">
                    <div className="inline-flex gap-1.5">
                      {b.matchStatus === 'VARIANCE_HOLD' && (
                        <button type="button" className="rounded-lg bg-amber-50 px-2.5 py-1 text-[11px] font-bold text-amber-800 hover:bg-amber-100" onClick={() => overrideMut.mutate(b.id)}>
                          {t('Approve Hold', 'អនុម័ត')}
                        </button>
                      )}
                      {['APPROVED', 'PARTIAL'].includes(b.status) && b.balance > b.disputedAmount + 0.009 && (
                        <button
                          type="button"
                          className="rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-emerald-700"
                          onClick={() => {
                            setPayBill(b);
                            setPayAmt(String(Math.max(0, Math.round((b.balance - b.disputedAmount) * 100) / 100)));
                          }}
                        >
                          {t('Pay', 'បង់ប្រាក់')}
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <Modal open={openOcr} onClose={() => setOpenOcr(false)} title={t('AI Invoice Draft Extractor', 'AI ស្រង់ព័ត៌មានវិក្កយបត្រ (Draft)')}>
        <div className="space-y-3 text-sm">
          <p className="text-xs text-slate-500">
            {t('Paste vendor invoice text / OCR text below. AI extracts vendor, invoice #, and items into a DRAFT bill for your review.', 'បិទភ្ជាប់អត្ថបទវិក្កយបត្រខាងក្រោម។ AI នឹងបង្កើតជា DRAFT ដើម្បីឱ្យអ្នកពិនិត្យមុនអនុម័ត។')}
          </p>
          <textarea rows={6} className="w-full rounded-xl border border-slate-200 p-3 text-xs focus:border-blue-500 focus:outline-none" value={rawText} onChange={(e) => setRawText(e.target.value)} placeholder="Vendor: ABC Trading Co.&#10;Invoice #: INV-2026-088&#10;Arabica Beans 20kg x $12 = $240&#10;Total: $240.00" />
          <div className="flex justify-end gap-2">
            <button type="button" className={btnGhost} onClick={() => setOpenOcr(false)}>{t('Cancel', 'បោះបង់')}</button>
            <button type="button" className={btnBlue} disabled={rawText.trim().length < 5 || extractMut.isPending} onClick={() => extractMut.mutate()}>
              <Icon name="auto_awesome" className="text-[16px]" /> {t('Extract into Draft', 'ស្រង់ជា Draft')}
            </button>
          </div>
        </div>
      </Modal>

      <Modal open={Boolean(payBill)} onClose={() => setPayBill(null)} title={`${t('Pay Vendor Bill', 'បង់វិក្កយបត្រ')} · ${payBill?.billNumber ?? ''}`}>
        <div className="space-y-3 text-sm">
          <div className="rounded-xl bg-slate-50 p-3 text-xs">
            <div className="font-bold text-slate-900">{payBill?.supplierName}</div>
            <div className="text-slate-500">{t('Balance due:', 'ប្រាក់នៅជំពាក់៖')} <b>{money(payBill?.balance ?? 0)}</b></div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <select className={inputCls} value={payMethod} onChange={(e) => setPayMethod(e.target.value as typeof payMethod)}>
              <option value="BANK_TRANSFER">{t('Bank Transfer', 'ផ្ទេរប្រាក់ធនាគារ')}</option>
              <option value="CASH">{t('Cash', 'សាច់ប្រាក់')}</option>
              <option value="KHQR">KHQR</option>
            </select>
            <input className={cx(inputCls, 'text-right font-bold')} inputMode="decimal" value={payAmt} onChange={(e) => setPayAmt(e.target.value.replace(/[^0-9.]/g, ''))} placeholder="$ Amount" />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" className={btnGhost} onClick={() => setPayBill(null)}>{t('Cancel', 'បោះបង់')}</button>
            <button type="button" className={btnBlue} disabled={!(Number(payAmt) > 0) || payMut.isPending} onClick={() => payMut.mutate()}>{t('Confirm Payment', 'បញ្ជាក់ការបង់')}</button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

/* ───────────────────────── Payments & Returns Tabs ───────────────────────── */

export function VendorPaymentsTab() {
  const { t } = useI18n();
  const company = useActiveCompany();
  const q = useQuery({
    queryKey: ['procurement', 'payments', company?.id],
    queryFn: () =>
      api<{ items: { id: string; paymentNumber: string; vendorName: string; paymentDate: string; method: string; amount: number; discountTaken: number; isAdvance: boolean; status: string }[] }>('/procurement/payments'),
    enabled: Boolean(company?.id),
  });
  const items = q.data?.items ?? [];
  return (
    <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
      {q.isLoading ? (
        <Skeleton className="m-4 h-40" />
      ) : items.length === 0 ? (
        <EmptyState icon="payments" title={t('No vendor payments recorded yet', 'មិនទាន់មានការបង់ប្រាក់អ្នកផ្គត់ផ្គង់ទេ')} />
      ) : (
        <table className="w-full text-[13px]">
          <thead className="border-b border-slate-100 bg-slate-50 text-left text-[11px] font-bold uppercase text-slate-500">
            <tr>
              <th className="px-4 py-2.5">Payment #</th>
              <th className="px-3 py-2.5">{t('Vendor', 'អ្នកផ្គត់ផ្គង់')}</th>
              <th className="px-3 py-2.5">{t('Method', 'វិធីបង់')}</th>
              <th className="px-3 py-2.5 text-right">{t('Amount', 'ទឹកប្រាក់')}</th>
              <th className="px-4 py-2.5 text-right">{t('Type / Status', 'ប្រភេទ / ស្ថានភាព')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {items.map((p) => (
              <tr key={p.id} className="hover:bg-slate-50/70">
                <td className="px-4 py-2.5 font-code-mono font-bold text-slate-800">{p.paymentNumber}</td>
                <td className="px-3 py-2.5">
                  <div className="font-semibold text-slate-900">{p.vendorName}</div>
                  <div className="text-[11px] text-slate-400">{p.paymentDate.slice(0, 10)}</div>
                </td>
                <td className="px-3 py-2.5 text-slate-700">{p.method}</td>
                <td className="px-3 py-2.5 text-right font-semibold tabular-nums text-slate-900">{money(p.amount)}</td>
                <td className="px-4 py-2.5 text-right">
                  {p.isAdvance && <span className="mr-1.5 rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-bold text-indigo-700">ADVANCE</span>}
                  <StatusBadge status={p.status} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

export function PurchaseReturnsTab() {
  const { t } = useI18n();
  const company = useActiveCompany();
  const qc = useQueryClient();
  const [openNew, setOpenNew] = useState(false);
  const [vendorName, setVendorName] = useState('');
  const [description, setDescription] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [unitCost, setUnitCost] = useState('');
  const [reason, setReason] = useState('');

  const q = useQuery({
    queryKey: ['procurement', 'returns', company?.id],
    queryFn: () =>
      api<{ items: { id: string; returnNumber: string; vendorName: string; returnDate: string; reason: string | null; totalCredit: number; status: string }[] }>('/procurement/returns'),
    enabled: Boolean(company?.id),
  });

  const create = useMutation({
    mutationFn: () =>
      api('/procurement/returns', {
        method: 'POST',
        body: {
          vendorName: vendorName.trim(),
          reason: reason.trim() || null,
          lines: [{ description: description.trim(), quantity: Number(quantity) || 1, unitCost: Number(unitCost) || 0 }],
        },
      }),
    onSuccess: () => {
      toast.success(t('Vendor credit / return posted (Dr A/P / Cr Inventory)', 'បានកត់ត្រាការប្រគល់ទំនិញ និងឥណទានអ្នកផ្គត់ផ្គង់'));
      setOpenNew(false);
      setVendorName('');
      setDescription('');
      setUnitCost('');
      void qc.invalidateQueries({ queryKey: ['procurement'] });
      void qc.invalidateQueries({ queryKey: ['accounting'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const items = q.data?.items ?? [];

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-xs text-slate-500">{t('Purchase returns & vendor credit notes automatically post Dr A/P / Cr Inventory or Expense.', 'ការប្រគល់ទំនិញទៅអ្នកផ្គត់ផ្គង់ នឹងកត់ត្រា Dr A/P / Cr ស្តុក ដោយស្វ័យប្រវត្តិ។')}</p>
        <button type="button" className={btnBlue} onClick={() => setOpenNew(true)}>
          <Icon name="assignment_return" className="text-[16px]" /> {t('New Return / Credit', 'ប្រគល់ទំនិញ / ឥណទានថ្មី')}
        </button>
      </div>
      <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
        {q.isLoading ? (
          <Skeleton className="m-4 h-36" />
        ) : items.length === 0 ? (
          <EmptyState icon="assignment_return" title={t('No purchase returns yet', 'មិនទាន់មានការប្រគល់ទំនិញទេ')} />
        ) : (
          <table className="w-full text-[13px]">
            <thead className="border-b border-slate-100 bg-slate-50 text-left text-[11px] font-bold uppercase text-slate-500">
              <tr>
                <th className="px-4 py-2.5">Credit #</th>
                <th className="px-3 py-2.5">{t('Vendor', 'អ្នកផ្គត់ផ្គង់')}</th>
                <th className="px-3 py-2.5">{t('Reason', 'មូលហេតុ')}</th>
                <th className="px-3 py-2.5 text-right">{t('Credit Amount', 'ទឹកប្រាក់ឥណទាន')}</th>
                <th className="px-4 py-2.5 text-right">{t('Status', 'ស្ថានភាព')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((r) => (
                <tr key={r.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-2.5 font-code-mono font-bold text-slate-800">{r.returnNumber}</td>
                  <td className="px-3 py-2.5 font-semibold text-slate-900">{r.vendorName}</td>
                  <td className="px-3 py-2.5 text-slate-600">{r.reason || '—'}</td>
                  <td className="px-3 py-2.5 text-right font-semibold tabular-nums text-emerald-700">{money(r.totalCredit)}</td>
                  <td className="px-4 py-2.5 text-right"><StatusBadge status={r.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <Modal open={openNew} onClose={() => setOpenNew(false)} title={t('New Purchase Return / Vendor Credit', 'កត់ត្រាការប្រគល់ទំនិញ / ឥណទាន')}>
        <div className="space-y-3 text-sm">
          <input className={inputCls} value={vendorName} onChange={(e) => setVendorName(e.target.value)} placeholder={t('Vendor name *', 'ឈ្មោះអ្នកផ្គត់ផ្គង់ *')} />
          <input className={inputCls} value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t('Returned item / allowance *', 'ទំនិញប្រគល់វិញ *')} />
          <div className="grid grid-cols-2 gap-2">
            <input className={inputCls} inputMode="numeric" value={quantity} onChange={(e) => setQuantity(e.target.value.replace(/\D/g, ''))} placeholder="Qty" />
            <input className={inputCls} inputMode="decimal" value={unitCost} onChange={(e) => setUnitCost(e.target.value.replace(/[^0-9.]/g, ''))} placeholder="Unit cost $" />
          </div>
          <input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t('Reason (e.g. Damaged on delivery)', 'មូលហេតុ (ឧ. ខូចខាតពេលដឹក)')} />
          <div className="flex justify-end gap-2">
            <button type="button" className={btnGhost} onClick={() => setOpenNew(false)}>{t('Cancel', 'បោះបង់')}</button>
            <button type="button" className={btnBlue} disabled={!vendorName.trim() || !description.trim() || create.isPending} onClick={() => create.mutate()}>{t('Post Credit Note', 'កត់ត្រាឥណទាន')}</button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
