import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { EmptyState, Icon, Modal, Skeleton } from '@/components/ui';
import { api, downloadUrl, errorMessage } from '@/lib/api';
import { cx, fmtDateTime } from '@/lib/format';
import { toast } from '@/stores';
import { money } from './types';
import { Btn } from './Btn';

interface CourseDoc {
  id: string;
  documentNumber: string;
  docType: 'SCHOOL_REGISTRATION' | 'TUITION_RECEIPT';
  title: string;
  status: string;
  paymentStatus: string;
  currency: string;
  totalAmount: number;
  paidAmount: number;
  studentName: string | null;
  studentCode: string | null;
  course: string | null;
  enrollmentId: string | null;
  classId: string | null;
  enrollmentStatus: string | null;
  createdAt: string;
}

type Filter = 'all' | 'registrations' | 'receipts' | 'unpaid' | 'paid';
const input = 'h-9 rounded-xl bg-surface-container-lowest px-3 text-xs ring-1 ring-outline-variant/30 focus:outline-none focus:ring-2 focus:ring-primary';

/**
 * Every registration form and tuition receipt — from class registrations and from before classes existed.
 * Class documents open their class (payments there keep installments and accounts right);
 * older documents can still take a payment or be voided here.
 */
export function CourseDocumentsTab({ onOpenClass }: { onOpenClass: (classId: string) => void }) {
  const qc = useQueryClient();
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [course, setCourse] = useState('');
  const [payDoc, setPayDoc] = useState<CourseDoc | null>(null);
  const q = useQuery({ queryKey: ['education', 'documents'], queryFn: () => api<{ items: CourseDoc[] }>('/education/documents') });
  const refresh = () => void qc.invalidateQueries({ queryKey: ['education'] });

  const voidDoc = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => api(`/documents/documents/${id}/void`, { method: 'POST', body: { reason } }),
    onSuccess: () => (toast.success('Document voided'), refresh()),
    onError: (e) => toast.error(errorMessage(e)),
  });

  const items = useMemo(() => q.data?.items ?? [], [q.data]);
  const courses = useMemo(() => [...new Set(items.map((d) => d.course).filter(Boolean) as string[])].sort(), [items]);
  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    return items.filter((d) => {
      if (filter === 'registrations' && d.docType !== 'SCHOOL_REGISTRATION') return false;
      if (filter === 'receipts' && d.docType !== 'TUITION_RECEIPT') return false;
      if (filter === 'unpaid' && (d.docType !== 'SCHOOL_REGISTRATION' || d.paymentStatus === 'PAID' || d.status === 'VOIDED')) return false;
      if (filter === 'paid' && d.paymentStatus !== 'PAID') return false;
      if (course && d.course !== course) return false;
      if (s && !`${d.documentNumber} ${d.studentName ?? ''} ${d.studentCode ?? ''} ${d.course ?? ''}`.toLowerCase().includes(s)) return false;
      return true;
    });
  }, [items, filter, search, course]);

  const regs = items.filter((d) => d.docType === 'SCHOOL_REGISTRATION' && d.status !== 'VOIDED');
  const billed = regs.reduce((a, d) => a + d.totalAmount, 0);
  const collected = regs.reduce((a, d) => a + d.paidAmount, 0);

  if (q.isLoading) return <Skeleton className="h-64" />;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1 text-[11px]">
          {(
            [
              ['all', `All (${items.length})`, 'select_all'],
              ['registrations', 'Registration forms', 'assignment_ind'],
              ['receipts', 'Receipts', 'receipt_long'],
              ['unpaid', 'Unpaid / part paid', 'pending_actions'],
              ['paid', 'Paid', 'task_alt'],
            ] as [Filter, string, string][]
          ).map(([k, label, icon]) => (
            <button
              key={k}
              type="button"
              aria-pressed={filter === k}
              onClick={() => setFilter(k)}
              className={cx('inline-flex h-8 items-center gap-1 rounded-full px-3 font-bold transition-all', filter === k ? 'bg-on-surface text-surface shadow-sm' : 'bg-surface-container-lowest text-on-surface-variant ring-1 ring-outline-variant/20 hover:text-primary hover:ring-primary/30')}
            >
              <Icon name={icon} className="text-[15px]" /> {label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          <select aria-label="Course" value={course} onChange={(e) => setCourse(e.target.value)} className={input}>
            <option value="">All courses</option>
            {courses.map((c) => <option key={c}>{c}</option>)}
          </select>
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search student, number…" className={cx(input, 'w-56')} />
        </div>
      </div>
      <div className="flex flex-wrap gap-3 text-xs text-on-surface-variant">
        <span>Billed <b className="font-code-mono text-on-surface">{money(billed)}</b></span>
        <span>Collected <b className="font-code-mono text-emerald-700">{money(collected)}</b></span>
        <span>Still owed <b className="font-code-mono text-amber-700">{money(billed - collected)}</b></span>
      </div>

      <div className="overflow-x-auto rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
        {rows.length === 0 ? (
          <EmptyState icon="receipt_long" title="No documents here" description="Registration forms and receipts appear here when students register for a class and pay." />
        ) : (
          <table className="w-full text-left text-xs">
            <thead className="bg-surface-container-low/60 text-[10px] uppercase text-outline">
              <tr>
                <th className="px-4 py-2">Document</th>
                <th className="px-3 py-2">Student</th>
                <th className="px-3 py-2">Course / class</th>
                <th className="px-3 py-2">Amount</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-4 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-variant/10">
              {rows.map((d) => {
                const voided = d.status === 'VOIDED';
                const legacy = !d.classId;
                const owes = d.docType === 'SCHOOL_REGISTRATION' && !voided && d.totalAmount - d.paidAmount > 0.005;
                return (
                  <tr key={d.id} className={cx('hover:bg-surface-container-low/40', voided && 'opacity-50')}>
                    <td className="px-4 py-2.5">
                      <div className="font-code-mono font-bold text-primary">{d.documentNumber}</div>
                      <div className="text-[10px] text-outline">{d.docType === 'SCHOOL_REGISTRATION' ? 'Registration form / invoice' : 'Receipt'} · {fmtDateTime(d.createdAt)}</div>
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="font-semibold">{d.studentName ?? '—'}</div>
                      {d.studentCode && <div className="font-code-mono text-[10px] text-outline">{d.studentCode}</div>}
                    </td>
                    <td className="max-w-[16rem] px-3 py-2.5">
                      {d.course ?? <span className="text-outline">—</span>}
                      {legacy && <div className="text-[10px] text-outline">Made before classes (old page)</div>}
                    </td>
                    <td className="px-3 py-2.5 font-code-mono">
                      {d.docType === 'SCHOOL_REGISTRATION' ? (
                        <>
                          <b>{money(d.paidAmount, d.currency)}</b> / {money(d.totalAmount, d.currency)}
                        </>
                      ) : (
                        <b className="text-emerald-700">{money(d.paidAmount, d.currency)}</b>
                      )}
                    </td>
                    <td className="px-3 py-2.5">
                      <span
                        className={cx(
                          'rounded-full px-2 py-0.5 text-[10px] font-bold',
                          voided ? 'bg-surface-container text-outline' : d.paymentStatus === 'PAID' ? 'bg-emerald-100 text-emerald-800' : d.paymentStatus === 'PARTIAL' ? 'bg-amber-100 text-amber-800' : 'bg-rose-100 text-rose-800',
                        )}
                      >
                        {voided ? 'Voided' : d.paymentStatus === 'PAID' ? 'Paid' : d.paymentStatus === 'PARTIAL' ? 'Part paid' : 'Unpaid'}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <div className="inline-flex flex-wrap justify-end gap-1">
                        <Btn size="xs" icon="picture_as_pdf" onClick={() => downloadUrl(`/documents/documents/${d.id}/pdf`)}>
                          PDF
                        </Btn>
                        {d.classId && (
                          <Btn size="xs" icon="groups" trailingIcon="arrow_forward" onClick={() => onOpenClass(d.classId!)} title="Payments, discounts and certificates are handled in the class roster">
                            Open class
                          </Btn>
                        )}
                        {legacy && owes && (
                          <Btn tone="successSoft" size="xs" icon="payments" onClick={() => setPayDoc(d)}>
                            Record payment
                          </Btn>
                        )}
                        {legacy && !voided && (
                          <Btn
                            tone="danger"
                            size="xs"
                            icon="block"
                            disabled={voidDoc.isPending}
                            onClick={() => {
                              const reason = window.prompt(`Void ${d.documentNumber}? Reason:`);
                              if (reason && reason.trim().length >= 3) voidDoc.mutate({ id: d.id, reason });
                            }}
                          >
                            Void
                          </Btn>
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
      <LegacyPaymentModal doc={payDoc} onClose={() => setPayDoc(null)} onSaved={refresh} />
    </div>
  );
}

/** Payment on a registration form made before classes existed (new registrations are paid in their class roster). */
function LegacyPaymentModal({ doc, onClose, onSaved }: { doc: CourseDoc | null; onClose: () => void; onSaved: () => void }) {
  const owes = doc ? Math.max(0, doc.totalAmount - doc.paidAmount) : 0;
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState('Bakong KHQR');
  const [reference, setReference] = useState('');
  const save = useMutation({
    mutationFn: () =>
      api<{ generatedReceiptId: string | null }>(`/documents/documents/${doc!.id}/record-payment`, {
        method: 'POST',
        body: { amount: Number(amount || owes), paymentMethod: method, paymentReference: reference || null, generateReceipt: true },
      }),
    onSuccess: (r) => {
      toast.success('Payment recorded — receipt issued');
      if (r.generatedReceiptId) downloadUrl(`/documents/documents/${r.generatedReceiptId}/pdf`);
      setAmount('');
      setReference('');
      onSaved();
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Modal open={Boolean(doc)} onClose={onClose} title={doc ? `Record payment — ${doc.documentNumber}` : 'Payment'}>
      {doc && (
        <div className="space-y-3 text-xs">
          <div className="rounded-2xl bg-surface-container-low/60 p-3 font-code-mono">
            {doc.studentName} · still owes <b>{money(owes, doc.currency)}</b>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <input type="number" min={0.01} max={owes} step="any" aria-label="Amount" className={input} value={amount} placeholder={owes.toFixed(2)} onChange={(e) => setAmount(e.target.value)} />
            <select aria-label="Method" className={input} value={method} onChange={(e) => setMethod(e.target.value)}>
              {['Bakong KHQR', 'Cash', 'Bank transfer', 'Card'].map((m) => <option key={m}>{m}</option>)}
            </select>
          </div>
          <input className={cx(input, 'w-full')} value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Reference (optional)" />
          <div className="flex justify-end gap-2">
            <Btn size="md" icon="close" onClick={onClose}>Cancel</Btn>
            <Btn tone="success" size="md" icon="receipt_long" loading={save.isPending} disabled={Number(amount || owes) <= 0 || Number(amount || owes) > owes + 0.009} onClick={() => save.mutate()}>
              Record & print receipt
            </Btn>
          </div>
        </div>
      )}
    </Modal>
  );
}
