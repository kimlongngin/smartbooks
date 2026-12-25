/* One report on screen: dates, filters, customize, memorize, comment, schedule, print/export, zoom in. */
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { Button, EmptyState, ErrorState, Icon, Modal, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany } from '@/stores';
import { DateControls, KIND_LABEL, RecordPicker, ReportHeading, ReportTable, apiDownload, findReport, inputCls, useCatalog, type FilterKind, type ReportParams, type ReportResult, type Spec } from './reportKit';

const FILTER_PARAM: Record<FilterKind, keyof ReportParams> = { customer: 'customerId', vendor: 'vendorId', item: 'productId', account: 'accountId', employee: 'employeeId', warehouse: 'warehouseId', budget: 'budgetId' };

function parseParams(raw: string | null): ReportParams {
  if (!raw) return {};
  try {
    const p = JSON.parse(raw);
    return p && typeof p === 'object' ? (p as ReportParams) : {};
  } catch {
    return {};
  }
}

export function ReportToolbarButton({ icon, children, onClick, disabled }: { icon: string; children: React.ReactNode; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" disabled={disabled} onClick={onClick} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-[13px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
      <Icon name={icon} className="text-[17px] text-slate-500" />
      {children}
    </button>
  );
}

/** Export menu shared by the viewer, QuickReport and the record reports. */
export function ExportMenu({ spec, title }: { spec: Spec; title: string }) {
  const { t, lang } = useI18n();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const go = async (format: 'pdf' | 'xlsx' | 'csv') => {
    setBusy(format);
    try {
      await apiDownload('/reports/export', { spec, format, lang }, `${title}.${format}`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
      setOpen(false);
    }
  };
  return (
    <div className="relative">
      <ReportToolbarButton icon="download" onClick={() => setOpen((o) => !o)}>
        {t('Print / Export', 'បោះពុម្ព / នាំចេញ')}
      </ReportToolbarButton>
      {open && (
        <div className="absolute right-0 top-10 z-30 w-56 rounded-xl border border-slate-200 bg-white p-1 shadow-xl">
          {[
            { f: 'pdf' as const, icon: 'picture_as_pdf', en: 'PDF (print)', km: 'PDF (បោះពុម្ព)' },
            { f: 'xlsx' as const, icon: 'table_view', en: 'Excel workbook', km: 'ឯកសារ Excel' },
            { f: 'csv' as const, icon: 'csv', en: 'CSV file', km: 'ឯកសារ CSV' },
          ].map((x) => (
            <button key={x.f} type="button" disabled={!!busy} onClick={() => go(x.f)} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] font-semibold text-slate-700 hover:bg-slate-50">
              <Icon name={busy === x.f ? 'progress_activity' : x.icon} className={cx('text-[18px] text-slate-500', busy === x.f && 'animate-spin')} />
              {t(x.en, x.km)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default function RunReportPage() {
  const { key = '' } = useParams();
  const [sp, setSp] = useSearchParams();
  const { km, t } = useI18n();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const company = useActiveCompany();
  const cat = useCatalog();
  const meta = findReport(cat.data, key);
  const [params, setParams] = useState<ReportParams>(() => parseParams(sp.get('p')));
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [collapsed, setCollapsed] = useState(false);
  const [memOpen, setMemOpen] = useState(false);
  const [custOpen, setCustOpen] = useState(false);
  const memorizedId = sp.get('m');

  // Keep the URL in step so the page can be bookmarked or shared.
  useEffect(() => {
    const next = new URLSearchParams(sp);
    if (Object.keys(params).length) next.set('p', JSON.stringify(params));
    else next.delete('p');
    if (next.toString() !== sp.toString()) setSp(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params]);

  const spec: Spec = useMemo(() => ({ key, params }), [key, params]);
  const q = useQuery({ queryKey: ['reports', 'run', company?.id, key, params], queryFn: () => api<ReportResult>('/reports/run', { body: spec }), enabled: !!company?.id && !!key, placeholderData: (prev) => prev });
  const budgets = useQuery({ queryKey: ['reports', 'budgets', company?.id], queryFn: () => api<{ items: Array<{ id: string; name: string; fiscalYear: number; kind: string }> }>('/reports/budgets'), enabled: !!meta?.filters?.includes('budget') });

  const memorized = useQuery({ queryKey: ['reports', 'memorized', company?.id], queryFn: () => api<{ items: Array<{ id: string; name: string; groupName: string | null }> }>('/reports/memorized'), enabled: memOpen || !!memorizedId });
  const current = memorized.data?.items.find((m) => m.id === memorizedId);

  const comment = useMutation({
    mutationFn: () => api<{ id: string }>('/reports/commented', { body: { name: `${q.data?.title ?? key} — ${new Date().toISOString().slice(0, 10)}`, spec, comments: [] } }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['reports', 'commented'] });
      navigate(`/app/reports/commented/${r.id}`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const title = q.data ? (km ? q.data.titleKm : q.data.title) : meta ? (km ? meta.titleKm : meta.title) : key;
  const setFilter = (f: FilterKind, id?: string, label?: string) => {
    const k = FILTER_PARAM[f];
    setParams((p) => {
      const n = { ...p };
      if (id) (n as Record<string, unknown>)[k] = id;
      else delete (n as Record<string, unknown>)[k];
      return n;
    });
    if (label) setLabels((l) => ({ ...l, [f]: label }));
  };

  return (
    <UserShell breadcrumb={t('Reports', 'របាយការណ៍')}>
      <div className="flex flex-col gap-3 py-4" style={km ? { fontFamily: "'Kantumruy Pro', Inter, sans-serif" } : undefined}>
        <div className="flex flex-wrap items-center gap-2">
          <Link to={meta ? `/app/reports/center?cat=${meta.category}` : '/app/reports/center'} className="inline-flex items-center gap-1 text-[13px] font-semibold text-slate-500 hover:text-blue-700">
            <Icon name="arrow_back" className="text-[16px]" />
            {t('Report Center', 'មជ្ឈមណ្ឌលរបាយការណ៍')}
          </Link>
          {current && (
            <span className="rounded-full bg-violet-50 px-2.5 py-0.5 text-[12px] font-semibold text-violet-700">
              <Icon name="bookmark" className="mr-1 align-[-3px] text-[14px]" />
              {current.name}
            </span>
          )}
        </div>

        {/* Toolbar */}
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white p-2.5">
          <ReportToolbarButton icon="tune" onClick={() => setCustOpen(true)}>
            {t('Customize', 'កែតម្រូវ')}
          </ReportToolbarButton>
          <ReportToolbarButton icon={collapsed ? 'unfold_more' : 'unfold_less'} onClick={() => setCollapsed((c) => !c)}>
            {collapsed ? t('Expand', 'ពង្រីក') : t('Collapse', 'បង្រួម')}
          </ReportToolbarButton>
          <ReportToolbarButton icon="bookmark_add" onClick={() => setMemOpen(true)}>
            {t('Memorize', 'ចងចាំ')}
          </ReportToolbarButton>
          <ReportToolbarButton icon="add_comment" disabled={comment.isPending || !q.data} onClick={() => comment.mutate()}>
            {t('Comment on report', 'បញ្ចេញមតិលើរបាយការណ៍')}
          </ReportToolbarButton>
          <ReportToolbarButton icon="schedule_send" onClick={() => navigate(`/app/reports/scheduled?new=1&key=${key}&p=${encodeURIComponent(JSON.stringify(params))}`)}>
            {t('Schedule', 'កំណត់ពេលផ្ញើ')}
          </ReportToolbarButton>
          <ReportToolbarButton icon="refresh" onClick={() => q.refetch()}>
            {t('Refresh', 'ធ្វើឱ្យថ្មី')}
          </ReportToolbarButton>
          <div className="ml-auto">
            <ExportMenu spec={spec} title={title} />
          </div>
        </div>

        {/* Dates & filters */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-slate-200 bg-white px-3 py-2.5">
          <DateControls mode={meta?.dateMode ?? 'range'} params={params} onChange={setParams} />
          {(meta?.filters ?? []).map((f) =>
            f === 'budget' ? (
              <label key={f} className="flex items-center gap-2 text-[12px] font-semibold text-slate-500">
                {t('Budget', 'ថវិកា')}
                <select className={inputCls} value={params.budgetId ?? ''} onChange={(e) => setFilter('budget', e.target.value || undefined)}>
                  <option value="">{t('Latest for the year', 'ចុងក្រោយសម្រាប់ឆ្នាំ')}</option>
                  {budgets.data?.items.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} · FY{b.fiscalYear} · {b.kind === 'FORECAST' ? t('Forecast', 'ព្យាករ') : t('Budget', 'ថវិកា')}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <label key={f} className="flex items-center gap-2 text-[12px] font-semibold text-slate-500">
                {t(KIND_LABEL[f === 'item' ? 'item' : f]?.[0] ?? f, KIND_LABEL[f === 'item' ? 'item' : f]?.[1] ?? f)}
                <RecordPicker kind={f} value={(params as Record<string, string | undefined>)[FILTER_PARAM[f]]} label={labels[f]} onChange={(id, label) => setFilter(f, id, label)} />
              </label>
            ),
          )}
          {meta && <span className="ml-auto text-[12px] text-slate-400">{km ? meta.descriptionKm : meta.description}</span>}
        </div>

        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : !q.data ? (
          <Skeleton className="h-[420px] w-full rounded-xl" />
        ) : (
          <div className={cx('flex flex-col gap-3 transition-opacity', q.isFetching && 'opacity-60')}>
            <ReportHeading result={q.data} />
            <ReportTable result={q.data} collapsed={collapsed} />
          </div>
        )}
        {cat.isSuccess && !meta && !q.data && !q.isLoading && <EmptyState icon="search_off" title={t('Report not found', 'រកមិនឃើញរបាយការណ៍')} />}
      </div>

      <MemorizeDialog open={memOpen} onClose={() => setMemOpen(false)} reportKey={key} params={params} defaultName={title} current={current ?? null} />
      <CustomizeDialog open={custOpen} onClose={() => setCustOpen(false)} params={params} onApply={setParams} />
    </UserShell>
  );
}

function MemorizeDialog({ open, onClose, reportKey, params, defaultName, current }: { open: boolean; onClose: () => void; reportKey: string; params: ReportParams; defaultName: string; current: { id: string; name: string; groupName: string | null } | null }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [name, setName] = useState(defaultName);
  const [group, setGroup] = useState('');
  useEffect(() => {
    if (open) {
      setName(current?.name ?? defaultName);
      setGroup(current?.groupName ?? '');
    }
  }, [open, current, defaultName]);
  const save = useMutation({
    mutationFn: (replace: boolean) =>
      replace && current
        ? api(`/reports/memorized/${current.id}`, { method: 'PATCH', body: { name, groupName: group || null, params } })
        : api('/reports/memorized', { body: { name, groupName: group || null, reportKey, params } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['reports', 'memorized'] });
      toast.success(t('Report memorized', 'បានចងចាំរបាយការណ៍'));
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('Memorize Report', 'ចងចាំរបាយការណ៍')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel', 'បោះបង់')}
          </Button>
          {current && (
            <Button variant="secondary" loading={save.isPending} onClick={() => save.mutate(true)}>
              {t('Replace', 'ជំនួស')}
            </Button>
          )}
          <Button loading={save.isPending} disabled={!name.trim()} onClick={() => save.mutate(false)}>
            {current ? t('New', 'ថ្មី') : t('Memorize', 'ចងចាំ')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-[13px]">
        <label className="flex flex-col gap-1">
          <span className="font-semibold text-slate-600">{t('Name', 'ឈ្មោះ')}</span>
          <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-semibold text-slate-600">{t('Save in memorized report group (optional)', 'រក្សាទុកក្នុងក្រុម (ស្រេចចិត្ត)')}</span>
          <input className={inputCls} value={group} onChange={(e) => setGroup(e.target.value)} placeholder={t('e.g. Monthly, Accountant, Banking — or “Contributed” to share as a template', 'ឧ. ប្រចាំខែ គណនេយ្យករ — ឬ “Contributed” ដើម្បីចែករំលែក')} maxLength={60} />
        </label>
        <p className="text-[12px] text-slate-500">{t('The dates are saved as a period (for example “This month”), so the report is always up to date when you open it.', 'កាលបរិច្ឆេទត្រូវបានរក្សាជារយៈពេល (ឧ. “ខែនេះ”) ដូច្នេះរបាយការណ៍តែងតែទាន់សម័យ។')}</p>
      </div>
    </Modal>
  );
}

function CustomizeDialog({ open, onClose, params, onApply }: { open: boolean; onClose: () => void; params: ReportParams; onApply: (p: ReportParams) => void }) {
  const { t } = useI18n();
  const [title, setTitle] = useState('');
  useEffect(() => {
    if (open) setTitle(typeof params.options?.title === 'string' ? params.options.title : '');
  }, [open, params]);
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('Customize Report', 'កែតម្រូវរបាយការណ៍')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel', 'បោះបង់')}
          </Button>
          <Button
            onClick={() => {
              const options = { ...(params.options ?? {}) };
              if (title.trim()) options.title = title.trim();
              else delete options.title;
              onApply({ ...params, options: Object.keys(options).length ? options : undefined });
              onClose();
            }}
          >
            {t('OK', 'យល់ព្រម')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-[13px]">
        <label className="flex flex-col gap-1">
          <span className="font-semibold text-slate-600">{t('Report title (header)', 'ចំណងជើងរបាយការណ៍')}</span>
          <input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} placeholder={t('Leave empty for the standard title', 'ទុកទទេ សម្រាប់ចំណងជើងស្តង់ដារ')} />
        </label>
        <p className="text-[12px] text-slate-500">
          {t('Need other columns, rows by month, or filters by transaction type? Use ', 'ត្រូវការជួរឈរផ្សេង ឬតម្រងតាមប្រភេទ? ប្រើ ')}
          <Link to="/app/reports/custom" className="font-semibold text-blue-700 hover:underline">
            {t('Custom Reports', 'របាយការណ៍ផ្ទាល់ខ្លួន')}
          </Link>
          .
        </p>
      </div>
    </Modal>
  );
}
