import { useState } from 'react';
import { useI18n } from '@/lib/i18n';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { AdminHero } from '@/components/AdminHero';
import { ErrorState, Icon, Skeleton, StatusPill } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx, fmtInt } from '@/lib/format';
import { toast, useActiveCompany } from '@/stores';
import type { SmartFormDTO } from './smartFormsTypes';

interface FormsOverviewResp {
  metrics: {
    totalForms: number;
    publishedForms: number;
    draftForms: number;
    totalSubmissions: number;
    pendingApprovals: number;
    rejectedSubmissions: number;
    approvedSubmissions: number;
    dashboardsCount: number;
    dataQualityIssues: number;
  };
}

const FORM_CATEGORY_THEME: Record<string, { icon: string; bg: string; text: string }> = {
  Sales: { icon: 'point_of_sale', bg: 'bg-indigo-100', text: 'text-indigo-700' },
  Finance: { icon: 'payments', bg: 'bg-emerald-100', text: 'text-emerald-700' },
  Inventory: { icon: 'inventory_2', bg: 'bg-amber-100', text: 'text-amber-700' },
  Operations: { icon: 'engineering', bg: 'bg-teal-100', text: 'text-teal-700' },
  HR: { icon: 'badge', bg: 'bg-cyan-100', text: 'text-cyan-700' },
  Customer: { icon: 'support_agent', bg: 'bg-pink-100', text: 'text-pink-700' },
  General: { icon: 'dynamic_form', bg: 'bg-primary-fixed', text: 'text-primary' },
};

function getFormTheme(cat: string) {
  const match = Object.keys(FORM_CATEGORY_THEME).find((k) => cat.toLowerCase().includes(k.toLowerCase()));
  return match ? FORM_CATEGORY_THEME[match] : FORM_CATEGORY_THEME.General;
}

export default function SmartFormsListPage() {
  const nav = useNavigate();
  const qc = useQueryClient();
  const activeCompany = useActiveCompany();
  const { lang, setLang } = useI18n();
  const [statusFilter, setStatusFilter] = useState('');
  const [search, setSearch] = useState('');

  const km = lang === 'km';
  const toggleLang = (next: 'en' | 'km') => {
    setLang(next);
    window.localStorage.setItem('nexora-lang', next);
  };

  const overviewQ = useQuery({
    queryKey: ['forms', 'overview', activeCompany?.id],
    queryFn: () => api<FormsOverviewResp>('/forms/overview'),
  });

  const formsQ = useQuery({
    queryKey: ['forms', 'list', activeCompany?.id, statusFilter, search],
    queryFn: () =>
      api<{ items: SmartFormDTO[] }>('/forms', {
        query: { status: statusFilter || undefined, q: search || undefined },
      }),
  });

  const duplicateMut = useMutation({
    mutationFn: (id: string) => api<{ form: SmartFormDTO }>(`/forms/${id}/duplicate`, { method: 'POST' }),
    onSuccess: (res) => {
      toast.success(km ? 'បានចម្លងទម្រង់' : 'Form duplicated');
      void qc.invalidateQueries({ queryKey: ['forms'] });
      nav(`/app/forms/${res.form.id}/builder`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const archiveMut = useMutation({
    mutationFn: (id: string) => api(`/forms/${id}/archive`, { method: 'POST' }),
    onSuccess: () => {
      toast.info(km ? 'បានរក្សាទុកក្នុងបណ្ណសារ' : 'Form archived');
      void qc.invalidateQueries({ queryKey: ['forms'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const m = overviewQ.data?.metrics;
  const forms = formsQ.data?.items ?? [];

  return (
    <UserShell breadcrumb={km ? 'ទម្រង់ឆ្លាតវៃ (Smart Forms)' : 'Smart Forms'}>
      <div className={cx('mx-auto flex w-full max-w-6xl flex-col gap-6 px-space-lg py-space-xl', km && 'font-khmer')}>
        <AdminHero
          icon="dynamic_form"
          title={km ? 'ទម្រង់ឆ្លាតវៃ AutoBooks' : 'AutoBooks Smart Forms'}
          badge={
            <span className="rounded-full bg-indigo-400/25 px-3 py-0.5 text-xs font-bold text-indigo-100">
              {km ? 'គ្មានកូដ · ETL · ផ្ទាំងវិភាគស្វ័យប្រវត្តិ' : 'No-Code · Auto-ETL · Live BI'}
            </span>
          }
          actions={
            <>
              <div className="inline-flex rounded-full bg-white/10 p-1">
                <button type="button" onClick={() => toggleLang('en')} className={cx('rounded-full px-2.5 py-1 text-xs font-bold', lang === 'en' ? 'bg-white text-[#141b2d]' : 'text-white/75')}>
                  EN
                </button>
                <button type="button" onClick={() => toggleLang('km')} className={cx('rounded-full px-2.5 py-1 text-xs font-bold', lang === 'km' ? 'bg-white text-[#141b2d]' : 'text-white/75')} style={{ fontFamily: "'Kantumruy Pro', sans-serif" }}>
                  ខ្មែរ
                </button>
              </div>
              <Link
                to="/app/forms/approvals"
                className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white/15 px-4 text-xs font-bold text-white hover:bg-white/25"
              >
                <Icon name="approval" className="text-[16px]" />
                {km ? 'ប្រអប់អនុម័ត' : 'Approvals'}
                {m && m.pendingApprovals > 0 && (
                  <span className="rounded-full bg-amber-400 px-1.5 py-0.5 font-code-mono text-[10px] font-black text-slate-950">
                    {m.pendingApprovals}
                  </span>
                )}
              </Link>
              <Link
                to="/app/forms/new"
                className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-4 text-xs font-bold text-white shadow-sm hover:bg-primary-container"
              >
                <Icon name="add" className="text-[17px]" />
                {km ? 'បង្កើតទម្រង់ថ្មី' : 'Create Form'}
              </Link>
            </>
          }
          stats={[
            { icon: 'description', label: km ? 'ទម្រង់សរុប' : 'Forms', value: fmtInt(m?.totalForms ?? 0), color: 'bg-sky-500/20 text-sky-300' },
            { icon: 'publish', label: km ? 'បានផ្សព្វផ្សាយ' : 'Published', value: fmtInt(m?.publishedForms ?? 0), color: 'bg-emerald-500/20 text-emerald-300' },
            { icon: 'inbox', label: km ? 'ទិន្នន័យបញ្ជូន' : 'Submissions', value: fmtInt(m?.totalSubmissions ?? 0), color: 'bg-indigo-400/20 text-indigo-200' },
            { icon: 'pending_actions', label: km ? 'រង់ចាំអនុម័ត' : 'Pending', value: fmtInt(m?.pendingApprovals ?? 0), color: 'bg-amber-500/20 text-amber-300' },
          ]}
        />

        {/* Filter Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-surface-container-lowest p-3.5 shadow-sm ring-1 ring-outline-variant/15">
          <div className="relative min-w-[220px] flex-1">
            <Icon name="search" className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[18px] text-outline" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={km ? 'ស្វែងរកទម្រង់…' : 'Search forms…'}
              className="h-9 w-full rounded-full bg-surface-container-low pl-10 pr-4 text-xs focus:outline-none focus:ring-2 focus:ring-primary/30"
            />
          </div>
          <div className="flex flex-wrap gap-1.5">
            {['', 'PUBLISHED', 'DRAFT', 'ARCHIVED'].map((st) => (
              <button
                key={st || 'all'}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={cx(
                  'h-8 rounded-full px-3.5 text-xs font-bold transition-colors',
                  statusFilter === st ? 'bg-primary text-white' : 'bg-surface-container-low text-on-surface-variant hover:bg-surface-container',
                )}
              >
                {st || (km ? 'ទាំងអស់' : 'All')}
              </button>
            ))}
          </div>
        </div>

        {/* Forms Grid */}
        {formsQ.isLoading ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {[1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-52 rounded-3xl" />
            ))}
          </div>
        ) : formsQ.isError ? (
          <ErrorState error={formsQ.error} onRetry={() => formsQ.refetch()} />
        ) : forms.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 rounded-3xl border border-dashed border-outline-variant/40 bg-surface-container-lowest py-16 text-center">
            <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-primary-fixed text-primary">
              <Icon name="dynamic_form" className="text-[30px]" />
            </span>
            <h2 className="text-base font-bold text-on-surface">{km ? 'មិនទាន់មានទម្រង់ឆ្លាតវៃទេ' : 'No Smart Forms yet'}</h2>
            <p className="max-w-md text-xs text-outline">
              {km
                ? 'រចនាទម្រង់គ្មានកូដ ឬប្រើ AI ដើម្បីបង្កើតទម្រង់ ប្រមូលទិន្នន័យ និងបង្កើតផ្ទាំងវិភាគដោយស្វ័យប្រវត្តិ។'
                : 'Design a no-code form or describe your reporting needs with AI to collect records and auto-generate dashboards.'}
            </p>
            <Link to="/app/forms/new" className="mt-1 inline-flex h-10 items-center gap-1.5 rounded-full bg-primary px-5 text-xs font-bold text-white hover:bg-primary-container">
              <Icon name="auto_awesome" className="text-[16px]" />
              {km ? 'បង្កើតទម្រង់ដំបូង' : 'Create Your First Form'}
            </Link>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {forms.map((f) => {
              const theme = getFormTheme(f.category || 'General');
              return (
                <div key={f.id} className="group flex flex-col justify-between gap-4 rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15 transition-all hover:-translate-y-0.5 hover:shadow-md hover:ring-primary/30">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <span className={cx('flex h-10 w-10 items-center justify-center rounded-2xl', theme.bg, theme.text)}>
                          <Icon name={theme.icon} className="text-[20px]" />
                        </span>
                        <span className="rounded-full bg-surface-container-low px-2.5 py-0.5 text-[11px] font-bold text-on-surface-variant">{f.category}</span>
                      </div>
                      <StatusPill status={f.status === 'PUBLISHED' ? 'READY' : f.status === 'DRAFT' ? 'QUEUED' : 'FAILED'} label={f.status} />
                    </div>
                    <h3 className="mt-3 line-clamp-1 text-base font-bold text-on-surface group-hover:text-primary">{km && f.nameKm ? f.nameKm : f.name}</h3>
                    {f.description && <p className="mt-0.5 line-clamp-1 text-xs text-outline" title={f.description}>{f.description}</p>}

                    <div className="mt-4 grid grid-cols-3 gap-2 rounded-2xl bg-surface-container-low/70 p-2.5 text-center">
                      <div>
                        <div className="inline-flex items-center gap-1 font-code-mono text-sm font-bold text-on-surface">
                          <Icon name="inbox" className="text-[14px] text-indigo-500" />
                          {fmtInt(f._count?.submissions ?? 0)}
                        </div>
                        <div className="text-[10px] text-outline">{km ? 'បញ្ជូន' : 'Records'}</div>
                      </div>
                      <div>
                        <div className="inline-flex items-center gap-1 font-code-mono text-sm font-bold text-amber-600">
                          <Icon name="schedule" className="text-[14px]" />
                          {fmtInt(f.pendingApprovals ?? 0)}
                        </div>
                        <div className="text-[10px] text-outline">{km ? 'រង់ចាំ' : 'Pending'}</div>
                      </div>
                      <div>
                        <div className="inline-flex items-center gap-1 font-code-mono text-sm font-bold text-emerald-600">
                          <Icon name="verified" className="text-[14px]" />
                          v{f._count?.versions ?? 0}
                        </div>
                        <div className="text-[10px] text-outline">{km ? 'កំណែ' : 'Version'}</div>
                      </div>
                    </div>
                  </div>

                  <div className="space-y-2.5 border-t border-outline-variant/15 pt-3">
                    <div className="flex flex-wrap gap-1.5">
                      <Link
                        to={`/app/forms/${f.id}/builder`}
                        className="inline-flex h-8 flex-1 items-center justify-center gap-1 rounded-full bg-primary px-3 text-xs font-bold text-white hover:bg-primary-container"
                      >
                        <Icon name="edit" className="text-[14px]" /> {km ? 'រចនា' : 'Builder'}
                      </Link>
                      {f.status === 'PUBLISHED' && (
                        <Link
                          to={`/app/forms/${f.id}/submit`}
                          className="inline-flex h-8 flex-1 items-center justify-center gap-1 rounded-full bg-emerald-600 px-3 text-xs font-bold text-white hover:bg-emerald-700"
                        >
                          <Icon name="add_box" className="text-[14px]" /> {km ? 'បញ្ចូល' : 'Fill'}
                        </Link>
                      )}
                      <Link
                        to={`/app/forms/${f.id}/analytics`}
                        className="inline-flex h-8 items-center justify-center gap-1 rounded-full bg-indigo-100 px-3 text-xs font-bold text-indigo-700 hover:bg-indigo-200"
                        title="Form Analytics"
                      >
                        <Icon name="bar_chart" className="text-[15px]" />
                      </Link>
                    </div>
                    <div className="flex items-center justify-between text-[11px]">
                      <div className="flex gap-2.5">
                        <Link to={`/app/forms/${f.id}/submissions`} className="font-semibold text-on-surface-variant hover:text-primary">
                          {km ? 'ទិន្នន័យ' : 'Records'}
                        </Link>
                        <Link to={`/app/forms/${f.id}/preview`} className="font-semibold text-on-surface-variant hover:text-primary">
                          {km ? 'មើលជាមុន' : 'Preview'}
                        </Link>
                        <Link to={`/app/forms/${f.id}/settings`} className="font-semibold text-on-surface-variant hover:text-primary">
                          {km ? 'ការកំណត់' : 'Settings'}
                        </Link>
                      </div>
                      <div className="flex gap-1">
                        <button type="button" title="Duplicate" onClick={() => duplicateMut.mutate(f.id)} className="rounded-lg p-1 text-outline hover:bg-surface-container hover:text-on-surface">
                          <Icon name="content_copy" className="text-[14px]" />
                        </button>
                        {f.status !== 'ARCHIVED' && (
                          <button type="button" title="Archive" onClick={() => archiveMut.mutate(f.id)} className="rounded-lg p-1 text-outline hover:bg-rose-100 hover:text-rose-700">
                            <Icon name="archive" className="text-[14px]" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </UserShell>
  );
}
