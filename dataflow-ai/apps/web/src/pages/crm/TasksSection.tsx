import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { EmptyState, ErrorState, Icon, Modal, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx, fmtDateTime } from '@/lib/format';
import { toast } from '@/stores';
import { Chip, Field, TASK_TYPE_LABEL, btnPrimary, btnSecondary, cardCls, fieldCls, pillInput, useCrmMe, useT, type Task } from './crmShared';

const PRIORITY_CLS: Record<string, string> = { HIGH: 'bg-rose-50 text-rose-700', MEDIUM: 'bg-amber-50 text-amber-800', LOW: 'bg-slate-100 text-slate-600' };

export function TasksSection() {
  const t = useT();
  const me = useCrmMe();
  const qc = useQueryClient();
  const [view, setView] = useState<'mine' | 'today' | 'overdue' | 'all' | 'done'>('mine');
  const [type, setType] = useState('');
  const [creating, setCreating] = useState(false);
  const q = useQuery({
    queryKey: ['crm', 'tasks', view, type],
    queryFn: () => api<{ items: Task[]; counts: { overdue: number; dueToday: number } }>('/crm/tasks', { query: { view, type: type || undefined } }),
    refetchInterval: 60_000,
  });
  const update = useMutation({
    mutationFn: (v: { id: string; status: string }) => api(`/crm/tasks/${v.id}`, { method: 'PATCH', body: { status: v.status } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['crm'] }),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const collections = useMutation({
    mutationFn: () => api<{ created: number; existing: number; scanned: number }>('/crm/tasks/generate-collections', { method: 'POST', body: { minDays: 7 } }),
    onSuccess: (r) => (toast.success(`${r.created} new collection task(s) · ${r.existing} already open`), qc.invalidateQueries({ queryKey: ['crm'] })),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const counts = q.data?.counts;

  return (
    <div className="flex flex-col gap-4">
      <div className={cx(cardCls, 'flex flex-wrap items-center gap-2 p-3')}>
        <div className="inline-flex rounded-full bg-slate-100 p-1" role="group" aria-label="Task view">
          {(
            [
              ['mine', t('Mine')],
              ['today', t('Due today')],
              ['overdue', t('Overdue')],
              ['all', t('All')],
              ['done', t('Done')],
            ] as const
          ).map(([k, label]) => (
            <button key={k} type="button" aria-pressed={view === k} onClick={() => setView(k)} className={cx('h-7 rounded-full px-3 text-xs font-bold transition', view === k ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-800')}>
              {label}
              {k === 'overdue' && counts?.overdue ? <span className="ml-1 rounded-full bg-rose-100 px-1.5 text-[10px] text-rose-700">{counts.overdue}</span> : null}
              {k === 'today' && counts?.dueToday ? <span className="ml-1 rounded-full bg-amber-100 px-1.5 text-[10px] text-amber-800">{counts.dueToday}</span> : null}
            </button>
          ))}
        </div>
        <select aria-label="Task type" value={type} onChange={(e) => setType(e.target.value)} className={pillInput}>
          <option value="">All types</option>
          {Object.entries(TASK_TYPE_LABEL).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <div className="ml-auto flex gap-2">
          {me.data?.viewer.seesAll && (
            <button type="button" className={btnSecondary} disabled={collections.isPending} onClick={() => collections.mutate()} title="One task per order unpaid for 7+ days. Reads balances only; never changes payments.">
              <Icon name="request_page" className="text-[16px]" /> Create collection tasks
            </button>
          )}
          {me.data?.viewer.canWrite && (
            <button type="button" className={btnPrimary} onClick={() => setCreating(true)}>
              <Icon name="add_task" className="text-[16px]" /> {t('New task')}
            </button>
          )}
        </div>
      </div>

      <section className={cx(cardCls, 'overflow-hidden')}>
        {q.isLoading ? (
          <div className="space-y-2 p-5">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-12" />
            ))}
          </div>
        ) : q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : !q.data?.items.length ? (
          <EmptyState icon="task_alt" title={view === 'overdue' ? 'Nothing overdue' : 'No tasks here'} description="Schedule follow-ups from a lead, an opportunity, or here." />
        ) : (
          <ul className="divide-y divide-slate-100">
            {q.data.items.map((tk) => (
              <li key={tk.id} className={cx('flex items-start gap-3 px-5 py-3', tk.isOverdue && 'bg-rose-50/40')}>
                <input
                  type="checkbox"
                  className="mt-1"
                  aria-label={`Mark "${tk.title}" done`}
                  checked={tk.status === 'DONE'}
                  disabled={!me.data?.viewer.canWrite || update.isPending || tk.status === 'CANCELLED'}
                  onChange={(e) => update.mutate({ id: tk.id, status: e.target.checked ? 'DONE' : 'OPEN' })}
                />
                <div className="min-w-0 flex-1 text-xs">
                  <div className={cx('font-semibold text-slate-900', tk.status !== 'OPEN' && 'text-slate-400 line-through')}>{tk.title}</div>
                  {tk.description && <div className="text-slate-500">{tk.description}</div>}
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                    <Chip>{TASK_TYPE_LABEL[tk.type] ?? tk.type}</Chip>
                    <Chip cls={PRIORITY_CLS[tk.priority]}>{tk.priority.toLowerCase()}</Chip>
                    {tk.customerId && (
                      <Link to={`/app/crm/customers/${tk.customerId}`} className="font-semibold text-indigo-700 hover:underline">
                        {tk.customerName ?? 'Customer'}
                      </Link>
                    )}
                    <span>· {tk.ownerUserName ?? 'Unassigned'}</span>
                  </div>
                </div>
                <div className={cx('shrink-0 text-right text-[11px]', tk.isOverdue ? 'font-bold text-rose-700' : 'text-slate-500')}>
                  {tk.dueAt ? fmtDateTime(tk.dueAt) : 'No due date'}
                  {tk.isOverdue && <div>{t('Overdue')}</div>}
                  {tk.status === 'OPEN' && me.data?.viewer.canWrite && (
                    <button type="button" className="mt-1 block text-[10px] font-semibold text-slate-400 hover:text-slate-700" onClick={() => update.mutate({ id: tk.id, status: 'CANCELLED' })}>
                      Cancel task
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
      <p className="text-[11px] text-slate-500">Reminders appear here and in the CRM overview. Email / push notifications are not available yet.</p>
      {creating && <NewTaskModal onClose={() => setCreating(false)} />}
    </div>
  );
}

function NewTaskModal({ onClose }: { onClose: () => void }) {
  const t = useT();
  const me = useCrmMe();
  const qc = useQueryClient();
  const [f, setF] = useState({ title: '', type: 'FOLLOW_UP', priority: 'MEDIUM', dueAt: '', description: '', ownerUserId: '' });
  const m = useMutation({
    mutationFn: () => api('/crm/tasks', { method: 'POST', body: { ...f, dueAt: f.dueAt ? new Date(f.dueAt).toISOString() : null, description: f.description || null, ownerUserId: f.ownerUserId || null } }),
    onSuccess: () => (toast.success('Task created'), qc.invalidateQueries({ queryKey: ['crm'] }), onClose()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const set = (k: keyof typeof f, v: string) => setF((p) => ({ ...p, [k]: v }));
  return (
    <Modal
      open
      onClose={onClose}
      title={t('New task')}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className={btnSecondary} onClick={onClose}>
            {t('Cancel')}
          </button>
          <button type="button" className={btnPrimary} disabled={!f.title.trim() || m.isPending} onClick={() => m.mutate()}>
            {t('Save')}
          </button>
        </div>
      }
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Title *" className="sm:col-span-2">
          <input className={fieldCls} value={f.title} onChange={(e) => set('title', e.target.value)} />
        </Field>
        <Field label="Type">
          <select className={fieldCls} value={f.type} onChange={(e) => set('type', e.target.value)}>
            {Object.entries(TASK_TYPE_LABEL).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Priority">
          <select className={fieldCls} value={f.priority} onChange={(e) => set('priority', e.target.value)}>
            <option value="LOW">Low</option>
            <option value="MEDIUM">Medium</option>
            <option value="HIGH">High</option>
          </select>
        </Field>
        <Field label={t('Due')}>
          <input type="datetime-local" className={fieldCls} value={f.dueAt} onChange={(e) => set('dueAt', e.target.value)} />
        </Field>
        {me.data?.viewer.seesAll && (
          <Field label="Assign to">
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
        <Field label="Details" className="sm:col-span-2">
          <input className={fieldCls} value={f.description} onChange={(e) => set('description', e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}
