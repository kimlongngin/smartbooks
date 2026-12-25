/* Memorized, Commented and Scheduled Reports. */
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { Button, EmptyState, ErrorState, Icon, Modal, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx, fmtDateTime } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany } from '@/stores';
import { ReportHeading, ReportTable, apiDownload, findReport, inputCls, rangeLabel, runLink, useCatalog, type ReportParams, type ReportResult } from './reportKit';
import { ReportToolbarButton } from './RunReportPage';

const Page = ({ title, titleKm, icon, children, actions, sub }: { title: string; titleKm: string; icon: string; children: React.ReactNode; actions?: React.ReactNode; sub?: React.ReactNode }) => {
  const { km, t } = useI18n();
  return (
    <UserShell breadcrumb={t(title, titleKm)}>
      <div className="flex flex-col gap-4 py-5" style={km ? { fontFamily: "'Kantumruy Pro', Inter, sans-serif" } : undefined}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
              <Icon name={icon} className="text-[22px]" />
            </span>
            <div>
              <h1 className="text-[22px] font-bold text-slate-900">{t(title, titleKm)}</h1>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">{actions}</div>
        </div>
        {children}
      </div>
    </UserShell>
  );
};
export { Page as ReportsPageFrame };

const paramText = (p: ReportParams, km: boolean) => [p.range ? rangeLabel(p.range, km) : '', p.range === 'custom' ? `${p.from ?? '…'} → ${p.to ?? '…'}` : ''].filter(Boolean).join(' ');

/* ───────────────────────── Memorized ───────────────────────── */

interface Memorized {
  id: string;
  name: string;
  groupName: string | null;
  reportKey: string;
  params: ReportParams;
  title: string;
  titleKm: string;
  createdByName: string | null;
  updatedAt: string;
}

export function MemorizedReportsPage() {
  const { km, t, lang } = useI18n();
  const company = useActiveCompany();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ['reports', 'memorized', company?.id], queryFn: () => api<{ items: Memorized[] }>('/reports/memorized'), enabled: !!company?.id });
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const del = useMutation({
    mutationFn: (id: string) => api(`/reports/memorized/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['reports', 'memorized'] }),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const groups = useMemo(() => {
    const m = new Map<string, Memorized[]>();
    for (const x of q.data?.items ?? []) m.set(x.groupName ?? '', [...(m.get(x.groupName ?? '') ?? []), x]);
    return [...m.entries()].sort((a, b) => (a[0] === '' ? 1 : b[0] === '' ? -1 : a[0].localeCompare(b[0])));
  }, [q.data]);
  const runGroup = async (format: 'pdf' | 'xlsx') => {
    const items = (q.data?.items ?? []).filter((x) => picked.has(x.id)).map((x) => ({ key: x.reportKey, params: x.params, title: x.name }));
    if (!items.length) return;
    setBusy(true);
    try {
      await apiDownload('/reports/batch', { items, format, lang }, `reports.${format}`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Page
      title="Memorized Reports"
      titleKm="របាយការណ៍ដែលបានចងចាំ"
      icon="bookmark"
      sub={t('Reports saved with their dates and filters. Open one to run it with today’s numbers.', 'របាយការណ៍ដែលបានរក្សាទុកជាមួយកាលបរិច្ឆេទ និងតម្រង។')}
      actions={
        <>
          <Button variant="secondary" size="sm" icon="picture_as_pdf" disabled={!picked.size} loading={busy} onClick={() => runGroup('pdf')}>
            {t('Process selected (PDF)', 'ដំណើរការដែលបានជ្រើស (PDF)')}
          </Button>
          <Button variant="secondary" size="sm" icon="table_view" disabled={!picked.size} loading={busy} onClick={() => runGroup('xlsx')}>
            Excel
          </Button>
          <Link to="/app/reports/center">
            <Button size="sm" icon="add">
              {t('Memorize a report', 'ចងចាំរបាយការណ៍')}
            </Button>
          </Link>
        </>
      }
    >
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : q.isLoading ? (
        <Skeleton className="h-64 rounded-xl" />
      ) : !q.data?.items.length ? (
        <EmptyState icon="bookmark_add" title={t('No memorized reports yet', 'មិនទាន់មានរបាយការណ៍ចងចាំ')} description={t('Open any report, set the dates and filters, then press Memorize.', 'បើករបាយការណ៍ កំណត់កាលបរិច្ឆេទ ហើយចុច ចងចាំ។')} />
      ) : (
        <div className="flex flex-col gap-4">
          {groups.map(([g, list]) => (
            <div key={g} className="overflow-hidden rounded-xl border border-slate-200 bg-white">
              <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50 px-4 py-2">
                <span className="text-[13px] font-bold text-slate-700">
                  <Icon name="folder" className="mr-1.5 align-[-4px] text-[17px] text-amber-500" />
                  {g || t('No group', 'គ្មានក្រុម')}
                </span>
                <button type="button" className="text-[12px] font-semibold text-blue-700 hover:underline" onClick={() => setPicked((s) => new Set([...s, ...list.map((x) => x.id)]))}>
                  {t('Select group', 'ជ្រើសក្រុម')}
                </button>
              </div>
              {list.map((m) => (
                <div key={m.id} className="flex items-center gap-3 border-b border-slate-100 px-4 py-2.5 last:border-0 hover:bg-slate-50/60">
                  <input type="checkbox" checked={picked.has(m.id)} onChange={(e) => setPicked((s) => { const n = new Set(s); if (e.target.checked) n.add(m.id); else n.delete(m.id); return n; })} />
                  <button type="button" className="min-w-0 flex-1 text-left" onClick={() => navigate(runLink(m.reportKey, m.params, { m: m.id }))}>
                    <div className="truncate text-[14px] font-semibold text-slate-900 hover:text-blue-700">{m.name}</div>
                    <div className="truncate text-[12px] text-slate-500">
                      {km ? m.titleKm : m.title}
                      {paramText(m.params, km) && ` · ${paramText(m.params, km)}`}
                      {m.createdByName && ` · ${m.createdByName}`}
                    </div>
                  </button>
                  <button type="button" className="rounded-lg p-1.5 text-slate-400 hover:bg-blue-50 hover:text-blue-700" title={t('Schedule', 'កំណត់ពេលផ្ញើ')} onClick={() => navigate(`/app/reports/scheduled?new=1&key=${m.reportKey}&p=${encodeURIComponent(JSON.stringify(m.params))}&name=${encodeURIComponent(m.name)}`)}>
                    <Icon name="schedule_send" className="text-[18px]" />
                  </button>
                  <button type="button" className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600" title={t('Delete', 'លុប')} onClick={() => window.confirm(t(`Delete “${m.name}”?`, `លុប “${m.name}”?`)) && del.mutate(m.id)}>
                    <Icon name="delete" className="text-[18px]" />
                  </button>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </Page>
  );
}

/* ───────────────────────── Commented ───────────────────────── */

interface CommentItem {
  id: string;
  row: number;
  text: string;
  by?: string;
  at?: string;
}

export function CommentedReportsPage() {
  const { km, t } = useI18n();
  const company = useActiveCompany();
  const cat = useCatalog();
  const q = useQuery({ queryKey: ['reports', 'commented', company?.id], queryFn: () => api<{ items: Array<{ id: string; name: string; reportKey: string; commentCount: number; createdByName: string | null; createdAt: string }> }>('/reports/commented'), enabled: !!company?.id });
  return (
    <Page title="Commented Reports" titleKm="របាយការណ៍មានមតិ" icon="comment" sub={t('A saved copy of a report’s numbers with your notes on the lines — for your accountant or manager.', 'ច្បាប់ចម្លងរបាយការណ៍ ជាមួយមតិរបស់អ្នកលើបន្ទាត់។')}>
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : q.isLoading ? (
        <Skeleton className="h-64 rounded-xl" />
      ) : !q.data?.items.length ? (
        <EmptyState icon="add_comment" title={t('No commented reports yet', 'មិនទាន់មានរបាយការណ៍មានមតិ')} description={t('Open a report and press “Comment on report”.', 'បើករបាយការណ៍ ហើយចុច “បញ្ចេញមតិលើរបាយការណ៍”។')} />
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          {q.data.items.map((x) => {
            const meta = findReport(cat.data, x.reportKey);
            return (
              <Link key={x.id} to={`/app/reports/commented/${x.id}`} className="flex items-center gap-3 border-b border-slate-100 px-4 py-3 last:border-0 hover:bg-slate-50">
                <Icon name="comment" className="text-[20px] text-amber-500" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[14px] font-semibold text-slate-900">{x.name}</div>
                  <div className="text-[12px] text-slate-500">
                    {meta ? (km ? meta.titleKm : meta.title) : x.reportKey} · {fmtDateTime(x.createdAt)} {x.createdByName && `· ${x.createdByName}`}
                  </div>
                </div>
                <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[12px] font-semibold text-amber-700">
                  {x.commentCount} {t('comments', 'មតិ')}
                </span>
              </Link>
            );
          })}
        </div>
      )}
    </Page>
  );
}

export function CommentedReportPage() {
  const { id = '' } = useParams();
  const { t, lang } = useI18n();
  const company = useActiveCompany();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ['reports', 'commented', company?.id, id], queryFn: () => api<{ id: string; name: string; snapshot: ReportResult; comments: CommentItem[]; createdByName: string | null; createdAt: string }>(`/reports/commented/${id}`), enabled: !!company?.id });
  const [comments, setComments] = useState<CommentItem[]>([]);
  const [name, setName] = useState('');
  const [editing, setEditing] = useState<{ row: number; text: string } | null>(null);
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (q.data) {
      setComments(q.data.comments ?? []);
      setName(q.data.name);
      setDirty(false);
    }
  }, [q.data]);
  const save = useMutation({
    mutationFn: () => api(`/reports/commented/${id}`, { method: 'PATCH', body: { name, comments } }),
    onSuccess: () => {
      setDirty(false);
      qc.invalidateQueries({ queryKey: ['reports', 'commented'] });
      toast.success(t('Saved', 'បានរក្សាទុក'));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const del = useMutation({
    mutationFn: () => api(`/reports/commented/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['reports', 'commented'] });
      navigate('/app/reports/commented');
    },
  });
  const rowLabel = (row: number) => {
    const r = q.data?.snapshot.rows[row];
    return r ? String(Object.values(r.cells).find((v) => typeof v === 'string' && v) ?? `#${row + 1}`) : t('Whole report', 'របាយការណ៍ទាំងមូល');
  };
  return (
    <Page
      title="Commented Report"
      titleKm="របាយការណ៍មានមតិ"
      icon="comment"
      actions={
        <>
          <ReportToolbarButton icon="arrow_back" onClick={() => navigate('/app/reports/commented')}>
            {t('All commented reports', 'ទាំងអស់')}
          </ReportToolbarButton>
          <ReportToolbarButton icon="picture_as_pdf" onClick={() => apiDownload(`/reports/commented/${id}/export`, { format: 'pdf', lang }, `${name}.pdf`).catch((e) => toast.error(errorMessage(e)))}>
            PDF
          </ReportToolbarButton>
          <ReportToolbarButton icon="table_view" onClick={() => apiDownload(`/reports/commented/${id}/export`, { format: 'xlsx', lang }, `${name}.xlsx`).catch((e) => toast.error(errorMessage(e)))}>
            Excel
          </ReportToolbarButton>
          <Button size="sm" icon="save" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()}>
            {t('Save', 'រក្សាទុក')}
          </Button>
          <Button size="sm" variant="ghost" icon="delete" onClick={() => window.confirm(t('Delete this commented report?', 'លុបរបាយការណ៍នេះ?')) && del.mutate()}>
            {t('Delete', 'លុប')}
          </Button>
        </>
      }
    >
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : (
        <div className="grid gap-4 xl:grid-cols-[1fr_320px]">
          <div className="flex min-w-0 flex-col gap-3">
            <input className={cx(inputCls, 'h-10 text-[15px] font-semibold')} value={name} onChange={(e) => { setName(e.target.value); setDirty(true); }} />
            <p className="text-[12px] text-slate-500">
              {t('Numbers frozen on', 'តួលេខត្រូវបានរក្សានៅ')} {fmtDateTime(q.data.snapshot.generatedAt)}. {t('Click the comment icon on a line to add a note.', 'ចុចរូបមតិ លើបន្ទាត់ ដើម្បីបន្ថែមមតិ។')}
            </p>
            <ReportHeading result={q.data.snapshot} />
            <ReportTable result={q.data.snapshot} comments={comments} onRowComment={(row) => setEditing({ row, text: '' })} />
          </div>
          <aside className="flex flex-col gap-2 rounded-xl border border-slate-200 bg-white p-3 xl:sticky xl:top-4 xl:self-start">
            <div className="flex items-center justify-between">
              <h3 className="text-[14px] font-bold text-slate-900">{t('Comments', 'មតិ')}</h3>
              <button type="button" className="text-[12px] font-semibold text-blue-700 hover:underline" onClick={() => setEditing({ row: -1, text: '' })}>
                + {t('On whole report', 'លើរបាយការណ៍ទាំងមូល')}
              </button>
            </div>
            {!comments.length && <p className="text-[12px] text-slate-400">{t('No comments yet.', 'មិនទាន់មានមតិ។')}</p>}
            {comments.map((c, i) => (
              <div key={c.id} className="rounded-lg border border-amber-100 bg-amber-50/60 p-2.5 text-[13px]">
                <div className="flex items-start justify-between gap-2">
                  <span className="text-[11px] font-bold text-amber-800">
                    [{i + 1}] {rowLabel(c.row)}
                  </span>
                  <button type="button" className="text-slate-400 hover:text-red-600" onClick={() => { setComments((l) => l.filter((x) => x.id !== c.id)); setDirty(true); }} aria-label={t('Remove', 'ដកចេញ')}>
                    <Icon name="close" className="text-[15px]" />
                  </button>
                </div>
                <div className="mt-1 whitespace-pre-wrap text-slate-800">{c.text}</div>
                <div className="mt-1 text-[11px] text-slate-400">{[c.by, c.at && fmtDateTime(c.at)].filter(Boolean).join(' · ')}</div>
              </div>
            ))}
          </aside>
        </div>
      )}
      <Modal
        open={!!editing}
        onClose={() => setEditing(null)}
        title={editing && editing.row >= 0 ? `${t('Comment on', 'មតិលើ')} “${rowLabel(editing.row)}”` : t('Comment on the report', 'មតិលើរបាយការណ៍')}
        footer={
          <>
            <Button variant="ghost" onClick={() => setEditing(null)}>
              {t('Cancel', 'បោះបង់')}
            </Button>
            <Button
              disabled={!editing?.text.trim()}
              onClick={() => {
                if (!editing) return;
                setComments((l) => [...l, { id: Math.random().toString(36).slice(2, 10), row: editing.row, text: editing.text.trim(), at: new Date().toISOString() }]);
                setDirty(true);
                setEditing(null);
              }}
            >
              {t('Add', 'បន្ថែម')}
            </Button>
          </>
        }
      >
        <textarea className={cx(inputCls, 'h-28 w-full py-2')} value={editing?.text ?? ''} onChange={(e) => setEditing((x) => (x ? { ...x, text: e.target.value } : x))} maxLength={1000} />
      </Modal>
    </Page>
  );
}

/* ───────────────────────── Scheduled ───────────────────────── */

interface Schedule {
  id: string;
  name: string;
  reports: Array<{ key: string; params?: ReportParams; title?: string }>;
  frequency: 'DAILY' | 'WEEKLY' | 'MONTHLY';
  dayOfWeek: number | null;
  dayOfMonth: number | null;
  hour: number;
  format: 'PDF' | 'EXCEL';
  recipients: string[];
  inApp: boolean;
  active: boolean;
  nextRunAt: string;
  lastRunAt: string | null;
  lastStatus: string | null;
  lastError: string | null;
}
interface MailSettings {
  host: string;
  port: number;
  secure: boolean;
  username: string;
  fromName: string | null;
  fromEmail: string;
  hasPassword: boolean;
}
const DAYS = [
  ['Sunday', 'អាទិត្យ'],
  ['Monday', 'ច័ន្ទ'],
  ['Tuesday', 'អង្គារ'],
  ['Wednesday', 'ពុធ'],
  ['Thursday', 'ព្រហស្បតិ៍'],
  ['Friday', 'សុក្រ'],
  ['Saturday', 'សៅរ៍'],
];

export function ScheduledReportsPage() {
  const { km, t } = useI18n();
  const company = useActiveCompany();
  const qc = useQueryClient();
  const cat = useCatalog();
  const [sp, setSp] = useSearchParams();
  const q = useQuery({ queryKey: ['reports', 'scheduled', company?.id], queryFn: () => api<{ items: Schedule[]; mail: MailSettings | null }>('/reports/scheduled'), enabled: !!company?.id });
  const [edit, setEdit] = useState<Partial<Schedule> | null>(null);
  const [mailOpen, setMailOpen] = useState(false);

  useEffect(() => {
    if (sp.get('new') === '1') {
      const key = sp.get('key');
      let params: ReportParams = {};
      try {
        params = JSON.parse(sp.get('p') ?? '{}');
      } catch {
        /* ignore */
      }
      const meta = key ? findReport(cat.data, key) : undefined;
      if (key && !cat.data) return;
      setEdit({ name: sp.get('name') ?? (meta ? (km ? meta.titleKm : meta.title) : ''), reports: key ? [{ key, params }] : [], frequency: 'WEEKLY', dayOfWeek: 1, hour: 8, format: 'PDF', recipients: [], inApp: true, active: true });
      setSp({}, { replace: true });
    }
  }, [sp, cat.data, km, setSp]);

  const send = useMutation({
    mutationFn: (id: string) => api(`/reports/scheduled/${id}/send-now`, { method: 'POST' }),
    onSuccess: () => {
      toast.success(t('Sent', 'បានផ្ញើ'));
      qc.invalidateQueries({ queryKey: ['reports', 'scheduled'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const del = useMutation({ mutationFn: (id: string) => api(`/reports/scheduled/${id}`, { method: 'DELETE' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['reports', 'scheduled'] }) });
  const toggle = useMutation({ mutationFn: (s: Schedule) => api(`/reports/scheduled/${s.id}`, { method: 'PATCH', body: { active: !s.active } }), onSuccess: () => qc.invalidateQueries({ queryKey: ['reports', 'scheduled'] }), onError: (e) => toast.error(errorMessage(e)) });
  const when = (s: Schedule) =>
    `${s.frequency === 'DAILY' ? t('Every day', 'រៀងរាល់ថ្ងៃ') : s.frequency === 'WEEKLY' ? `${t('Every', 'រៀងរាល់')} ${t(DAYS[s.dayOfWeek ?? 1][0], DAYS[s.dayOfWeek ?? 1][1])}` : `${t('Monthly on day', 'ប្រចាំខែ ថ្ងៃទី')} ${s.dayOfMonth ?? 1}`} · ${String(s.hour).padStart(2, '0')}:00`;

  return (
    <Page
      title="Scheduled Reports"
      titleKm="របាយការណ៍តាមកាលវិភាគ"
      icon="schedule_send"
      sub={t('Reports emailed automatically as PDF or Excel, and posted to your notifications.', 'របាយការណ៍ផ្ញើតាមអ៊ីមែលដោយស្វ័យប្រវត្តិ ជា PDF ឬ Excel និងក្នុងការជូនដំណឹង។')}
      actions={
        <>
          <Button variant="secondary" size="sm" icon="mail" onClick={() => setMailOpen(true)}>
            {q.data?.mail ? `${t('Mail', 'អ៊ីមែល')}: ${q.data.mail.fromEmail}` : t('Set up mail account', 'រៀបចំគណនីអ៊ីមែល')}
          </Button>
          <Button size="sm" icon="add" onClick={() => setEdit({ name: '', reports: [], frequency: 'WEEKLY', dayOfWeek: 1, hour: 8, format: 'PDF', recipients: [], inApp: true, active: true })}>
            {t('New schedule', 'កាលវិភាគថ្មី')}
          </Button>
        </>
      }
    >
      {!q.isLoading && !q.data?.mail && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-[13px] text-amber-900">
          <Icon name="info" className="text-[18px]" />
          <span>
            {t('To email reports, add your mail account once (for Gmail use an app password). Without it, scheduled reports still arrive in your notifications.', 'ដើម្បីផ្ញើតាមអ៊ីមែល សូមបញ្ចូលគណនីអ៊ីមែលម្តង (Gmail ប្រើ app password)។ បើគ្មាន របាយការណ៍នៅតែមកក្នុងការជូនដំណឹង។')}
          </span>
        </div>
      )}
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : q.isLoading ? (
        <Skeleton className="h-64 rounded-xl" />
      ) : !q.data?.items.length ? (
        <EmptyState icon="schedule_send" title={t('No scheduled reports', 'មិនទាន់មានកាលវិភាគ')} description={t('Create one, or press “Schedule” on any report.', 'បង្កើតថ្មី ឬចុច “កំណត់ពេលផ្ញើ” លើរបាយការណ៍ណាមួយ។')} />
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          {q.data.items.map((s) => (
            <div key={s.id} className={cx('flex flex-wrap items-center gap-3 border-b border-slate-100 px-4 py-3 last:border-0', !s.active && 'opacity-60')}>
              <Icon name="schedule_send" className="text-[20px] text-emerald-600" />
              <div className="min-w-0 flex-1">
                <div className="text-[14px] font-semibold text-slate-900">{s.name}</div>
                <div className="text-[12px] text-slate-500">
                  {when(s)} · {s.format} · {s.reports.map((r) => { const m = findReport(cat.data, r.key); return r.title ?? (m ? (km ? m.titleKm : m.title) : r.key); }).join(', ')}
                </div>
                <div className="text-[12px] text-slate-500">
                  {s.recipients.length ? `${t('To', 'ទៅ')}: ${s.recipients.join(', ')}` : t('In-app only', 'ក្នុងកម្មវិធីតែប៉ុណ្ណោះ')} · {t('Next', 'បន្ទាប់')}: {fmtDateTime(s.nextRunAt)}
                  {s.lastRunAt && ` · ${t('Last', 'ចុងក្រោយ')}: ${fmtDateTime(s.lastRunAt)} ${s.lastStatus ?? ''}`}
                </div>
                {s.lastError && <div className="text-[12px] text-red-600">{s.lastError}</div>}
              </div>
              <Button size="sm" variant="ghost" icon="send" loading={send.isPending && send.variables === s.id} onClick={() => send.mutate(s.id)}>
                {t('Send now', 'ផ្ញើឥឡូវ')}
              </Button>
              <Button size="sm" variant="ghost" icon={s.active ? 'pause' : 'play_arrow'} onClick={() => toggle.mutate(s)}>
                {s.active ? t('Pause', 'ផ្អាក') : t('Resume', 'បន្ត')}
              </Button>
              <Button size="sm" variant="ghost" icon="edit" onClick={() => setEdit(s)}>
                {t('Edit', 'កែ')}
              </Button>
              <button type="button" className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600" onClick={() => window.confirm(t(`Delete “${s.name}”?`, `លុប “${s.name}”?`)) && del.mutate(s.id)} aria-label={t('Delete', 'លុប')}>
                <Icon name="delete" className="text-[18px]" />
              </button>
            </div>
          ))}
        </div>
      )}
      {edit && <ScheduleDialog value={edit} hasMail={!!q.data?.mail} onClose={() => setEdit(null)} />}
      {mailOpen && <MailDialog current={q.data?.mail ?? null} onClose={() => setMailOpen(false)} />}
    </Page>
  );
}

function ScheduleDialog({ value, hasMail, onClose }: { value: Partial<Schedule>; hasMail: boolean; onClose: () => void }) {
  const { km, t } = useI18n();
  const qc = useQueryClient();
  const cat = useCatalog();
  const memorized = useQuery({ queryKey: ['reports', 'memorized', useActiveCompany()?.id], queryFn: () => api<{ items: Memorized[] }>('/reports/memorized') });
  const [s, setS] = useState<Partial<Schedule>>(value);
  const [to, setTo] = useState((value.recipients ?? []).join(', '));
  const [add, setAdd] = useState('');
  const save = useMutation({
    mutationFn: () => {
      const body = { name: s.name, reports: s.reports, frequency: s.frequency, dayOfWeek: s.frequency === 'WEEKLY' ? s.dayOfWeek ?? 1 : null, dayOfMonth: s.frequency === 'MONTHLY' ? s.dayOfMonth ?? 1 : null, hour: s.hour ?? 8, format: s.format, recipients: to.split(/[,\s;]+/).map((x) => x.trim()).filter(Boolean), inApp: s.inApp, active: s.active };
      return s.id ? api(`/reports/scheduled/${s.id}`, { method: 'PATCH', body }) : api('/reports/scheduled', { body });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['reports', 'scheduled'] });
      toast.success(t('Schedule saved', 'បានរក្សាកាលវិភាគ'));
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const options = [
    ...(memorized.data?.items ?? []).map((m) => ({ v: `m:${m.id}`, label: `★ ${m.name}` })),
    ...(cat.data?.categories ?? []).flatMap((c) => c.reports.filter((r) => r.allowed !== false).map((r) => ({ v: `r:${r.key}`, label: `${km ? c.titleKm : c.title} — ${km ? r.titleKm : r.title}` }))),
  ];
  const addReport = (v: string) => {
    if (v.startsWith('m:')) {
      const m = memorized.data?.items.find((x) => `m:${x.id}` === v);
      if (m) setS((x) => ({ ...x, reports: [...(x.reports ?? []), { key: m.reportKey, params: m.params, title: m.name }], name: x.name || m.name }));
    } else if (v.startsWith('r:')) {
      const key = v.slice(2);
      const meta = findReport(cat.data, key);
      setS((x) => ({ ...x, reports: [...(x.reports ?? []), { key, params: meta?.defaultRange ? { range: meta.defaultRange } : {} }], name: x.name || (meta ? (km ? meta.titleKm : meta.title) : key) }));
    }
    setAdd('');
  };
  const label = (r: { key: string; title?: string; params?: ReportParams }) => {
    const m = findReport(cat.data, r.key);
    return `${r.title ?? (m ? (km ? m.titleKm : m.title) : r.key)}${r.params?.range ? ` · ${rangeLabel(r.params.range, km)}` : ''}`;
  };
  return (
    <Modal
      open
      wide
      onClose={onClose}
      title={s.id ? t('Edit schedule', 'កែកាលវិភាគ') : t('New scheduled report', 'កាលវិភាគថ្មី')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel', 'បោះបង់')}
          </Button>
          <Button loading={save.isPending} disabled={!s.name?.trim() || !s.reports?.length} onClick={() => save.mutate()}>
            {t('Save', 'រក្សាទុក')}
          </Button>
        </>
      }
    >
      <div className="grid gap-3 text-[13px] md:grid-cols-2">
        <label className="flex flex-col gap-1 md:col-span-2">
          <span className="font-semibold text-slate-600">{t('Name', 'ឈ្មោះ')}</span>
          <input className={inputCls} value={s.name ?? ''} onChange={(e) => setS((x) => ({ ...x, name: e.target.value }))} maxLength={120} />
        </label>
        <div className="flex flex-col gap-1 md:col-span-2">
          <span className="font-semibold text-slate-600">{t('Reports to send', 'របាយការណ៍ត្រូវផ្ញើ')}</span>
          {(s.reports ?? []).map((r, i) => (
            <div key={i} className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5">
              <span className="truncate">{label(r)}</span>
              <button type="button" className="text-slate-400 hover:text-red-600" onClick={() => setS((x) => ({ ...x, reports: (x.reports ?? []).filter((_, j) => j !== i) }))}>
                <Icon name="close" className="text-[16px]" />
              </button>
            </div>
          ))}
          <select className={inputCls} value={add} onChange={(e) => addReport(e.target.value)}>
            <option value="">+ {t('Add a report or memorized report…', 'បន្ថែមរបាយការណ៍…')}</option>
            {options.map((o) => (
              <option key={o.v} value={o.v}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
        <label className="flex flex-col gap-1">
          <span className="font-semibold text-slate-600">{t('How often', 'ញឹកញាប់')}</span>
          <select className={inputCls} value={s.frequency} onChange={(e) => setS((x) => ({ ...x, frequency: e.target.value as Schedule['frequency'] }))}>
            <option value="DAILY">{t('Every day', 'រៀងរាល់ថ្ងៃ')}</option>
            <option value="WEEKLY">{t('Every week', 'រៀងរាល់សប្តាហ៍')}</option>
            <option value="MONTHLY">{t('Every month', 'រៀងរាល់ខែ')}</option>
          </select>
        </label>
        <div className="flex gap-2">
          {s.frequency === 'WEEKLY' && (
            <label className="flex flex-1 flex-col gap-1">
              <span className="font-semibold text-slate-600">{t('Day', 'ថ្ងៃ')}</span>
              <select className={inputCls} value={s.dayOfWeek ?? 1} onChange={(e) => setS((x) => ({ ...x, dayOfWeek: Number(e.target.value) }))}>
                {DAYS.map((d, i) => (
                  <option key={i} value={i}>
                    {t(d[0], d[1])}
                  </option>
                ))}
              </select>
            </label>
          )}
          {s.frequency === 'MONTHLY' && (
            <label className="flex flex-1 flex-col gap-1">
              <span className="font-semibold text-slate-600">{t('Day of month', 'ថ្ងៃទី')}</span>
              <input type="number" min={1} max={28} className={inputCls} value={s.dayOfMonth ?? 1} onChange={(e) => setS((x) => ({ ...x, dayOfMonth: Math.min(28, Math.max(1, Number(e.target.value) || 1)) }))} />
            </label>
          )}
          <label className="flex flex-1 flex-col gap-1">
            <span className="font-semibold text-slate-600">{t('Time (Cambodia)', 'ម៉ោង (កម្ពុជា)')}</span>
            <select className={inputCls} value={s.hour ?? 8} onChange={(e) => setS((x) => ({ ...x, hour: Number(e.target.value) }))}>
              {Array.from({ length: 24 }, (_, h) => (
                <option key={h} value={h}>
                  {String(h).padStart(2, '0')}:00
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="flex flex-col gap-1">
          <span className="font-semibold text-slate-600">{t('File', 'ឯកសារ')}</span>
          <select className={inputCls} value={s.format} onChange={(e) => setS((x) => ({ ...x, format: e.target.value as Schedule['format'] }))}>
            <option value="PDF">PDF</option>
            <option value="EXCEL">Excel</option>
          </select>
        </label>
        <label className="flex items-center gap-2 pt-6">
          <input type="checkbox" checked={!!s.inApp} onChange={(e) => setS((x) => ({ ...x, inApp: e.target.checked }))} />
          <span>{t('Also post to my notifications', 'បង្ហាញក្នុងការជូនដំណឹងផងដែរ')}</span>
        </label>
        <label className="flex flex-col gap-1 md:col-span-2">
          <span className="font-semibold text-slate-600">{t('Email to (comma separated)', 'ផ្ញើទៅអ៊ីមែល (ញែកដោយក្បៀស)')}</span>
          <input className={inputCls} value={to} onChange={(e) => setTo(e.target.value)} placeholder="owner@example.com, accountant@example.com" disabled={!hasMail} />
          {!hasMail && <span className="text-[12px] text-amber-700">{t('Set up the mail account first to send emails.', 'សូមរៀបចំគណនីអ៊ីមែលជាមុនសិន។')}</span>}
        </label>
      </div>
    </Modal>
  );
}

const PRESETS = [
  { key: 'gmail', label: 'Gmail', host: 'smtp.gmail.com', port: 465, secure: true },
  { key: 'outlook', label: 'Outlook / Microsoft 365', host: 'smtp.office365.com', port: 587, secure: false },
  { key: 'yahoo', label: 'Yahoo', host: 'smtp.mail.yahoo.com', port: 465, secure: true },
  { key: 'other', label: 'Other (SMTP)', host: '', port: 587, secure: false },
];

function MailDialog({ current, onClose }: { current: MailSettings | null; onClose: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [m, setM] = useState({ host: current?.host ?? 'smtp.gmail.com', port: current?.port ?? 465, secure: current?.secure ?? true, username: current?.username ?? '', password: '', fromName: current?.fromName ?? '', fromEmail: current?.fromEmail ?? '' });
  const [testTo, setTestTo] = useState('');
  const save = useMutation({
    mutationFn: () => api('/reports/mail-settings', { method: 'PUT', body: { ...m, password: m.password || undefined, fromName: m.fromName || null, fromEmail: m.fromEmail || m.username } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['reports', 'scheduled'] });
      toast.success(t('Mail account saved', 'បានរក្សាគណនីអ៊ីមែល'));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const test = useMutation({ mutationFn: () => api('/reports/mail-settings/test', { body: { to: testTo } }), onSuccess: () => toast.success(t('Test email sent', 'បានផ្ញើអ៊ីមែលសាកល្បង')), onError: (e) => toast.error(errorMessage(e)) });
  const remove = useMutation({ mutationFn: () => api('/reports/mail-settings', { method: 'DELETE' }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['reports', 'scheduled'] }); onClose(); } });
  return (
    <Modal
      open
      onClose={onClose}
      title={t('Mail account for reports', 'គណនីអ៊ីមែលសម្រាប់របាយការណ៍')}
      footer={
        <>
          {current && (
            <Button variant="ghost" onClick={() => window.confirm(t('Remove the mail account?', 'ដកគណនីអ៊ីមែលចេញ?')) && remove.mutate()}>
              {t('Remove', 'ដកចេញ')}
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            {t('Close', 'បិទ')}
          </Button>
          <Button loading={save.isPending} disabled={!m.host || !m.username || (!current && !m.password)} onClick={() => save.mutate()}>
            {t('Save', 'រក្សាទុក')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-[13px]">
        <div className="flex flex-wrap gap-1.5">
          {PRESETS.map((p) => (
            <button key={p.key} type="button" onClick={() => setM((x) => ({ ...x, host: p.host || x.host, port: p.port, secure: p.secure }))} className={cx('rounded-full border px-2.5 py-1 text-[12px] font-semibold', m.host === p.host ? 'border-blue-300 bg-blue-50 text-blue-700' : 'border-slate-200 text-slate-600 hover:bg-slate-50')}>
              {p.label}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-[1fr_90px] gap-2">
          <label className="flex flex-col gap-1">
            <span className="font-semibold text-slate-600">{t('Server (SMTP)', 'ម៉ាស៊ីនមេ (SMTP)')}</span>
            <input className={inputCls} value={m.host} onChange={(e) => setM((x) => ({ ...x, host: e.target.value }))} />
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-semibold text-slate-600">Port</span>
            <input type="number" className={inputCls} value={m.port} onChange={(e) => setM((x) => ({ ...x, port: Number(e.target.value) || 587, secure: Number(e.target.value) === 465 }))} />
          </label>
        </div>
        <label className="flex flex-col gap-1">
          <span className="font-semibold text-slate-600">{t('Email / user name', 'អ៊ីមែល / ឈ្មោះអ្នកប្រើ')}</span>
          <input className={inputCls} value={m.username} onChange={(e) => setM((x) => ({ ...x, username: e.target.value, fromEmail: x.fromEmail || '' }))} autoComplete="off" />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-semibold text-slate-600">{t('Password (Gmail: app password)', 'ពាក្យសម្ងាត់ (Gmail: app password)')}</span>
          <input type="password" className={inputCls} value={m.password} onChange={(e) => setM((x) => ({ ...x, password: e.target.value }))} placeholder={current?.hasPassword ? t('Saved — leave empty to keep', 'បានរក្សា — ទុកទទេ ដើម្បីរក្សា') : ''} autoComplete="new-password" />
          <span className="text-[11px] text-slate-500">{t('Gmail: Google Account → Security → 2-Step Verification → App passwords. The password is stored encrypted.', 'Gmail: Google Account → Security → 2-Step Verification → App passwords។ ពាក្យសម្ងាត់ត្រូវបានរក្សាទុកដោយអ៊ិនគ្រីប។')}</span>
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1">
            <span className="font-semibold text-slate-600">{t('From name', 'ឈ្មោះអ្នកផ្ញើ')}</span>
            <input className={inputCls} value={m.fromName} onChange={(e) => setM((x) => ({ ...x, fromName: e.target.value }))} placeholder="AutoBooks Reports" />
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-semibold text-slate-600">{t('From email', 'អ៊ីមែលអ្នកផ្ញើ')}</span>
            <input className={inputCls} value={m.fromEmail} onChange={(e) => setM((x) => ({ ...x, fromEmail: e.target.value }))} placeholder={m.username} />
          </label>
        </div>
        {current && (
          <div className="flex items-end gap-2 rounded-lg border border-slate-200 bg-slate-50 p-2.5">
            <label className="flex flex-1 flex-col gap-1">
              <span className="font-semibold text-slate-600">{t('Send a test email to', 'ផ្ញើអ៊ីមែលសាកល្បងទៅ')}</span>
              <input className={inputCls} value={testTo} onChange={(e) => setTestTo(e.target.value)} />
            </label>
            <Button size="sm" variant="secondary" icon="send" loading={test.isPending} disabled={!testTo.includes('@')} onClick={() => test.mutate()}>
              {t('Test', 'សាកល្បង')}
            </Button>
          </div>
        )}
      </div>
    </Modal>
  );
}
