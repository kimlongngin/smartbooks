import { useEffect, useMemo, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { AdminShell } from '@/components/shells';
import { AdminHero } from '@/components/AdminHero';
import { ErrorState, Icon, Pagination, Skeleton, Spinner, UnavailableButton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx, fmtDateTime, fmtInt, relativeTime } from '@/lib/format';
import { toast } from '@/stores';
import { downloadText, shortId, type AuditEntry, type HealthInfo } from './AdminOverviewPage/types';
import { SETTING_DEFS, type SettingDef, type SettingsResponse, validateSetting } from './SettingsLogsPage/settings';

interface EtlLog {
  id: number | string;
  jobId: string;
  stage: string | null;
  level: string;
  message: string;
  context: unknown;
  createdAt: string;
  job: { id: string; dataset: { name: string } | null } | null;
}
interface LogsResponse<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  levels?: { level: string; _count: number }[];
}

const LOG_PAGE_SIZE = 50;

export default function SettingsLogsPage() {
  const [sp, setSp] = useSearchParams();
  const tab = sp.get('tab') === 'logs' ? 'logs' : 'settings';
  const qc = useQueryClient();
  const setParams = (patch: Record<string, string | null>) => {
    const n = new URLSearchParams(sp);
    for (const [k, v] of Object.entries(patch)) v ? n.set(k, v) : n.delete(k);
    setSp(n, { replace: true });
  };

  const settings = useQuery({ queryKey: ['admin', 'settings'], queryFn: () => api<SettingsResponse>('/admin/settings') });
  const health = useQuery({ queryKey: ['admin', 'health'], queryFn: () => api<HealthInfo>('/admin/health'), refetchInterval: 15000 });
  const levelsQ = useQuery({
    queryKey: ['admin', 'logs', 'levels'],
    queryFn: () => api<LogsResponse<EtlLog>>('/admin/logs', { query: { source: 'etl', pageSize: 1 } }),
    refetchInterval: 30000,
  });
  const errCount = levelsQ.data?.levels?.find((l) => l.level === 'error')?._count ?? 0;

  // ── Draft state for editable settings ──
  const [draft, setDraft] = useState<Record<string, string | boolean>>({});
  const current = useMemo(() => {
    const m: Record<string, unknown> = {};
    for (const it of settings.data?.items ?? []) m[it.key] = it.value;
    return m;
  }, [settings.data]);
  useEffect(() => {
    if (!settings.data) return;
    setDraft((d) => {
      const n: Record<string, string | boolean> = {};
      for (const def of SETTING_DEFS) {
        const v = current[def.key];
        n[def.key] = def.kind === 'boolean' ? Boolean(v) : v === undefined || v === null ? '' : String(v);
      }
      // keep in-progress edits
      for (const k of Object.keys(d)) if (dirtyFor(k, d[k], current)) n[k] = d[k];
      return n;
    });
  }, [settings.data, current]);

  const hardLimit = settings.data?.environment.maxUploadMbHardLimit ?? 50;
  const dirtyKeys = SETTING_DEFS.filter((def) => draft[def.key] !== undefined && dirtyFor(def.key, draft[def.key], current)).map((d) => d.key);
  const errors: Record<string, string | null> = Object.fromEntries(SETTING_DEFS.map((def) => [def.key, draft[def.key] === undefined ? null : validateSetting(def, draft[def.key], hardLimit)]));

  const [saving, setSaving] = useState<Set<string>>(new Set());
  const save = useMutation({
    mutationFn: ({ key, value }: { key: string; value: unknown }) => api(`/admin/settings/${encodeURIComponent(key)}`, { method: 'PATCH', body: { value } }),
    onMutate: ({ key }) => setSaving((s) => new Set(s).add(key)),
    onSettled: (_d, _e, { key }) =>
      setSaving((s) => {
        const n = new Set(s);
        n.delete(key);
        return n;
      }),
  });
  const saveOne = async (def: SettingDef, quiet = false) => {
    const err = errors[def.key];
    if (err) {
      toast.error(`${def.label}: ${err}`);
      return false;
    }
    const raw = draft[def.key];
    const value = def.kind === 'boolean' ? Boolean(raw) : def.kind === 'text' ? String(raw).trim() : Number(raw);
    try {
      await save.mutateAsync({ key: def.key, value });
      if (!quiet) toast.success(`${def.label} saved`);
      return true;
    } catch (e) {
      toast.error(`${def.label}: ${errorMessage(e)}`);
      return false;
    }
  };
  const saveAll = async () => {
    let ok = 0;
    for (const k of dirtyKeys) {
      const def = SETTING_DEFS.find((d) => d.key === k)!;
      if (await saveOne(def, true)) ok++;
    }
    if (ok) toast.success(`${ok} setting${ok === 1 ? '' : 's'} saved`);
    await qc.invalidateQueries({ queryKey: ['admin', 'settings'] });
    await qc.invalidateQueries({ queryKey: ['branding'] });
  };
  const afterSave = () => Promise.all([qc.invalidateQueries({ queryKey: ['admin', 'settings'] }), qc.invalidateQueries({ queryKey: ['branding'] })]);

  const downloadDiagnostics = () => {
    const snapshot = {
      generatedAt: new Date().toISOString(),
      health: health.data ?? null,
      environment: settings.data?.environment ?? null,
      settings: settings.data?.items.map(({ key, value, updatedAt }) => ({ key, value, updatedAt })) ?? null,
      logLevels: levelsQ.data?.levels ?? null,
      note: 'Contains no secrets — the API never returns credentials or connection strings.',
    };
    downloadText(`dataflow-diagnostics-${snapshot.generatedAt.slice(0, 19).replace(/[:T]/g, '-')}.json`, JSON.stringify(snapshot, null, 2), 'application/json');
  };

  const goSection = (id: string) => {
    if (tab !== 'settings') setParams({ tab: null, source: null, level: null, q: null, page: null });
    setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  };

  const h = health.data;
  const env = settings.data?.environment;
  const tabCls = (active: boolean) =>
    cx('px-space-md py-2 rounded-lg font-body-sm text-body-sm whitespace-nowrap flex items-center gap-1.5 transition-colors', active ? 'bg-surface-container-lowest text-primary font-semibold shadow-sm' : 'font-medium text-on-surface-variant hover:text-on-surface hover:bg-surface-container-lowest/60');

  return (
    <AdminShell section={tab === 'logs' ? 'Logs' : 'Settings'}>
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 p-space-lg lg:p-space-xl">
        <AdminHero
          icon={tab === 'logs' ? 'receipt_long' : 'settings'}
          title={tab === 'logs' ? 'System & Audit Logs' : 'System Settings'}
          badge={
            dirtyKeys.length > 0 ? (
              <span className="rounded-full bg-amber-400/25 px-3 py-0.5 text-xs font-semibold text-amber-200">{dirtyKeys.length} unsaved</span>
            ) : (
              <span className="rounded-full bg-emerald-500/20 px-3 py-0.5 text-xs font-semibold text-emerald-200">Saved</span>
            )
          }
          actions={
            <>
              <button
                type="button"
                disabled={dirtyKeys.length === 0 || dirtyKeys.some((k) => errors[k]) || save.isPending}
                onClick={saveAll}
                className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white px-4 text-xs font-bold text-[#141b2d] shadow-sm hover:opacity-95 disabled:opacity-40"
              >
                {save.isPending ? <Spinner className="text-[15px]" /> : <Icon name="check" className="text-[17px]" />}
                Save
              </button>
              <button
                type="button"
                onClick={downloadDiagnostics}
                className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white/15 px-4 text-xs font-semibold text-white hover:bg-white/25"
              >
                <Icon name="download" className="text-[17px]" /> Diagnostics
              </button>
            </>
          }
          stats={[
            { icon: 'bolt', label: 'Postgres', value: h ? (h.db.ok ? `${fmtInt(h.db.latencyMs)}ms` : 'Down') : '—', color: 'bg-emerald-500/20 text-emerald-300' },
            { icon: 'dns', label: 'Queue', value: h?.queue ? fmtInt((h.queue.waiting ?? 0) + (h.queue.active ?? 0)) : '—', color: 'bg-sky-500/20 text-sky-300' },
            { icon: 'memory', label: 'Workers', value: h ? fmtInt(h.workers.length) : '—', color: 'bg-indigo-400/20 text-indigo-200' },
            { icon: 'error', label: 'Errors', value: fmtInt(errCount), color: errCount > 0 ? 'bg-rose-500/25 text-rose-200' : 'bg-white/15 text-white' },
          ]}
        />

        <div className="space-y-space-lg">
          {/* Sub-Navigation Tabs */}
          <div className="flex max-w-full items-center gap-2 overflow-x-auto pb-1" role="tablist" aria-label="Settings sections">
            <button type="button" role="tab" aria-selected={tab === 'settings'} className={cx('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-4 py-2 text-xs font-semibold transition-all', tab === 'settings' ? 'bg-primary text-on-primary shadow-sm' : 'bg-surface-container-lowest text-on-surface-variant hover:text-on-surface')} onClick={() => goSection('settings-top')}>
              <Icon name="tune" className="text-[16px]" />
              Config
              {dirtyKeys.length > 0 && <span className="h-2 w-2 rounded-full bg-amber-300" aria-label="Unsaved changes" />}
            </button>
            <button type="button" className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-surface-container-lowest px-4 py-2 text-xs font-semibold text-on-surface-variant hover:text-on-surface" onClick={() => goSection('health')}>
              <Icon name="database" className="text-[16px]" />
              Health
            </button>
            <button type="button" className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-surface-container-lowest px-4 py-2 text-xs font-semibold text-on-surface-variant hover:text-on-surface" onClick={() => goSection('workers')}>
              <Icon name="memory" className="text-[16px]" />
              Workers
            </button>
            <button type="button" className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-surface-container-lowest px-4 py-2 text-xs font-semibold text-on-surface-variant hover:text-on-surface" onClick={() => goSection('storage')}>
              <Icon name="archive" className="text-[16px]" />
              Storage
            </button>
            <button type="button" role="tab" aria-selected={tab === 'logs'} className={cx('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-4 py-2 text-xs font-semibold transition-all', tab === 'logs' ? 'bg-primary text-on-primary shadow-sm' : 'bg-surface-container-lowest text-on-surface-variant hover:text-on-surface')} onClick={() => setParams({ tab: 'logs' })}>
              <Icon name="terminal" className="text-[16px]" />
              <span>Logs</span>
              {errCount > 0 && <span className="rounded-full bg-rose-500 px-1.5 font-code-mono text-[10px] font-bold text-white">{errCount}</span>}
            </button>
          </div>

          {tab === 'settings' ? (
            settings.isLoading ? (
              <div className="grid grid-cols-1 gap-space-lg lg:grid-cols-12">
                <Skeleton className="h-[520px] lg:col-span-7" />
                <Skeleton className="h-[520px] lg:col-span-5" />
              </div>
            ) : settings.isError || !settings.data ? (
              <ErrorState error={settings.error} onRetry={() => settings.refetch()} title="Could not load system settings" />
            ) : (
              <div id="settings-top" className="grid scroll-mt-20 grid-cols-1 gap-5 lg:grid-cols-12">
                <div className="space-y-5 lg:col-span-7">
                  <HealthCard q={health} />
                  <SettingsCard id="workers" icon="precision_manufacturing" title="Workers & Pipeline" chip={h ? `${h.workers.length} online` : undefined}>
                    <div className="grid grid-cols-3 gap-3">
                      <StatTile label="Online" icon="dns" value={h ? String(h.workers.length).padStart(2, '0') : '—'} />
                      <StatTile label="Slots" icon="alt_route" value={h ? fmtInt(h.workers.reduce((a, w) => a + w.concurrency, 0)) : '—'} primary />
                      <StatTile label="Active" icon="play_circle" value={h?.queue ? fmtInt(h.queue.active ?? 0) : '—'} />
                    </div>
                    <SettingRows keys={['etl.max_attempts', 'dashboards.auto_publish']} {...{ draft, setDraft, current, errors, saving, saveOne, afterSave, hardLimit, items: settings.data.items }} />
                  </SettingsCard>
                </div>
                <div className="space-y-5 lg:col-span-5">
                  <SettingsCard id="storage" icon="archive" title="Storage & Limits">
                    <SettingRows keys={['etl.quarantine_retention_days', 'uploads.max_file_mb']} {...{ draft, setDraft, current, errors, saving, saveOne, afterSave, hardLimit, items: settings.data.items }} />
                    <div className="flex flex-wrap gap-2 pt-1 font-code-mono text-xs">
                      <span className="rounded-full bg-surface-container-low px-3 py-1 text-on-surface-variant">Max: <strong className="text-on-surface">{fmtInt(settings.data.environment.maxUploadMbHardLimit)} MB</strong></span>
                      <span className="rounded-full bg-surface-container-low px-3 py-1 text-on-surface-variant">Rows/sheet: <strong className="text-on-surface">{fmtInt(settings.data.environment.maxSheetRows)}</strong></span>
                    </div>
                  </SettingsCard>
                  <SettingsCard id="access" icon="admin_panel_settings" title="Workspace & Access">
                    <SettingRows keys={['company.name', 'auth.allow_registration', 'privacy.ai_outside_cambodia']} {...{ draft, setDraft, current, errors, saving, saveOne, afterSave, hardLimit, items: settings.data.items }} />
                    <EnvironmentList env={settings.data.environment} note={settings.data.note} />
                  </SettingsCard>
                </div>
              </div>
            )
          ) : (
            <LogExplorer sp={sp} setParams={setParams} />
          )}
        </div>
      </div>
    </AdminShell>
  );
}

function dirtyFor(key: string, v: string | boolean, current: Record<string, unknown>) {
  const def = SETTING_DEFS.find((d) => d.key === key);
  if (!def) return false;
  const cur = current[key];
  if (def.kind === 'boolean') return Boolean(v) !== Boolean(cur);
  return String(v).trim() !== (cur === undefined || cur === null ? '' : String(cur));
}

function Metric({ label, value, hint, hintCls, primary }: { label: string; value: string; hint: string; hintCls?: string; primary?: boolean }) {
  return (
    <div className="flex flex-col pr-space-md">
      <span className="font-label-sm text-label-sm uppercase tracking-wider text-on-surface-variant">{label}</span>
      <div className="mt-0.5 flex items-baseline gap-1.5">
        <span className={cx('font-code-mono font-metric-display text-metric-display leading-none', primary ? 'text-primary' : 'text-on-surface')}>{value}</span>
        <span className={cx('font-label-sm text-label-sm font-semibold', hintCls)}>{hint}</span>
      </div>
    </div>
  );
}

function SettingsCard({ id, icon, title, subtitle, chip, right, children }: { id: string; icon: string; title: string; subtitle?: string; chip?: string; right?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="relative scroll-mt-20 space-y-4 overflow-hidden rounded-2xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
      <div className="flex items-center justify-between gap-space-sm">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary-fixed text-primary">
            <Icon name={icon} className="text-[22px]" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 id={`${id}-title`} className="text-base font-bold text-on-surface">
                {title}
              </h2>
              {chip && <span className="rounded-full bg-primary-fixed px-2.5 py-0.5 font-code-mono text-xs font-semibold text-on-primary-fixed">{chip}</span>}
            </div>
            {subtitle && <p className="mt-0.5 text-xs text-outline">{subtitle}</p>}
          </div>
        </div>
        {right}
      </div>
      {children}
    </section>
  );
}

function StatTile({ label, icon, value, hint, primary }: { label: string; icon: string; value: string; hint?: string; primary?: boolean }) {
  return (
    <div className="flex flex-col gap-1 rounded-2xl bg-surface-container-low p-3.5">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-outline">{label}</span>
        <Icon name={icon} className={cx('text-[16px]', primary ? 'text-primary' : 'text-outline')} />
      </div>
      <div className={cx('font-code-mono text-xl font-bold', primary ? 'text-primary' : 'text-on-surface')}>{value}</div>
      {hint && <span className="text-[11px] text-outline">{hint}</span>}
    </div>
  );
}

function HealthCard({ q }: { q: UseQueryResult<HealthInfo> }) {
  const h = q.data;
  const queue = h?.queue;
  const qTotal = queue ? (queue.active ?? 0) + (queue.waiting ?? 0) + (queue.delayed ?? 0) + (queue.failed ?? 0) : 0;
  const seg = (n: number) => (qTotal ? `${(n / qTotal) * 100}%` : '0%');
  return (
    <SettingsCard
      id="health"
      icon="dns"
      title="Health"
      right={
        <button type="button" onClick={() => q.refetch()} disabled={q.isFetching} className="inline-flex items-center gap-1.5 rounded-full bg-secondary-container px-3 py-1 text-xs font-bold text-on-secondary-container hover:opacity-90 disabled:opacity-60" aria-label="Refresh health checks">
          <Icon name="refresh" className={cx('text-[15px]', q.isFetching && 'animate-spin')} />
          <span>{h ? relativeTime(h.checkedAt) : 'Sync'}</span>
        </button>
      }
    >
      {q.isLoading ? (
        <Skeleton className="h-40" />
      ) : q.isError || !h ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} title="Health check failed" />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-space-md md:grid-cols-3">
            <HealthTile title="PostgreSQL" icon="database" ok={h.db.ok} value={h.db.ok ? `${fmtInt(h.db.latencyMs)} ms` : 'Unreachable'} detail={h.db.version ?? h.db.error ?? '—'} />
            <HealthTile title="Redis" icon="memory" ok={h.redis.ok} value={h.redis.ok ? `${fmtInt(h.redis.latencyMs)} ms` : 'Unreachable'} detail={h.redis.ok ? 'PING ok · queue broker' : h.redis.error ?? '—'} />
            <HealthTile
              title="ETL Workers"
              icon="precision_manufacturing"
              ok={h.workers.length > 0}
              value={`${h.workers.length} online`}
              detail={h.workers.length ? `last beat ${relativeTime(h.workers.map((w) => w.lastBeat).sort().slice(-1)[0])}` : 'No heartbeat — start apps/worker'}
            />
          </div>
          <div className="space-y-2 rounded-lg bg-surface-container-low p-space-md">
            <div className="flex flex-wrap items-center justify-between gap-2 font-body-sm text-body-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-on-surface">Queue jobs:</span>
                <span className="font-code-mono font-semibold text-primary">{fmtInt(queue?.active ?? 0)} active</span>
                <span className="text-outline-variant">•</span>
                <span className="font-code-mono text-secondary">{fmtInt(queue?.waiting ?? 0)} waiting</span>
                <span className="text-outline-variant">•</span>
                <span className="font-code-mono text-error">{fmtInt(queue?.failed ?? 0)} failed</span>
              </div>
              <span className="font-code-mono font-bold text-on-surface">{fmtInt(queue?.completed ?? 0)} completed</span>
            </div>
            <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-surface-container-high" aria-hidden>
              <div className="h-full bg-primary" style={{ width: seg(queue?.active ?? 0) }} />
              <div className="h-full bg-secondary-fixed-dim" style={{ width: seg((queue?.waiting ?? 0) + (queue?.delayed ?? 0)) }} />
              <div className="h-full bg-error" style={{ width: seg(queue?.failed ?? 0) }} />
            </div>
            <div className="flex items-center justify-between font-label-sm text-label-sm text-on-surface-variant">
              <span>Delayed: {fmtInt(queue?.delayed ?? 0)}</span>
              <span>Paused: {fmtInt(queue?.paused ?? 0)}</span>
              <span className={qTotal ? 'font-semibold text-primary' : 'font-semibold text-secondary'}>{qTotal ? `${fmtInt(qTotal)} not completed` : 'Queue idle'}</span>
            </div>
          </div>
          {h.workers.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-left font-body-sm text-body-sm">
                <caption className="sr-only">Worker heartbeats</caption>
                <thead className="bg-surface-container-low font-label-sm text-label-sm uppercase text-on-surface-variant">
                  <tr>
                    <th scope="col" className="px-2 py-1.5 font-semibold">Host / PID</th>
                    <th scope="col" className="px-2 py-1.5 font-semibold">Concurrency</th>
                    <th scope="col" className="px-2 py-1.5 font-semibold">Active</th>
                    <th scope="col" className="px-2 py-1.5 font-semibold">Processed</th>
                    <th scope="col" className="px-2 py-1.5 font-semibold">Failed</th>
                    <th scope="col" className="px-2 py-1.5 font-semibold">Started</th>
                    <th scope="col" className="px-2 py-1.5 font-semibold">Last beat</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-surface-container font-code-mono">
                  {h.workers.map((w) => (
                    <tr key={w.workerId}>
                      <td className="px-2 py-1.5" title={w.workerId}>
                        {w.host} · {w.pid}
                      </td>
                      <td className="px-2 py-1.5">{w.concurrency}</td>
                      <td className="px-2 py-1.5">{w.active}</td>
                      <td className="px-2 py-1.5 text-secondary">{fmtInt(w.processed)}</td>
                      <td className={cx('px-2 py-1.5', w.failed && 'text-error')}>{fmtInt(w.failed)}</td>
                      <td className="px-2 py-1.5">{relativeTime(w.startedAt)}</td>
                      <td className="px-2 py-1.5">{relativeTime(w.lastBeat)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-space-sm px-space-xs font-body-sm text-body-sm text-on-surface-variant">
            <span className="flex items-center gap-1.5">
              <Icon name="verified_user" className="text-[16px] text-secondary" />
              Connection strings and credentials are never returned by the API.
            </span>
            <UnavailableButton reason="TLS certificates and database credentials are managed outside the application; rotation is not available from the console.">
              Rotate SSL Certificate
            </UnavailableButton>
          </div>
        </>
      )}
    </SettingsCard>
  );
}

function HealthTile({ title, icon, ok, value, detail }: { title: string; icon: string; ok: boolean; value: string; detail: string }) {
  return (
    <div className={cx('space-y-1 rounded-lg p-space-md', ok ? 'bg-surface-container-low' : 'bg-error-container/60')}>
      <div className="flex items-center justify-between">
        <span className="flex items-center gap-1.5 font-label-md text-label-md text-on-surface">
          <Icon name={icon} className={cx('text-[16px]', ok ? 'text-primary' : 'text-error')} />
          {title}
        </span>
        <span className={cx('flex items-center gap-1 font-label-sm text-label-sm font-bold', ok ? 'text-secondary' : 'text-error')}>
          <span className={cx('h-2 w-2 rounded-full', ok ? 'bg-secondary' : 'bg-error')} />
          {ok ? 'OK' : 'DOWN'}
        </span>
      </div>
      <div className="font-code-mono font-headline-sm text-headline-sm text-on-surface">{value}</div>
      <div className="truncate font-code-mono text-label-sm text-on-surface-variant" title={detail}>
        {detail}
      </div>
    </div>
  );
}

function SettingRows({
  keys,
  draft,
  setDraft,
  current,
  errors,
  saving,
  saveOne,
  afterSave,
  hardLimit,
  items,
}: {
  keys: string[];
  draft: Record<string, string | boolean>;
  setDraft: Dispatch<SetStateAction<Record<string, string | boolean>>>;
  current: Record<string, unknown>;
  errors: Record<string, string | null>;
  saving: Set<string>;
  saveOne: (def: SettingDef) => Promise<boolean>;
  afterSave: () => unknown;
  hardLimit: number;
  items: SettingsResponse['items'];
}) {
  return (
    <div className="space-y-space-md">
      {keys.map((k) => {
        const def = SETTING_DEFS.find((d) => d.key === k)!;
        const item = items.find((i) => i.key === k);
        const v = draft[k];
        const dirty = v !== undefined && dirtyFor(k, v, current);
        const err = errors[k];
        const id = `setting-${k.replace(/\./g, '-')}`;
        const isSaving = saving.has(k);
        const max = def.key === 'uploads.max_file_mb' ? hardLimit : def.max;
        const onSave = async () => {
          if (await saveOne(def)) await afterSave();
        };
        return (
          <div key={k} className={cx('rounded-lg p-space-md', dirty ? 'bg-primary-fixed/40' : 'bg-surface-container-low')}>
            <div className="flex flex-col gap-space-md md:flex-row md:items-center md:justify-between">
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <label htmlFor={id} className="font-headline-sm text-[14px] font-semibold text-on-surface">
                    {def.label}
                  </label>
                  <code className="font-code-mono text-[10px] text-outline">{k}</code>
                  {dirty && <span className="font-code-mono text-label-sm font-bold text-primary">Modified (Old: {String(current[k] ?? '—')})</span>}
                </div>
                <div className="font-body-sm text-body-sm text-on-surface-variant">{item?.description ?? def.help}</div>
                {item?.updatedAt && <div className="font-code-mono text-[11px] text-outline">Last updated {fmtDateTime(item.updatedAt)}</div>}
              </div>
              <div className="flex shrink-0 items-center gap-space-sm">
                {def.kind === 'boolean' ? (
                  <button
                    id={id}
                    type="button"
                    role="switch"
                    aria-checked={Boolean(v)}
                    onClick={() => setDraft((d) => ({ ...d, [k]: !d[k] }))}
                    className={cx('flex h-6 w-12 cursor-pointer items-center rounded-full p-0.5 shadow-inner transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40', v ? 'justify-end bg-primary' : 'justify-start bg-outline-variant')}
                  >
                    <span className="h-5 w-5 rounded-full bg-on-primary shadow-md" />
                    <span className="sr-only">{v ? 'On' : 'Off'}</span>
                  </button>
                ) : (
                  <div className="relative">
                    <input
                      id={id}
                      type={def.kind === 'text' ? 'text' : 'number'}
                      inputMode={def.kind === 'text' ? 'text' : 'numeric'}
                      maxLength={def.kind === 'text' ? def.max : undefined}
                      min={def.min}
                      max={max}
                      step={1}
                      value={String(v ?? '')}
                      onChange={(e) => setDraft((d) => ({ ...d, [k]: e.target.value }))}
                      onKeyDown={(e) => e.key === 'Enter' && dirty && !err && onSave()}
                      aria-invalid={!!err}
                      aria-describedby={err ? `${id}-err` : undefined}
                      className={cx(def.kind === 'text' ? 'h-9 w-56 rounded-lg bg-surface-container-lowest px-3 text-left font-body-md' : 'h-9 w-32 rounded-lg bg-surface-container-lowest pl-3 pr-12 text-right font-code-mono', 'text-body-md font-semibold text-on-surface shadow-sm focus:outline-none focus:ring-2', err ? 'ring-2 ring-error focus:ring-error' : 'focus:ring-primary/30')}
                    />
                    <span className="pointer-events-none absolute right-3 top-2 font-code-mono font-label-sm text-label-sm text-outline">{def.unit}</span>
                  </div>
                )}
                <button
                  type="button"
                  disabled={!dirty || !!err || isSaving}
                  onClick={onSave}
                  className="inline-flex h-8 items-center gap-1 rounded-lg bg-primary px-3 font-body-sm text-body-sm font-semibold text-on-primary shadow-sm hover:bg-primary-container disabled:cursor-not-allowed disabled:opacity-40"
                  aria-label={`Save ${def.label}`}
                >
                  {isSaving ? <Spinner className="text-[14px] text-on-primary" /> : <Icon name="save" className="text-[16px]" />}
                  Save
                </button>
                {dirty && (
                  <button
                    type="button"
                    onClick={() => setDraft((d) => ({ ...d, [k]: def.kind === 'boolean' ? Boolean(current[k]) : String(current[k] ?? '') }))}
                    className="rounded-lg p-1 text-on-surface-variant hover:bg-surface-container"
                    aria-label={`Revert ${def.label}`}
                    title="Revert"
                  >
                    <Icon name="undo" className="text-[18px]" />
                  </button>
                )}
              </div>
            </div>
            {def.kind === 'number' && (
              <p id={`${id}-err`} className={cx('mt-1 font-body-sm text-body-sm', err ? 'text-error' : 'text-outline')}>
                {err ?? `Allowed range: ${def.min}–${fmtInt(max)} ${def.unit}`}
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}

function EnvironmentList({ env, note }: { env: SettingsResponse['environment']; note: string }) {
  const rows: [string, ReactNode][] = [
    ['NODE_ENV', env.nodeEnv],
    ['Queue name', env.queueName],
    ['Session TTL', `${env.sessionTtlHours} h`],
    ['Secure cookies', env.cookieSecure ? 'enabled' : 'disabled'],
    ['Allowed origins', env.allowedOrigins.join(', ') || '—'],
    ['AI provider', env.aiProvider === 'none' ? 'none (rule-based only)' : env.aiProvider],
    ['Migration sandbox', env.migrationSandboxConfigured ? 'configured' : 'not configured'],
    ['Read-only reader role', env.readerRoleConfigured ? 'configured' : 'not configured'],
  ];
  return (
    <div className="space-y-space-sm">
      <div className="flex items-center justify-between">
        <span className="font-headline-sm text-[13px] font-semibold text-on-surface">Runtime environment (read-only)</span>
        <Icon name="hub" className="text-[20px] text-outline" />
      </div>
      <dl className="space-y-space-sm font-body-sm text-body-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="flex items-center justify-between gap-space-sm rounded bg-surface-container-low px-space-sm py-1">
            <dt className="text-on-surface-variant">{k}</dt>
            <dd className="truncate text-right font-code-mono font-semibold text-on-surface" title={typeof v === 'string' ? v : undefined}>
              {v}
            </dd>
          </div>
        ))}
      </dl>
      <p className="flex items-start gap-1.5 font-body-sm text-body-sm text-on-surface-variant">
        <Icon name="lock" className="text-[16px] text-secondary" />
        {note}
      </p>
    </div>
  );
}

// ───────────────────────── Log explorer ─────────────────────────

const LEVELS = [
  { key: 'error', label: 'Error', cls: 'bg-error/20 text-error-container hover:bg-error/30 font-bold', dot: 'bg-error' },
  { key: 'warn', label: 'Warning', cls: 'bg-secondary-fixed/10 text-secondary-fixed hover:bg-secondary-fixed/20 font-bold', dot: 'bg-secondary-fixed' },
  { key: 'info', label: 'Info', cls: 'bg-primary-fixed/20 text-primary-fixed hover:bg-primary-fixed/30 font-medium', dot: 'bg-primary-fixed' },
  { key: 'debug', label: 'Debug', cls: 'bg-on-background/40 text-tertiary-fixed-dim hover:bg-on-background/70 font-medium', dot: 'bg-tertiary-fixed-dim' },
];

const BADGE: Record<string, string> = {
  error: 'bg-error text-on-error',
  warn: 'bg-secondary-container text-on-secondary-container',
  info: 'bg-primary-container text-on-primary',
  debug: 'bg-tertiary-container text-tertiary-fixed',
  audit: 'bg-tertiary text-on-tertiary',
};

function stamp(d: string) {
  const t = new Date(d);
  return `${t.toLocaleDateString('en-CA', { month: '2-digit', day: '2-digit' })} ${t.toLocaleTimeString('en-GB', { hour12: false })}.${String(t.getMilliseconds()).padStart(3, '0')}`;
}

function LogExplorer({ sp, setParams }: { sp: URLSearchParams; setParams: (p: Record<string, string | null>) => void }) {
  const source = sp.get('source') === 'audit' ? 'audit' : 'etl';
  const level = sp.get('level') ?? '';
  const qParam = sp.get('q') ?? '';
  const page = Math.max(1, Number(sp.get('page') ?? 1) || 1);
  const [search, setSearch] = useState(qParam);
  const [live, setLive] = useState(true);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  useEffect(() => setSearch(qParam), [qParam]);
  useEffect(() => {
    if (search === qParam) return;
    const t = setTimeout(() => setParams({ q: search || null, page: null }), 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  const logs = useQuery({
    queryKey: ['admin', 'logs', source, level, qParam, page],
    queryFn: () => api<LogsResponse<EtlLog | AuditEntry>>('/admin/logs', { query: { source, level: source === 'etl' ? level : undefined, q: qParam, page, pageSize: LOG_PAGE_SIZE } }),
    refetchInterval: live && page === 1 ? 5000 : false,
    placeholderData: (p) => p,
  });
  const levels = logs.data?.levels ?? [];
  const levelCount = (k: string) => levels.find((l) => l.level === k)?._count ?? 0;
  const allCount = levels.reduce((a, l) => a + l._count, 0);
  const items = logs.data?.items ?? [];

  const toggle = (k: string) =>
    setExpanded((s) => {
      const n = new Set(s);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });

  const download = () => {
    const lines = items.map((it) =>
      source === 'etl'
        ? (() => {
            const l = it as EtlLog;
            return `[${l.createdAt}] ${l.level.toUpperCase().padEnd(5)} [${l.stage ?? '-'}] job=${l.jobId} ${l.message}${l.context ? ` ${JSON.stringify(l.context)}` : ''}`;
          })()
        : (() => {
            const a = it as AuditEntry;
            return `[${a.createdAt}] AUDIT [${a.entityType}] actor=${a.actor?.email ?? 'system'} ${a.action} ${a.entityId ?? ''} ip=${a.ip ?? '-'}${a.details ? ` ${JSON.stringify(a.details)}` : ''}`;
          })(),
    );
    downloadText(`${source}-logs-page${page}.log`, lines.join('\n') || '# no log lines');
  };

  return (
    <section aria-label="Log explorer" className="flex w-full flex-col overflow-hidden rounded-xl bg-inverse-surface text-inverse-on-surface shadow-xl">
      <div className="space-y-space-md border-b border-surface-container-highest/10 bg-inverse-surface px-space-xl py-space-lg">
        <div className="flex flex-col justify-between gap-space-md xl:flex-row xl:items-center">
          <div className="flex flex-wrap items-center gap-space-md">
            <div className="flex items-center gap-2" aria-hidden>
              <div className="h-3 w-3 rounded-full bg-error" />
              <div className="h-3 w-3 rounded-full bg-secondary-fixed" />
              <div className="h-3 w-3 rounded-full bg-secondary" />
            </div>
            <div className="h-4 w-px bg-surface-container-highest/20" />
            <div className="flex items-center gap-2">
              <Icon name="terminal" className="text-[20px] text-secondary-fixed" />
              <h2 className="font-mono font-headline-sm text-headline-sm tracking-tight text-surface-bright">System &amp; Security Audit Stream</h2>
            </div>
            <div className="flex items-center gap-1.5 rounded-full bg-on-background/40 px-2.5 py-0.5 font-code-mono text-label-sm font-semibold text-secondary-fixed">
              <span className={cx('h-2 w-2 rounded-full', live && page === 1 ? 'animate-ping bg-secondary-fixed' : 'bg-outline-variant')} />
              <span>{live && page === 1 ? 'Polling every 5s' : 'Paused'}</span>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-space-sm">
            <div className="flex items-center rounded-lg bg-on-background/40 p-0.5 font-code-mono text-label-sm" role="group" aria-label="Time window">
              {['1h', '6h', '24h'].map((t) => (
                <button key={t} type="button" disabled title="Time-window filtering is not supported by the logs API; results are newest-first with pagination." className="cursor-not-allowed rounded px-2.5 py-1 text-tertiary-fixed-dim/60">
                  {t}
                </button>
              ))}
            </div>
            <button type="button" aria-pressed={live} onClick={() => setLive((v) => !v)} className="flex items-center gap-1.5 rounded-lg bg-on-background/50 px-3 py-1.5 font-code-mono text-label-sm text-surface-bright transition-colors hover:bg-on-background">
              <Icon name={live ? 'pause_circle' : 'play_circle'} className="text-[16px] text-secondary-fixed" />
              <span>Auto-refresh: {live ? 'ON' : 'OFF'}</span>
            </button>
            <button type="button" onClick={download} disabled={items.length === 0} className="flex items-center gap-1.5 rounded-lg bg-on-background/50 px-3 py-1.5 font-code-mono text-label-sm text-surface-bright transition-colors hover:bg-on-background disabled:opacity-50">
              <Icon name="file_download" className="text-[16px]" />
              <span>Download (.log)</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setExpanded(new Set());
                setParams({ level: null, q: null, page: null });
              }}
              className="rounded-lg bg-on-background/50 px-2 py-1.5 font-code-mono text-label-sm text-tertiary-fixed-dim transition-colors hover:bg-on-background hover:text-surface-bright"
              title="Reset filters"
              aria-label="Reset filters"
            >
              <Icon name="delete_sweep" className="text-[16px]" />
            </button>
          </div>
        </div>
        <div className="flex flex-col items-center gap-space-md pt-space-xs lg:flex-row">
          <div className="relative w-full flex-1">
            <Icon name="search" className="absolute left-3 top-2 text-[18px] text-outline-variant" />
            <label htmlFor="log-search" className="sr-only">
              Search logs
            </label>
            <input
              id="log-search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-9 w-full rounded-lg bg-on-background/60 pl-9 pr-4 font-code-mono text-body-sm text-surface-bright placeholder:text-outline-variant/60 focus:outline-none focus:ring-1 focus:ring-primary-container"
              placeholder={source === 'etl' ? 'Search ETL log messages…' : 'Search audit actions or entity types…'}
              type="text"
            />
          </div>
          <div className="flex w-full items-center gap-1.5 overflow-x-auto lg:w-auto" role="group" aria-label="Severity filter">
            {source === 'etl' ? (
              <>
                <button type="button" aria-pressed={!level} onClick={() => setParams({ level: null, page: null })} className={cx('whitespace-nowrap rounded px-2.5 py-1 font-code-mono text-label-sm font-medium text-surface-bright hover:bg-on-background/70', !level ? 'bg-on-background/80 ring-1 ring-surface-bright/40' : 'bg-on-background/40')}>
                  All ({fmtInt(allCount)})
                </button>
                {LEVELS.filter((l) => l.key !== 'debug' || levelCount('debug') > 0).map((l) => (
                  <button
                    key={l.key}
                    type="button"
                    aria-pressed={level === l.key}
                    onClick={() => setParams({ level: level === l.key ? null : l.key, page: null })}
                    className={cx('flex items-center gap-1 whitespace-nowrap rounded px-2.5 py-1 font-code-mono text-label-sm', l.cls, level === l.key && 'ring-1 ring-surface-bright/50')}
                  >
                    <span className={cx('h-1.5 w-1.5 rounded-full', l.dot)} />
                    {l.label} ({fmtInt(levelCount(l.key))})
                  </button>
                ))}
              </>
            ) : (
              <span className="whitespace-nowrap font-code-mono text-label-sm text-tertiary-fixed-dim">Audit events have no severity levels</span>
            )}
          </div>
          <div className="w-full lg:w-48">
            <label htmlFor="log-source" className="sr-only">
              Log source
            </label>
            <select
              id="log-source"
              value={source}
              onChange={(e) => setParams({ source: e.target.value === 'audit' ? 'audit' : null, level: null, page: null })}
              className="h-9 w-full rounded-lg bg-on-background/60 px-3 font-code-mono text-body-sm text-surface-bright focus:outline-none focus:ring-1 focus:ring-primary-container"
            >
              <option value="etl">ETL Worker Logs</option>
              <option value="audit">Audit Logs (IAM & actions)</option>
            </select>
          </div>
        </div>
      </div>
      <div className="max-h-[560px] divide-y divide-surface-container-highest/5 overflow-auto bg-on-background/20 font-code-mono text-code-mono" aria-busy={logs.isFetching}>
        {logs.isLoading ? (
          <div className="px-space-xl py-space-lg text-tertiary-fixed-dim">Loading logs…</div>
        ) : logs.isError ? (
          <div className="px-space-xl py-space-lg text-error-container">
            Failed to load logs: {errorMessage(logs.error)}{' '}
            <button type="button" className="underline" onClick={() => logs.refetch()}>
              retry
            </button>
          </div>
        ) : items.length === 0 ? (
          <div className="px-space-xl py-space-lg text-tertiary-fixed-dim">No log entries match the current filters.</div>
        ) : source === 'etl' ? (
          (items as EtlLog[]).map((l) => {
            const k = `e${l.id}`;
            const open = expanded.has(k);
            const isErr = l.level === 'error';
            return (
              <div key={k} className={cx('flex flex-col gap-2 px-space-xl py-2.5 transition-colors', isErr ? 'bg-error/10 hover:bg-error/15' : l.level === 'warn' ? 'bg-secondary/5 hover:bg-on-background/50' : 'hover:bg-on-background/50')}>
                <div className="flex w-full items-start gap-space-md">
                  <span className={cx('select-none whitespace-nowrap pt-0.5 text-label-sm', isErr ? 'text-error-container' : 'text-outline-variant')}>{stamp(l.createdAt)}</span>
                  <span className={cx('select-none rounded px-1.5 text-[10px] font-bold uppercase tracking-wider', BADGE[l.level] ?? BADGE.info)}>{l.level}</span>
                  <span className={cx('whitespace-nowrap font-semibold', isErr ? 'text-error-container' : 'text-tertiary-fixed')}>[{l.stage ?? 'job'}]</span>
                  <Link to={`/admin/pipelines/${l.jobId}`} className="whitespace-nowrap font-medium text-surface-variant underline-offset-2 hover:underline" title={`Open job ${l.jobId}`}>
                    {l.job?.dataset?.name ?? `job ${shortId(l.jobId)}`}
                  </Link>
                  <div className={cx('min-w-0 flex-1 break-words text-surface-bright', isErr && 'font-semibold')}>{l.message}</div>
                  {l.context != null && (
                    <button type="button" onClick={() => toggle(k)} aria-expanded={open} className="flex items-center text-label-sm text-outline-variant hover:text-surface-bright" title="Inspect JSON context">
                      {open ? <Icon name="expand_less" className="text-[18px]" /> : 'JSON'}
                    </button>
                  )}
                </div>
                {open && <JsonPanel title={`Context · log #${l.id} · job ${shortId(l.jobId)}`} value={l.context} />}
              </div>
            );
          })
        ) : (
          (items as AuditEntry[]).map((a) => {
            const k = `a${a.id}`;
            const open = expanded.has(k);
            return (
              <div key={k} className="flex flex-col gap-2 px-space-xl py-2.5 transition-colors hover:bg-on-background/50">
                <div className="flex w-full items-start gap-space-md">
                  <span className="select-none whitespace-nowrap pt-0.5 text-label-sm text-outline-variant">{stamp(a.createdAt)}</span>
                  <span className={cx('select-none rounded px-1.5 text-[10px] font-bold uppercase tracking-wider', BADGE.audit)}>AUDIT</span>
                  <span className="whitespace-nowrap font-semibold text-tertiary-fixed">[{a.entityType}]</span>
                  <span className="whitespace-nowrap font-medium text-surface-variant">{a.actor?.name ?? 'system'}</span>
                  <div className="min-w-0 flex-1 break-words text-surface-bright">
                    <span className="font-bold text-secondary-fixed">{a.action}</span>
                    {a.entityId &&
                      (a.entityType === 'etl_job' ? (
                        <>
                          {' '}
                          on{' '}
                          <Link to={`/admin/pipelines/${a.entityId}`} className="text-surface-variant underline">
                            job {shortId(a.entityId)}
                          </Link>
                        </>
                      ) : (
                        <span className="text-surface-variant"> on {a.entityType} {shortId(a.entityId)}</span>
                      ))}
                    {a.actor?.email && <span className="text-tertiary-fixed-dim"> · {a.actor.email}</span>}
                    {a.ip && (
                      <>
                        {' '}
                        (IP: <span className="text-tertiary-fixed">{a.ip}</span>)
                      </>
                    )}
                  </div>
                  {a.details != null && (
                    <button type="button" onClick={() => toggle(k)} aria-expanded={open} className="flex items-center text-label-sm text-outline-variant hover:text-surface-bright" title="Inspect JSON details">
                      {open ? <Icon name="expand_less" className="text-[18px]" /> : 'JSON'}
                    </button>
                  )}
                </div>
                {open && <JsonPanel title={`Details · audit #${a.id}`} value={a.details} />}
              </div>
            );
          })
        )}
      </div>
      <div className="flex flex-col gap-space-sm bg-on-background/40 px-space-xl py-space-sm font-code-mono text-label-sm text-tertiary-fixed-dim md:flex-row md:items-center md:justify-between">
        <div className="flex flex-wrap items-center gap-space-md">
          <span className="flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-secondary-fixed" />
            Source: <strong className="text-surface-bright">{source === 'etl' ? 'app.etl_job_logs' : 'app.audit_logs'}</strong>
          </span>
          <span className="text-outline-variant">•</span>
          <span>
            Displaying {fmtInt(items.length)} of {fmtInt(logs.data?.total ?? 0)} events
          </span>
        </div>
        <div className="[&_button]:text-tertiary-fixed-dim [&_button:hover]:bg-on-background/60 [&_span]:text-tertiary-fixed-dim">
          <Pagination page={page} pageSize={logs.data?.pageSize ?? LOG_PAGE_SIZE} total={logs.data?.total ?? 0} onPage={(p) => setParams({ page: p > 1 ? String(p) : null })} label="events" />
        </div>
      </div>
    </section>
  );
}

function JsonPanel({ title, value }: { title: string; value: unknown }) {
  const text = JSON.stringify(value, null, 2);
  return (
    <div className="ml-0 space-y-1 rounded-lg border border-outline-variant/10 bg-inverse-surface/90 p-space-md font-code-mono text-label-sm text-surface-bright shadow-inner md:ml-16 md:mr-4">
      <div className="flex items-center justify-between border-b border-surface-container-highest/10 pb-1 text-outline-variant">
        <span className="text-[10px] font-bold uppercase tracking-wider">{title}</span>
        <button
          type="button"
          className="text-secondary-fixed hover:underline"
          onClick={() =>
            navigator.clipboard
              .writeText(text)
              .then(() => toast.success('JSON copied'))
              .catch(() => toast.error('Clipboard not available'))
          }
        >
          Copy JSON
        </button>
      </div>
      <pre className="overflow-x-auto whitespace-pre-wrap break-words pt-1 leading-relaxed text-tertiary-fixed-dim">{text}</pre>
    </div>
  );
}
