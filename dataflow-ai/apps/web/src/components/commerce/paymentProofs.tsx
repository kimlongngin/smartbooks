import { useQuery } from '@tanstack/react-query';
import { Icon, Modal } from '@/components/ui';
import { api, buildUrl, getActiveCompanyId } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';

interface Proof {
  id: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  payerName: string | null;
  reference: string | null;
  createdAt: string;
}

/** The order's proof-of-payment files (from the customer's pay page), so staff can check before recording payment. */
export function PaymentProofsModal({
  order,
  onClose,
  onRecordPayment,
  kind = 'order',
}: {
  order: { id: string; orderNumber: string; customerName: string; grandTotal: number; paidAmount: number; paymentClaimNote?: string | null } | null;
  onClose: () => void;
  onRecordPayment?: () => void;
  /** 'order' = sales order; 'enrollment' = short-course registration */
  kind?: 'order' | 'enrollment';
}) {
  const listPath = kind === 'enrollment' ? `/education/enrollments/${order?.id}/payment-proofs` : `/sales/orders/${order?.id}/payment-proofs`;
  const filePath = (id: string) => (kind === 'enrollment' ? `/education/payment-proofs/${id}/file` : `/sales/payment-proofs/${id}/file`);
  const q = useQuery({
    queryKey: ['payment-proofs', kind, order?.id],
    queryFn: () => api<{ items: Proof[] }>(listPath),
    enabled: Boolean(order),
  });
  // Files are private: opened through the signed-in API (cookie + company), never a public link
  const fileUrl = (id: string) => buildUrl(filePath(id), { companyId: getActiveCompanyId() ?? undefined });
  const items = q.data?.items ?? [];
  const due = order ? Math.max(0, order.grandTotal - order.paidAmount) : 0;

  return (
    <Modal open={Boolean(order)} onClose={onClose} title={order ? `Payment proof — ${order.orderNumber} · ${order.customerName}` : 'Payment proof'} wide>
      {order && (
        <div className="space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-amber-50 px-3 py-2 text-amber-900">
            <span>
              <Icon name="notifications_active" className="mr-1 align-middle text-[15px]" />
              The customer says they paid. Check the proof against your bank app, then record the payment.
            </span>
            <span className="font-code-mono font-bold">Due ${due.toFixed(2)}</span>
          </div>
          {order.paymentClaimNote && <div className="text-on-surface-variant">Customer note: {order.paymentClaimNote}</div>}
          {q.isLoading ? (
            <div className="py-6 text-center text-outline">Loading…</div>
          ) : items.length === 0 ? (
            <div className="rounded-2xl bg-surface-container-low/60 py-6 text-center text-outline">No file was attached — ask the customer for a screenshot if needed.</div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {items.map((p) => (
                <div key={p.id} className="overflow-hidden rounded-2xl ring-1 ring-outline-variant/25">
                  {p.mimeType.startsWith('image/') ? (
                    <a href={fileUrl(p.id)} target="_blank" rel="noopener noreferrer" title="Open full size">
                      <img src={fileUrl(p.id)} alt={`Payment proof ${p.originalName}`} className="h-64 w-full bg-surface-container-low object-contain" />
                    </a>
                  ) : (
                    <a href={fileUrl(p.id)} target="_blank" rel="noopener noreferrer" className="flex h-64 flex-col items-center justify-center gap-2 bg-surface-container-low text-primary">
                      <Icon name="picture_as_pdf" className="text-[40px]" />
                      <span className="font-bold">Open PDF</span>
                    </a>
                  )}
                  <div className="space-y-0.5 px-3 py-2">
                    <div className="truncate font-semibold">{p.originalName}</div>
                    <div className="text-[10px] text-outline">
                      {fmtDateTime(p.createdAt)} · {(p.sizeBytes / 1024).toFixed(0)} KB
                      {p.payerName ? ` · ${p.payerName}` : ''}
                      {p.reference ? ` · Ref ${p.reference}` : ''}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={onClose} className="h-9 rounded-full bg-surface-container px-4 font-bold">Close</button>
            {onRecordPayment && due > 0 && (
              <button type="button" onClick={onRecordPayment} className="h-9 rounded-full bg-emerald-600 px-5 font-bold text-white">
                Record payment
              </button>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}
