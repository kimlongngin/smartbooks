import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ReactFlowProvider } from '@xyflow/react';
import { AdminShell } from '@/components/shells';
import { AdminHero } from '@/components/AdminHero';
import { ErrorState, Icon, PageLoader } from '@/components/ui';
import { api } from '@/lib/api';
import { cx, fmtBytes } from '@/lib/format';
import { toast } from '@/stores';
import { SchemaWorkbench, diagramKeys } from './SchemaPage/ErDiagram';
import { DdlConsole, SchemaTree, TableInspector } from './SchemaPage/Inspector';
import { CaptureSnapshotModal, SnapshotsPanel } from './SchemaPage/Snapshots';
import { ALL_SCHEMAS, tableKey, type SchemaResponse, type ViewMode } from './SchemaPage/types';

interface AdminHealth {
  db: { ok: boolean; latencyMs: number | null; version?: string };
  redis: { ok: boolean };
  workers: unknown[];
  queue: Record<string, number> | null;
}

const MODES: { id: ViewMode; icon: string; label: string }[] = [
  { id: '3nf', icon: 'schema', label: 'Normalized 3NF' },
  { id: 'reporting', icon: 'stars', label: 'Reporting model' },
  { id: 'all', icon: 'select_all', label: 'All' },
];

function downloadJson(name: string, value: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function SchemaPage() {
  const [schemas, setSchemas] = useState<string[]>(['sales', 'ds']);
  const [mode, setMode] = useState<ViewMode>('3nf');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [focusNonce, setFocusNonce] = useState(0);
  const [captureOpen, setCaptureOpen] = useState(false);
  const [snapA, setSnapA] = useState<string | null>(null);

  const q = useQuery({
    queryKey: ['admin', 'schema', schemas.join(',')],
    queryFn: () => api<SchemaResponse>('/admin/schema', { query: { schemas: schemas.join(',') } }),
    placeholderData: (prev) => prev,
  });
  const health = useQuery({
    queryKey: ['admin', 'health'],
    queryFn: () => api<AdminHealth>('/admin/health'),
    refetchInterval: 15000,
  });
  const data = q.data;

  const byKey = useMemo(() => new Map((data?.tables ?? []).map((t) => [tableKey(t), t])), [data]);

  // Default / stale selection → the main fact table of the current model.
  useEffect(() => {
    if (!data) return;
    if (selectedKey && byKey.has(selectedKey)) return;
    const keys = diagramKeys(data, mode);
    const pick = keys.includes('sales.sale') ? 'sales.sale' : keys[0] ?? (data.tables[0] ? tableKey(data.tables[0]) : null);
    setSelectedKey(pick);
  }, [data, byKey, selectedKey, mode]);

  const select = useCallback((k: string) => {
    setSelectedKey(k);
    setFocusNonce((n) => n + 1);
  }, []);

  const toggleSchema = (s: string) =>
    setSchemas((cur) => {
      if (cur.includes(s)) return cur.length === 1 ? cur : cur.filter((x) => x !== s);
      return ALL_SCHEMAS.filter((x) => x === s || cur.includes(x));
    });

  const stats = useMemo(() => {
    const ts = data?.tables ?? [];
    return {
      tables: ts.filter((t) => t.kind === 'table').length,
      views: ts.filter((t) => t.kind !== 'table').length,
      indexes: ts.reduce((s, t) => s + t.indexes.length, 0),
      size: ts.reduce((s, t) => s + (t.sizeBytes || 0), 0),
    };
  }, [data]);

  const selected = selectedKey ? byKey.get(selectedKey) ?? null : null;
  const dbOk = health.data?.db.ok;
  const modeLabel = MODES.find((m) => m.id === mode)!.label;

  return (
    <AdminShell section="DB Schema">
      <div className="flex w-full flex-col gap-6 p-space-lg lg:p-space-xl">
        <AdminHero
          icon="database"
          title="Database Schema"
          badge={
            <span className={cx('inline-flex items-center gap-1.5 rounded-full px-3 py-0.5 text-xs font-semibold', dbOk ? 'bg-emerald-500/20 text-emerald-200' : 'bg-rose-500/20 text-rose-200')}>
              <span className={cx('h-2 w-2 rounded-full', dbOk ? 'bg-emerald-400' : 'bg-rose-400')} />
              {dbOk ? `${health.data?.db.latencyMs ?? '—'}ms` : 'Down'}
            </span>
          }
          actions={
            <>
              <div className="flex items-center gap-1 rounded-full bg-white/10 p-1" role="group" aria-label="Schemas">
                {ALL_SCHEMAS.map((s) => {
                  const on = schemas.includes(s);
                  return (
                    <button
                      key={s}
                      type="button"
                      aria-pressed={on}
                      onClick={() => toggleSchema(s)}
                      className={cx('rounded-full px-2.5 py-1 font-code-mono text-xs font-semibold transition-colors', on ? 'bg-white text-[#141b2d]' : 'text-white/75 hover:text-white')}
                    >
                      {s}
                    </button>
                  );
                })}
              </div>
              <div className="flex items-center gap-1 rounded-full bg-white/10 p-1" role="group" aria-label="Diagram model">
                {MODES.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    aria-pressed={mode === m.id}
                    onClick={() => setMode(m.id)}
                    className={cx('inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold transition-colors', mode === m.id ? 'bg-primary text-white' : 'text-white/75 hover:text-white')}
                  >
                    <Icon name={m.icon} className="text-[15px]" />
                    {m.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                disabled={!data}
                onClick={() => {
                  if (!data) return;
                  downloadJson(`schema-erd-${schemas.join('-')}-${new Date().toISOString().slice(0, 10)}.json`, { exportedAt: new Date().toISOString(), schemas, tables: data.tables, dependencies: data.dependencies, models: data.models });
                  toast.success('ERD JSON exported');
                }}
                className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white/15 px-3.5 text-xs font-semibold text-white hover:bg-white/25 disabled:opacity-40"
              >
                <Icon name="download" className="text-[17px]" /> ERD
              </button>
              <Link to="/admin/schema-migrations" className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white/15 px-3.5 text-xs font-semibold text-white hover:bg-white/25">
                <Icon name="difference" className="text-[17px]" /> Migrations
              </Link>
              <button
                type="button"
                onClick={() => setCaptureOpen(true)}
                className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white px-4 text-xs font-bold text-[#141b2d] shadow-sm hover:opacity-95"
              >
                <Icon name="photo_camera" className="text-[17px]" /> Snapshot
              </button>
            </>
          }
          stats={[
            { icon: 'table_chart', label: 'Tables', value: stats.tables, color: 'bg-sky-500/20 text-sky-300' },
            { icon: 'view_timeline', label: 'Views', value: stats.views, color: 'bg-emerald-500/20 text-emerald-300' },
            { icon: 'key', label: 'Indexes', value: stats.indexes, color: 'bg-amber-500/20 text-amber-300' },
            { icon: 'storage', label: 'Size', value: fmtBytes(stats.size), color: 'bg-indigo-400/20 text-indigo-200' },
          ]}
        />

        <div className="space-y-space-lg">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-dashed border-primary/25 bg-primary-fixed/20 px-4 py-2.5 text-xs font-semibold text-primary">
            <span className="inline-flex items-center gap-2">
              <Icon name="shield_lock" className="text-[18px]" /> Read-only <code className="font-code-mono">pg_catalog</code>
            </span>
            <Link to="/admin/schema-migrations" className="inline-flex items-center gap-1 rounded-full bg-primary px-3 py-1 text-xs font-semibold text-on-primary hover:bg-primary-container">
              <Icon name="difference" className="text-[15px]" /> Migrations
            </Link>
          </div>

          {q.isLoading ? (
            <PageLoader label="Introspecting database catalog…" />
          ) : q.isError || !data ? (
            <ErrorState error={q.error} onRetry={() => void q.refetch()} title="Could not load the database schema" />
          ) : (
            <>
              <ReactFlowProvider>
                <SchemaWorkbench
                  data={data}
                  mode={mode}
                  selectedKey={selectedKey}
                  focusNonce={focusNonce}
                  onSelect={setSelectedKey}
                  activeLabel={`${modeLabel}${q.isFetching ? ' (refreshing…)' : ''}`}
                  tree={<SchemaTree data={data} selectedKey={selectedKey} onSelect={select} />}
                  mobileSelect={
                    <select
                      aria-label="Select table"
                      value={selectedKey ?? ''}
                      onChange={(e) => select(e.target.value)}
                      className="h-8 max-w-[180px] rounded-lg border-none bg-surface-container-lowest px-2 font-code-mono text-[11px] text-on-surface shadow-sm focus:outline-none focus:ring-1 focus:ring-primary"
                    >
                      {data.tables.map((t) => (
                        <option key={tableKey(t)} value={tableKey(t)}>
                          {tableKey(t)}
                        </option>
                      ))}
                    </select>
                  }
                />
              </ReactFlowProvider>

              {selected ? (
                <div className="grid grid-cols-1 gap-space-lg xl:grid-cols-12">
                  <TableInspector key={selectedKey!} data={data} table={selected} onSelect={select} />
                  <DdlConsole table={selected} workers={health.data ? health.data.workers.length : null} />
                </div>
              ) : (
                <div className="rounded-xl bg-surface-container-lowest p-space-xl text-center font-body-sm text-body-sm text-on-surface-variant shadow-sm">Select a table or view to inspect its columns, keys and definition.</div>
              )}
            </>
          )}

          <SnapshotsPanel selectedA={snapA} setSelectedA={setSnapA} onCapture={() => setCaptureOpen(true)} />
        </div>
      </div>
      <CaptureSnapshotModal open={captureOpen} onClose={() => setCaptureOpen(false)} schemas={schemas} onCaptured={(id) => setSnapA(id)} />
    </AdminShell>
  );
}
