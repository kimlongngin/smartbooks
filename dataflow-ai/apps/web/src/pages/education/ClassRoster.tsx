import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { EmptyState, Icon, Modal, Skeleton } from '@/components/ui';
import { PaymentProofsModal } from '@/components/commerce/paymentProofs';
import { api, downloadUrl, errorMessage } from '@/lib/api';
import { cx, fmtDateTime } from '@/lib/format';
import { toast } from '@/stores';
import { Btn } from './Btn';
import { CLASS_STATUS, EXPERIENCE, STATUS_LABEL, fmtDay, fullUrl, money, type ClassDetail, type Enrollment, type Session } from './types';

const input = 'h-9 w-full rounded-xl bg-surface-container-low px-3 text-xs ring-1 ring-outline-variant/30 focus:outline-none focus:ring-2 focus:ring-primary';

/** One class: who registered, what they owe (installments), attendance and certificates. */
export function ClassRoster({ classId, isAdmin, onBack }: { classId: string; isAdmin: boolean; onBack: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['education', 'class', classId], queryFn: () => api<ClassDetail>(`/education/classes/${classId}`), refetchInterval: 30_000 });
  const refresh = () => void qc.invalidateQueries({ queryKey: ['education'] });
  const [view, setView] = useState<'students' | 'attendance'>('students');
  const [filter, setFilter] = useState<'all' | 'approval' | 'owing' | 'overdue' | 'waitlist'>('all');
  const [addOpen, setAddOpen] = useState(false);
  const [payFor, setPayFor] = useState<Enrollment | null>(null);
  const [discountFor, setDiscountFor] = useState<Enrollment | null>(null);
  const [proofFor, setProofFor] = useState<Enrollment | null>(null);
  const [detailFor, setDetailFor] = useState<Enrollment | null>(null);

  const act = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: unknown }) => api(path, { method: 'POST', body: body ?? {} }),
    onSuccess: () => refresh(),
    onError: (e) => toast.error(errorMessage(e)),
  });

  const rows = useMemo(() => {
    const all = q.data?.enrollments ?? [];
    return all.filter((e) => {
      if (filter === 'owing') return e.status !== 'CANCELLED' && e.status !== 'WAITLIST' && e.total - e.paidAmount > 0.005;
      if (filter === 'overdue') return e.overdueAmount > 0;
      if (filter === 'waitlist') return e.status === 'WAITLIST';
      if (filter === 'approval') return e.status === 'PENDING_APPROVAL';
      return true;
    });
  }, [q.data, filter]);

  if (q.isLoading || !q.data) return <Skeleton className="h-72" />;
  const { class: cls } = q.data;
  const copy = async (text: string, msg: string) => {
    await navigator.clipboard.writeText(text).catch(() => undefined);
    toast.success(msg);
  };
  const issueCert = async (e: Enrollment) => {
    const el = await api<{ eligible: boolean; reasons: string[] }>(`/education/enrollments/${e.id}/certificate/eligibility`).catch(() => null);
    if (el && !el.eligible) {
      if (!isAdmin) return toast.error(`Not eligible yet: ${el.reasons.join(' ')}`);
      if (!window.confirm(`${e.trainee.fullName} is not eligible yet:\n• ${el.reasons.join('\n• ')}\n\nIssue the certificate anyway?`)) return;
      return act.mutate({ path: `/education/enrollments/${e.id}/certificate`, body: { override: true } }, { onSuccess: () => toast.success('Certificate issued') });
    }
    act.mutate({ path: `/education/enrollments/${e.id}/certificate` }, { onSuccess: () => toast.success('Certificate issued') });
  };

  const totals = q.data.enrollments
    .filter((e) => e.status !== 'CANCELLED' && e.status !== 'WAITLIST')
    .reduce((t, e) => ({ billed: t.billed + e.total, paid: t.paid + e.paidAmount, overdue: t.overdue + e.overdueAmount }), { billed: 0, paid: 0, overdue: 0 });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-3xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15">
        <div className="min-w-0">
          <Btn tone="ghost" size="xs" icon="arrow_back" onClick={onBack} className="-ml-2.5 text-primary">All courses</Btn>
          <h2 className="text-lg font-black">{cls.course.title} · {cls.name}</h2>
          <div className="mt-0.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-on-surface-variant">
            <span className={cx('rounded-full px-2 py-0.5 font-bold', CLASS_STATUS[cls.status].cls)}>{CLASS_STATUS[cls.status].label}</span>
            <span>{fmtDay(cls.startDate)}{cls.endDate ? ` → ${fmtDay(cls.endDate)}` : ''}</span>
            {cls.schedule && <span>{cls.schedule}</span>}
            {cls.teacherName && <span>Teacher: {cls.teacherName}</span>}
            <span>Seats {q.data.seatsTaken}{cls.capacity ? ` / ${cls.capacity}` : ''}</span>
            <span>Collected {money(totals.paid)} of {money(totals.billed)}</span>
            {totals.overdue > 0 && <span className="font-bold text-error">{money(totals.overdue)} overdue</span>}
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Btn size="md" icon="link" disabled={cls.status === 'DRAFT'} title={cls.status === 'DRAFT' ? 'Open the class for registration first' : undefined} onClick={() => copy(fullUrl(q.data!.publicPath), 'Registration link copied')}>
            Copy registration link
          </Btn>
          <Btn tone="primary" size="md" icon="person_add" onClick={() => setAddOpen(true)}>
            Add student
          </Btn>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex gap-1 rounded-full bg-surface-container-lowest p-1 ring-1 ring-outline-variant/15">
          {(['students', 'attendance'] as const).map((v) => (
            <button key={v} type="button" onClick={() => setView(v)} className={cx('inline-flex h-8 items-center gap-1.5 rounded-full px-4 text-xs font-bold transition-all', view === v ? 'bg-primary text-white shadow-sm' : 'text-on-surface-variant hover:text-primary')}>
              <Icon name={v === 'students' ? 'groups' : 'event_available'} className="text-[16px]" />
              {v === 'students' ? `Students (${q.data!.enrollments.filter((e) => e.status !== 'CANCELLED').length})` : `Attendance (${cls.sessions.length} sessions)`}
            </button>
          ))}
        </div>
        {view === 'students' && (
          <div className="flex gap-1 text-[11px]">
            {(
              [
                ['all', 'All', 'select_all'],
                ['approval', `To accept (${q.data!.enrollments.filter((x) => x.status === 'PENDING_APPROVAL').length})`, 'how_to_reg'],
                ['owing', 'Still owe', 'account_balance_wallet'],
                ['overdue', 'Overdue', 'schedule'],
                ['waitlist', 'Waitlist', 'hourglass_top'],
              ] as const
            ).map(([k, label, icon]) => (
              <button
                key={k}
                type="button"
                aria-pressed={filter === k}
                onClick={() => setFilter(k)}
                className={cx('inline-flex h-7 items-center gap-1 rounded-full px-3 font-bold transition-all', filter === k ? 'bg-on-surface text-surface shadow-sm' : 'bg-surface-container-low text-on-surface-variant hover:bg-surface-container hover:text-primary')}
              >
                <Icon name={icon} className="text-[14px]" /> {label}
              </button>
            ))}
          </div>
        )}
      </div>

      {view === 'students' ? (
        <div className="overflow-x-auto rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
          {rows.length === 0 ? (
            <EmptyState icon="groups" title={filter === 'all' ? 'No students yet' : 'Nobody here'} description={filter === 'all' ? 'Share the registration link, or add a student yourself.' : undefined} />
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="bg-surface-container-low/60 text-[10px] uppercase text-outline">
                <tr>
                  <th className="px-4 py-2">Student</th>
                  <th className="px-3 py-2">Experience</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Payments</th>
                  <th className="px-3 py-2">Attendance</th>
                  <th className="px-4 py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-outline-variant/10">
                {rows.map((e) => {
                  const owes = Math.max(0, e.total - e.paidAmount);
                  const active = e.status !== 'CANCELLED' && e.status !== 'WAITLIST' && e.status !== 'PENDING_APPROVAL';
                  return (
                    <tr key={e.id} className={cx('align-top hover:bg-surface-container-low/40', e.status === 'CANCELLED' && 'opacity-50')}>
                      <td className="px-4 py-2.5">
                        <button type="button" onClick={() => setDetailFor(e)} className="text-left font-bold hover:text-primary hover:underline">{e.trainee.fullName}</button>
                        <div className="text-[10px] text-outline">{e.trainee.phone}{e.trainee.telegram ? ` · ${e.trainee.telegram}` : ''}</div>
                        <div className="text-[10px] text-outline">
                          {e.trainee.code}
                          {e.trainee.gender ? ` · ${e.trainee.gender.toLowerCase()}` : ''}
                          {e.isMinor ? ` · under 18 (${e.trainee.guardianName ?? 'guardian'})` : ''}
                          {e.source === 'PUBLIC_LINK' ? ' · via link' : ''}
                        </div>
                      </td>
                      <td className="max-w-[14rem] px-3 py-2.5">
                        {e.experienceLevel ? <span className="font-semibold">{EXPERIENCE[e.experienceLevel]?.en ?? e.experienceLevel}</span> : <span className="text-outline">—</span>}
                        {e.experience && <div className="line-clamp-2 text-[10px] text-on-surface-variant" title={e.experience}>{e.experience}</div>}
                      </td>
                      <td className="px-3 py-2.5">
                        <span className={cx('rounded-full px-2 py-0.5 text-[10px] font-bold', STATUS_LABEL[e.status].cls)}>{STATUS_LABEL[e.status].label}</span>
                        {e.status === 'CANCELLED' && e.statusNote && <div className="mt-0.5 max-w-[10rem] text-[10px] text-outline">{e.statusNote}</div>}
                        {e.paymentClaimedAt && e.paymentStatus !== 'PAID' && (
                          <Btn tone="warning" size="xs" icon="receipt" onClick={() => setProofFor(e)} className="mt-1 h-6 px-2 text-[10px]">
                            Says paid{e.proofs ? ' · View proof' : ''}
                          </Btn>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="font-code-mono">
                          <b>{money(e.paidAmount)}</b> / {money(e.total)}
                          {e.discountAmount > 0 && <span className="ml-1 text-[10px] text-rose-700" title={e.discountReason ?? undefined}>−{money(e.discountAmount)}</span>}
                        </div>
                        {active && e.payPlan === 'INSTALLMENTS' && (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {e.installments.map((i, idx) => (
                              <span
                                key={idx}
                                title={`${i.label}: ${money(i.amount)}${i.dueDate ? ` due ${fmtDay(i.dueDate)}` : ' at registration'}`}
                                className={cx('rounded-full px-1.5 py-0.5 text-[9px] font-bold', i.status === 'PAID' ? 'bg-emerald-100 text-emerald-800' : i.overdue ? 'bg-error-container text-error' : 'bg-surface-container text-on-surface-variant')}
                              >
                                {i.label} {i.status === 'PAID' ? '✓' : money(i.remaining)}
                              </span>
                            ))}
                          </div>
                        )}
                        {active && owes > 0.005 && e.nextDueDate && <div className="text-[10px] text-outline">Next due {fmtDay(e.nextDueDate)}</div>}
                      </td>
                      <td className="px-3 py-2.5 font-code-mono">{e.attendancePct === null ? <span className="text-outline">—</span> : <span className={e.attendancePct < 80 ? 'text-amber-700' : 'text-emerald-700'}>{e.attendancePct}%</span>}<div className="text-[10px] text-outline">{e.attended} of {q.data!.attendance.held}</div></td>
                      <td className="px-4 py-2.5 text-right">
                        <div className="inline-flex max-w-[18rem] flex-wrap justify-end gap-1">
                          {e.status === 'PENDING_APPROVAL' && (
                            <>
                              <Btn tone="success" size="xs" icon="check_circle" disabled={act.isPending} onClick={() => act.mutate({ path: `/education/enrollments/${e.id}/accept` }, { onSuccess: () => toast.success(`${e.trainee.fullName} accepted — invoice issued; they can pay from their link`) })}>
                                Accept
                              </Btn>
                              <Btn
                                tone="danger"
                                size="xs"
                                icon="block"
                                disabled={act.isPending}
                                onClick={() => {
                                  const reason = window.prompt(`Why can't ${e.trainee.fullName} join? (they will see this)`, 'The class is not suitable for your level');
                                  if (reason && reason.trim().length >= 2) act.mutate({ path: `/education/enrollments/${e.id}/reject`, body: { reason } });
                                }}
                              >
                                Not accepted
                              </Btn>
                              {e.payPath && <Btn size="xs" square icon="link" onClick={() => copy(fullUrl(e.payPath!), 'Student page link copied')} title="The student's own registration page" aria-label={`Copy ${e.trainee.fullName}'s page link`} />}
                            </>
                          )}
                          {e.status === 'WAITLIST' && <Btn tone="info" size="xs" icon="event_seat" disabled={act.isPending} onClick={() => act.mutate({ path: `/education/enrollments/${e.id}/promote` }, { onSuccess: () => toast.success(`${e.trainee.fullName} moved into the class`) })}>Give seat</Btn>}
                          {active && owes > 0.005 && <Btn tone="successSoft" size="xs" icon="payments" onClick={() => setPayFor(e)}>Record payment</Btn>}
                          {active && owes > 0.005 && e.payPath && <Btn size="xs" icon="link" onClick={() => copy(fullUrl(e.payPath!), 'Pay link copied — send it on Telegram')}>Pay link</Btn>}
                          {active && owes > 0.005 && <Btn size="xs" icon="sell" onClick={() => setDiscountFor(e)}>Discount</Btn>}
                          {e.registrationDocumentId && <Btn size="xs" icon="picture_as_pdf" onClick={() => downloadUrl(`/documents/documents/${e.registrationDocumentId}/pdf`)}>Form PDF</Btn>}
                          {active && cls.course.certificateEnabled && !e.certificateNo && <Btn tone="violet" size="xs" icon="workspace_premium" onClick={() => issueCert(e)}>Certificate</Btn>}
                          {e.certificateNo && (
                            <>
                              <Btn tone="violet" size="xs" icon="download" onClick={() => downloadUrl(`/education/enrollments/${e.id}/certificate/pdf`)} title="Download the certificate PDF">{e.certificateNo}</Btn>
                              {e.certificateVerifyUrl && <Btn tone="violet" size="xs" square icon="verified" onClick={() => copy(e.certificateVerifyUrl!, 'Certificate link copied')} title="Link to share or check the certificate" aria-label="Copy certificate link" />}
                            </>
                          )}
                          {e.status !== 'CANCELLED' && e.status !== 'PENDING_APPROVAL' && e.paidAmount <= 0 && (
                            <Btn
                              tone="danger"
                              size="xs"
                              icon="cancel"
                              disabled={act.isPending}
                              onClick={() => {
                                const reason = window.prompt(`Cancel ${e.trainee.fullName}'s registration? Reason:`);
                                if (reason && reason.trim().length >= 2) act.mutate({ path: `/education/enrollments/${e.id}/cancel`, body: { reason } });
                              }}
                            >
                              Cancel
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
      ) : (
        <AttendanceView data={q.data} onChanged={refresh} />
      )}

      <AddStudentModal open={addOpen} classId={classId} hasPlan={cls.installmentPlan.length > 1} onClose={() => setAddOpen(false)} onSaved={refresh} />
      <PaymentModal e={payFor} onClose={() => setPayFor(null)} onSaved={refresh} />
      <DiscountModal e={discountFor} onClose={() => setDiscountFor(null)} onSaved={refresh} />
      <StudentDetailModal e={detailFor} onClose={() => setDetailFor(null)} />
      <PaymentProofsModal
        kind="enrollment"
        order={proofFor ? { id: proofFor.id, orderNumber: proofFor.trainee.code, customerName: proofFor.trainee.fullName, grandTotal: proofFor.total, paidAmount: proofFor.paidAmount, paymentClaimNote: proofFor.paymentClaimNote } : null}
        onClose={() => setProofFor(null)}
        onRecordPayment={() => {
          const e = proofFor;
          setProofFor(null);
          setPayFor(e);
        }}
      />
    </div>
  );
}

function AddStudentModal({ open, classId, hasPlan, onClose, onSaved }: { open: boolean; classId: string; hasPlan: boolean; onClose: () => void; onSaved: () => void }) {
  const blank = { fullName: '', phone: '', telegram: '', gender: '', isMinor: false, guardianName: '', guardianPhone: '', experienceLevel: '', experience: '', payPlan: 'FULL' };
  const [f, setF] = useState(blank);
  const save = useMutation({
    mutationFn: () =>
      api<{ created: boolean; enrollment: { status: string } }>(`/education/classes/${classId}/enrollments`, {
        method: 'POST',
        body: {
          fullName: f.fullName,
          phone: f.phone,
          telegram: f.telegram || null,
          gender: f.gender || null,
          isMinor: f.isMinor,
          guardianName: f.isMinor ? f.guardianName || null : null,
          guardianPhone: f.isMinor ? f.guardianPhone || null : null,
          experienceLevel: f.experienceLevel || null,
          experience: f.experience || null,
          payPlan: f.payPlan,
        },
      }),
    onSuccess: (r) => {
      toast.success(!r.created ? 'Already registered in this class' : r.enrollment.status === 'WAITLIST' ? 'Class is full — added to the waitlist' : 'Student added — the registration form is ready');
      setF(blank);
      onSaved();
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Modal open={open} onClose={onClose} title="Add a student to this class" wide>
      <StudentFields f={f} setF={setF} hasPlan={hasPlan} />
      <div className="mt-3 flex justify-end gap-2 text-xs">
        <Btn size="md" icon="close" onClick={onClose}>Cancel</Btn>
        <Btn tone="primary" size="md" icon="person_add" disabled={f.fullName.trim().length < 2 || f.phone.trim().length < 6 || (f.isMinor && !f.guardianName.trim())} loading={save.isPending} onClick={() => save.mutate()}>Add student</Btn>
      </div>
    </Modal>
  );
}

type StudentForm = { fullName: string; phone: string; telegram: string; gender: string; isMinor: boolean; guardianName: string; guardianPhone: string; experienceLevel: string; experience: string; payPlan: string };

export function StudentFields({ f, setF, hasPlan }: { f: StudentForm; setF: (f: StudentForm) => void; hasPlan: boolean }) {
  return (
    <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
      <label className="space-y-1"><span className="text-[10px] font-bold uppercase text-outline">Full name *</span><input className={input} value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} /></label>
      <label className="space-y-1"><span className="text-[10px] font-bold uppercase text-outline">Phone *</span><input className={input} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="012 345 678" /></label>
      <label className="space-y-1"><span className="text-[10px] font-bold uppercase text-outline">Telegram</span><input className={input} value={f.telegram} onChange={(e) => setF({ ...f, telegram: e.target.value })} placeholder="@username or phone" /></label>
      <label className="space-y-1">
        <span className="text-[10px] font-bold uppercase text-outline">Gender</span>
        <select className={input} value={f.gender} onChange={(e) => setF({ ...f, gender: e.target.value })}>
          <option value="">—</option>
          <option value="MALE">Male</option>
          <option value="FEMALE">Female</option>
          <option value="OTHER">Other</option>
        </select>
      </label>
      <label className="flex items-center gap-2 font-semibold sm:col-span-2"><input type="checkbox" checked={f.isMinor} onChange={(e) => setF({ ...f, isMinor: e.target.checked })} /> Under 18 (add a parent / guardian)</label>
      {f.isMinor && (
        <>
          <label className="space-y-1"><span className="text-[10px] font-bold uppercase text-outline">Guardian name *</span><input className={input} value={f.guardianName} onChange={(e) => setF({ ...f, guardianName: e.target.value })} /></label>
          <label className="space-y-1"><span className="text-[10px] font-bold uppercase text-outline">Guardian phone</span><input className={input} value={f.guardianPhone} onChange={(e) => setF({ ...f, guardianPhone: e.target.value })} /></label>
        </>
      )}
      <label className="space-y-1">
        <span className="text-[10px] font-bold uppercase text-outline">Experience level</span>
        <select className={input} value={f.experienceLevel} onChange={(e) => setF({ ...f, experienceLevel: e.target.value })}>
          <option value="">—</option>
          {Object.entries(EXPERIENCE).map(([k, v]) => (
            <option key={k} value={k}>{v.en}</option>
          ))}
        </select>
      </label>
      {hasPlan && (
        <label className="space-y-1">
          <span className="text-[10px] font-bold uppercase text-outline">Payment</span>
          <select className={input} value={f.payPlan} onChange={(e) => setF({ ...f, payPlan: e.target.value })}>
            <option value="FULL">Pay in full</option>
            <option value="INSTALLMENTS">Installments</option>
          </select>
        </label>
      )}
      <label className="space-y-1 sm:col-span-2"><span className="text-[10px] font-bold uppercase text-outline">Experience — helps the teacher</span><textarea rows={3} className={cx(input, 'h-auto py-2')} value={f.experience} onChange={(e) => setF({ ...f, experience: e.target.value })} placeholder="What do they already know? What do they want to learn?" /></label>
    </div>
  );
}

function PaymentModal({ e, onClose, onSaved }: { e: Enrollment | null; onClose: () => void; onSaved: () => void }) {
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState('KHQR');
  const [reference, setReference] = useState('');
  useEffect(() => {
    if (e) {
      setAmount(String((e.amountDueNow > 0 ? e.amountDueNow : Math.max(0, e.total - e.paidAmount)).toFixed(2)));
      setReference('');
    }
  }, [e]);
  const save = useMutation({
    mutationFn: () => api<{ payment: { receiptDocumentId: string | null } }>(`/education/enrollments/${e!.id}/payments`, { method: 'POST', body: { amount: Number(amount), method, reference: reference || null } }),
    onSuccess: (r) => {
      toast.success('Payment recorded — receipt issued');
      if (r.payment.receiptDocumentId) downloadUrl(`/documents/documents/${r.payment.receiptDocumentId}/pdf`);
      onSaved();
      onClose();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const owes = e ? Math.max(0, e.total - e.paidAmount) : 0;
  return (
    <Modal open={Boolean(e)} onClose={onClose} title={e ? `Record payment — ${e.trainee.fullName}` : 'Payment'}>
      {e && (
        <div className="space-y-3 text-xs">
          <div className="rounded-2xl bg-surface-container-low/60 p-3 font-code-mono">
            <div className="flex justify-between"><span>Fee</span><span>{money(e.total)}</span></div>
            <div className="flex justify-between"><span>Paid</span><span>{money(e.paidAmount)}</span></div>
            <div className="flex justify-between font-bold"><span>Still owed</span><span>{money(owes)}</span></div>
            {e.payPlan === 'INSTALLMENTS' && <div className="flex justify-between text-amber-800"><span>Due now</span><span>{money(e.amountDueNow)}</span></div>}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1"><span className="text-[10px] font-bold uppercase text-outline">Amount</span><input type="number" min={0.01} max={owes} step="any" className={input} value={amount} onChange={(ev) => setAmount(ev.target.value)} /></label>
            <label className="space-y-1">
              <span className="text-[10px] font-bold uppercase text-outline">Method</span>
              <select className={input} value={method} onChange={(ev) => setMethod(ev.target.value)}>
                <option value="KHQR">Bakong KHQR</option>
                <option value="CASH">Cash</option>
                <option value="BANK_TRANSFER">Bank transfer</option>
                <option value="CARD">Card</option>
              </select>
            </label>
          </div>
          <input className={input} value={reference} onChange={(ev) => setReference(ev.target.value)} placeholder="Bank reference (optional)" />
          <div className="flex justify-end gap-2">
            <Btn size="md" icon="close" onClick={onClose}>Cancel</Btn>
            <Btn tone="success" size="md" icon="receipt_long" disabled={!(Number(amount) > 0) || Number(amount) > owes + 0.009} loading={save.isPending} onClick={() => save.mutate()}>Record & print receipt</Btn>
          </div>
        </div>
      )}
    </Modal>
  );
}

function DiscountModal({ e, onClose, onSaved }: { e: Enrollment | null; onClose: () => void; onSaved: () => void }) {
  const [type, setType] = useState<'PERCENT' | 'AMOUNT'>('PERCENT');
  const [value, setValue] = useState('');
  const [reason, setReason] = useState('');
  useEffect(() => {
    if (e) (setType('AMOUNT'), setValue(e.discountAmount ? String(e.discountAmount) : ''), setReason(e.discountReason ?? ''));
  }, [e]);
  const amount = e ? (type === 'PERCENT' ? (e.listPrice * Math.min(100, Number(value) || 0)) / 100 : Number(value) || 0) : 0;
  const save = useMutation({
    mutationFn: () => api(`/education/enrollments/${e!.id}/discount`, { method: 'POST', body: { type, value: Number(value) || 0, reason: reason || null } }),
    onSuccess: () => (toast.success('Discount saved — installments and the pay link updated'), onSaved(), onClose()),
    onError: (err) => toast.error(errorMessage(err)),
  });
  return (
    <Modal open={Boolean(e)} onClose={onClose} title={e ? `Discount — ${e.trainee.fullName}` : 'Discount'}>
      {e && (
        <div className="space-y-3 text-xs">
          <div className="flex gap-2">
            <input type="number" min={0} step="any" className={input} value={value} onChange={(ev) => setValue(ev.target.value)} aria-label="Discount" />
            <div className="flex shrink-0 rounded-xl bg-surface-container-low p-0.5 font-bold">
              {(['PERCENT', 'AMOUNT'] as const).map((t) => (
                <button key={t} type="button" onClick={() => setType(t)} aria-pressed={type === t} className={cx('rounded-lg px-3 transition-all', type === t ? 'bg-primary text-white shadow-sm' : 'text-on-surface-variant hover:text-primary')}>{t === 'PERCENT' ? '%' : '$'}</button>
              ))}
            </div>
          </div>
          <select className={input} value={reason} onChange={(ev) => setReason(ev.target.value)} aria-label="Reason">
            <option value="">Reason…</option>
            {['Early registration', 'Sibling discount', 'Group discount', 'Returning student', 'Scholarship', 'Staff / family', 'Other'].map((r) => (
              <option key={r} value={r}>{r}</option>
            ))}
          </select>
          <div className="rounded-2xl bg-surface-container-low/60 p-3 font-code-mono">
            <div className="flex justify-between"><span>Price</span><span>{money(e.listPrice)}</span></div>
            <div className="flex justify-between text-rose-700"><span>Discount</span><span>−{money(amount)}</span></div>
            <div className="flex justify-between font-bold"><span>New fee</span><span>{money(e.listPrice - amount)}</span></div>
          </div>
          <div className="flex justify-end gap-2">
            <Btn size="md" icon="close" onClick={onClose}>Cancel</Btn>
            <Btn tone="primary" size="md" icon="sell" disabled={amount > 0 && !reason} loading={save.isPending} onClick={() => save.mutate()}>Save discount</Btn>
          </div>
        </div>
      )}
    </Modal>
  );
}

function StudentDetailModal({ e, onClose }: { e: Enrollment | null; onClose: () => void }) {
  return (
    <Modal open={Boolean(e)} onClose={onClose} title={e ? e.trainee.fullName : 'Student'}>
      {e && (
        <div className="space-y-2 text-xs">
          <div className="grid grid-cols-2 gap-2">
            <div><div className="text-[10px] uppercase text-outline">Student ID</div>{e.trainee.code}</div>
            <div><div className="text-[10px] uppercase text-outline">Phone</div>{e.trainee.phone}</div>
            <div><div className="text-[10px] uppercase text-outline">Telegram</div>{e.trainee.telegram || '—'}</div>
            <div><div className="text-[10px] uppercase text-outline">Gender</div>{e.trainee.gender?.toLowerCase() || '—'}</div>
            {e.isMinor && <div className="col-span-2"><div className="text-[10px] uppercase text-outline">Guardian</div>{e.trainee.guardianName} {e.trainee.guardianPhone}</div>}
          </div>
          <div className="rounded-2xl bg-surface-container-low/60 p-3">
            <div className="text-[10px] font-bold uppercase text-outline">Experience</div>
            <div className="font-semibold">{e.experienceLevel ? EXPERIENCE[e.experienceLevel]?.en : '—'}</div>
            <p className="whitespace-pre-line text-on-surface-variant">{e.experience || 'Not given.'}</p>
          </div>
          <div>
            <div className="text-[10px] font-bold uppercase text-outline">Payments</div>
            {e.payments.length === 0 ? <div className="text-outline">None yet.</div> : e.payments.map((p) => (
              <div key={p.id} className="flex justify-between border-b border-outline-variant/10 py-1">
                <span>{fmtDateTime(p.createdAt)} · {p.method}{p.reference ? ` · ${p.reference}` : ''}</span>
                <span className="font-code-mono">
                  {money(p.amount)}
                  {p.receiptDocumentId && <Btn size="xs" icon="receipt_long" className="ml-2 h-6 px-2 text-[10px]" onClick={() => downloadUrl(`/documents/documents/${p.receiptDocumentId}/pdf`)}>Receipt</Btn>}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </Modal>
  );
}

// ───────────────────────── Attendance ─────────────────────────

const MARKS = ['PRESENT', 'LATE', 'ABSENT', 'EXCUSED', 'CLEAR'] as const;
const MARK_STYLE: Record<string, string> = { PRESENT: 'bg-emerald-500 text-white', LATE: 'bg-amber-400 text-white', ABSENT: 'bg-error text-white', EXCUSED: 'bg-sky-400 text-white' };

function AttendanceView({ data, onChanged }: { data: ClassDetail; onChanged: () => void }) {
  const [genOpen, setGenOpen] = useState(false);
  const [screen, setScreen] = useState<Session | null>(null);
  const sessions = data.class.sessions;
  const students = data.enrollments.filter((e) => e.status === 'ENROLLED' || e.status === 'PENDING_PAYMENT' || e.status === 'COMPLETED');
  const mark = useMutation({
    mutationFn: (v: { sessionId: string; enrollmentId: string; status: string }) => api(`/education/sessions/${v.sessionId}/attendance`, { method: 'POST', body: { enrollmentId: v.enrollmentId, status: v.status } }),
    onSuccess: onChanged,
    onError: (e) => toast.error(errorMessage(e)),
  });
  const del = useMutation({
    mutationFn: (id: string) => api(`/education/sessions/${id}`, { method: 'DELETE' }),
    onSuccess: onChanged,
    onError: (e) => toast.error(errorMessage(e)),
  });
  const next = (cur?: string) => MARKS[(MARKS.indexOf((cur ?? 'CLEAR') as (typeof MARKS)[number]) + 1) % MARKS.length];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-surface-container-lowest px-4 py-2.5 text-xs shadow-sm ring-1 ring-outline-variant/15">
        <span className="text-on-surface-variant">Students scan the classroom QR and confirm with their phone number. Click a cell to mark by hand: ✓ present · L late · ✗ absent · E excused.</span>
        <Btn tone="primary" size="md" icon="event_repeat" onClick={() => setGenOpen(true)}>Add sessions</Btn>
      </div>
      {sessions.length === 0 ? (
        <div className="rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
          <EmptyState icon="event" title="No sessions yet" description="Add the class sessions (e.g. every Mon, Tue, Wed at 6 PM for 6 weeks) to take attendance." />
        </div>
      ) : (
        <div className="overflow-x-auto rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
          <table className="text-left text-xs">
            <thead className="bg-surface-container-low/60 text-[10px] text-outline">
              <tr>
                <th className="sticky left-0 z-10 min-w-[11rem] bg-surface-container-low px-4 py-2 uppercase">Student</th>
                {sessions.map((s) => {
                  const past = new Date(s.startsAt).getTime() <= Date.now();
                  return (
                    <th key={s.id} className="min-w-[5.5rem] px-2 py-2 text-center align-bottom">
                      <div className="font-bold text-on-surface">#{s.seq}</div>
                      <div>{new Date(s.startsAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</div>
                      <div>{new Date(s.startsAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</div>
                      <div className="mt-1 flex justify-center gap-0.5">
                        <Btn tone={past ? 'soft' : 'ghost'} size="xs" square icon="qr_code_scanner" className="h-6 w-6" title="Show check-in QR" aria-label={`Show check-in QR for session ${s.seq}`} onClick={() => setScreen(s)} />
                        {s.attendance.length === 0 && <Btn tone="ghost" size="xs" square icon="delete" className="h-6 w-6 hover:text-error" title="Delete session" aria-label={`Delete session ${s.seq}`} onClick={() => window.confirm(`Delete session #${s.seq}?`) && del.mutate(s.id)} />}
                      </div>
                    </th>
                  );
                })}
                <th className="px-3 py-2 uppercase">Rate</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-variant/10">
              {students.map((e) => (
                <tr key={e.id}>
                  <td className="sticky left-0 z-10 bg-surface-container-lowest px-4 py-1.5 font-semibold">{e.trainee.fullName}</td>
                  {sessions.map((s) => {
                    const a = s.attendance.find((x) => x.enrollmentId === e.id);
                    return (
                      <td key={s.id} className="px-2 py-1.5 text-center">
                        <button
                          type="button"
                          aria-label={`${e.trainee.fullName} session ${s.seq}: ${a?.status ?? 'not marked'}`}
                          title={a ? `${a.status.toLowerCase()} · ${a.method === 'QR' ? 'scanned QR' : 'marked by staff'} ${fmtDateTime(a.checkedInAt)}` : 'Not marked'}
                          onClick={() => mark.mutate({ sessionId: s.id, enrollmentId: e.id, status: next(a?.status) })}
                          className={cx('h-7 w-9 rounded-lg text-[11px] font-black', a ? MARK_STYLE[a.status] : 'bg-surface-container-low text-outline')}
                        >
                          {a ? { PRESENT: '✓', LATE: 'L', ABSENT: '✗', EXCUSED: 'E' }[a.status] : '·'}
                        </button>
                      </td>
                    );
                  })}
                  <td className="px-3 py-1.5 font-code-mono">{e.attendancePct === null ? '—' : `${e.attendancePct}%`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <GenerateSessionsModal open={genOpen} classId={data.class.id} defaultStart={data.class.startDate} onClose={() => setGenOpen(false)} onSaved={onChanged} />
      <CheckinScreen session={screen} onClose={() => setScreen(null)} />
    </div>
  );
}

function GenerateSessionsModal({ open, classId, defaultStart, onClose, onSaved }: { open: boolean; classId: string; defaultStart: string | null; onClose: () => void; onSaved: () => void }) {
  const [start, setStart] = useState('');
  const [count, setCount] = useState('12');
  const [time, setTime] = useState('18:00');
  const [days, setDays] = useState<number[]>([1, 2, 3]);
  useEffect(() => {
    if (open) setStart(defaultStart?.slice(0, 10) ?? new Date().toISOString().slice(0, 10));
  }, [open, defaultStart]);
  // Dates are worked out in the browser's own timezone (the school's local time)
  const preview = useMemo(() => {
    const out: Date[] = [];
    if (!start || !days.length) return out;
    const [h, m] = time.split(':').map(Number);
    const d = new Date(`${start}T00:00:00`);
    for (let guard = 0; out.length < Math.min(200, Number(count) || 0) && guard < 800; guard += 1) {
      if (days.includes(d.getDay())) {
        const s = new Date(d);
        s.setHours(h || 0, m || 0, 0, 0);
        out.push(s);
      }
      d.setDate(d.getDate() + 1);
    }
    return out;
  }, [start, count, time, days]);
  const save = useMutation({
    mutationFn: () => api(`/education/classes/${classId}/sessions`, { method: 'POST', body: { sessions: preview.map((d, i) => ({ startsAt: d.toISOString(), title: `Session ${i + 1}` })) } }),
    onSuccess: () => (toast.success(`${preview.length} sessions added`), onSaved(), onClose()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return (
    <Modal open={open} onClose={onClose} title="Add class sessions">
      <div className="space-y-3 text-xs">
        <div className="grid grid-cols-3 gap-2">
          <label className="space-y-1"><span className="text-[10px] font-bold uppercase text-outline">First day</span><input type="date" className={input} value={start} onChange={(e) => setStart(e.target.value)} /></label>
          <label className="space-y-1"><span className="text-[10px] font-bold uppercase text-outline">Time</span><input type="time" className={input} value={time} onChange={(e) => setTime(e.target.value)} /></label>
          <label className="space-y-1"><span className="text-[10px] font-bold uppercase text-outline">How many</span><input type="number" min={1} max={200} className={input} value={count} onChange={(e) => setCount(e.target.value)} /></label>
        </div>
        <div className="flex flex-wrap gap-1">
          {names.map((n, i) => (
            <button key={n} type="button" onClick={() => setDays(days.includes(i) ? days.filter((x) => x !== i) : [...days, i])} aria-pressed={days.includes(i)} className={cx('h-8 w-12 rounded-full font-bold transition-all', days.includes(i) ? 'bg-primary text-white shadow-sm' : 'bg-surface-container-low text-on-surface-variant hover:bg-surface-container hover:text-primary')}>
              {n}
            </button>
          ))}
        </div>
        <div className="max-h-32 overflow-y-auto rounded-2xl bg-surface-container-low/60 p-2 text-[11px] text-on-surface-variant">
          {preview.length ? preview.map((d, i) => <div key={i}>#{i + 1} · {d.toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</div>) : 'Pick at least one weekday.'}
        </div>
        <div className="flex justify-end gap-2">
          <Btn size="md" icon="close" onClick={onClose}>Cancel</Btn>
          <Btn tone="primary" size="md" icon="event_repeat" disabled={!preview.length} loading={save.isPending} onClick={() => save.mutate()}>Add {preview.length} sessions</Btn>
        </div>
      </div>
    </Modal>
  );
}

/** Full-screen classroom QR: changes every 30 s and shows who has checked in. */
function CheckinScreen({ session, onClose }: { session: Session | null; onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['education', 'checkin', session?.id],
    queryFn: () =>
      api<{ session: { seq: number; title: string | null; startsAt: string; course: string; className: string }; windowOpen: boolean; url: string; qrDataUrl: string; refreshInMs: number; checkedIn: { name: string; status: string; at: string }[]; enrolled: number }>(
        `/education/sessions/${session!.id}/checkin`,
      ),
    enabled: Boolean(session),
    refetchInterval: (query) => Math.min(5000, Math.max(1000, query.state.data?.refreshInMs ?? 5000)),
  });
  const d = q.data;
  const arrived = d?.checkedIn.length ?? 0;
  useEffect(() => {
    if (arrived > 0) void qc.invalidateQueries({ queryKey: ['education', 'class'] }); // keep the attendance grid in step
  }, [arrived, qc]);
  return (
    <Modal open={Boolean(session)} onClose={onClose} title={d ? `Check-in · ${d.session.course} · ${d.session.className} · session ${d.session.seq}` : 'Check-in'} wide>
      {d && (
        <div className="grid grid-cols-1 gap-4 text-xs md:grid-cols-5">
          <div className="flex flex-col items-center gap-2 md:col-span-3">
            {d.windowOpen ? (
              <>
                <img src={d.qrDataUrl} alt="Check-in QR code" className="h-80 w-80 rounded-2xl ring-1 ring-outline-variant/20" />
                <div className="text-center text-sm font-bold">Scan with your phone camera to check in</div>
                <div className="text-center text-[11px] text-outline">ស្កេនដើម្បីចុះវត្តមាន · the code changes every 30 seconds</div>
              </>
            ) : (
              <div className="flex h-80 w-full flex-col items-center justify-center rounded-2xl bg-surface-container-low text-center text-outline">
                <Icon name="schedule" className="text-[36px]" />
                Check-in opens 1 hour before the session ({new Date(d.session.startsAt).toLocaleString()}) and closes 4 hours after it starts.
              </div>
            )}
          </div>
          <div className="md:col-span-2">
            <div className="mb-2 text-sm font-bold">Checked in: {d.checkedIn.length} / {d.enrolled}</div>
            <div className="max-h-80 space-y-1 overflow-y-auto">
              {d.checkedIn.map((c, i) => (
                <div key={i} className="flex items-center justify-between rounded-xl bg-surface-container-low px-3 py-1.5">
                  <span className="font-semibold">{c.name}</span>
                  <span className={cx('rounded-full px-2 py-0.5 text-[10px] font-bold', c.status === 'LATE' ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800')}>{c.status === 'LATE' ? 'Late' : 'On time'} · {new Date(c.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</span>
                </div>
              ))}
              {d.checkedIn.length === 0 && <div className="text-outline">Nobody yet.</div>}
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}
