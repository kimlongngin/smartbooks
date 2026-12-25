import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ReactFlow, Background, Controls, MarkerType, type Edge, type Node } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { AdminShell } from '@/components/shells';
import { Button, EmptyState, ErrorState, Icon, NotAvailableNote, Skeleton, StatusPill, UnavailableButton } from '@/components/ui';
import { api, downloadUrl, errorMessage } from '@/lib/api';
import { cx, fmtDateTime, relativeTime } from '@/lib/format';
import { toast } from '@/stores';

interface Check {
  id: string;
  objectType: string;
  objectName: string;
  impact: 'BREAKING' | 'WARNING' | 'SAFE';
  detail: string;
}
interface Change {
  statement: string;
  action: string;
  object: string | null;
  column?: string;
  detail?: string;
}
interface Analysis {
  analyzedAt: string;
  statements: number;
  changes: Change[];
  summary: { breaking: number; warnings: number; safe: number; affectedViews: string[]; affectedWidgets: { widgetId: string; title: string; dashboardId: string; dashboard: string; refs: string[] }[]; affectedDashboards: number };
  method: string;
  dryRun: string;
}
interface Proposal {
  id: string;
  proposalType: string;
  title: string;
  description: string | null;
  sqlText: string | null;
  status: string;
  analysis: Analysis | null;
  createdAt: string;
  reviewedAt: string | null;
  reviewNote: string | null;
  dependencyChecks?: Check[];
  baseSnapshot?: { id: string; label: string; createdAt: string } | null;
  _count?: { dependencyChecks: number };
}

const PRESETS = [
  { title: 'Rename sales.sale.total_sales → revenue', sql: 'ALTER TABLE sales.sale RENAME COLUMN total_sales TO revenue;' },
  { title: 'Add nullable discount column', sql: 'ALTER TABLE sales.sale ADD COLUMN discount_pct NUMERIC(6,4);' },
  { title: 'Drop retailer source id', sql: 'ALTER TABLE sales.sale DROP COLUMN source_retailer_id;' },
  { title: 'Change units_sold to BIGINT', sql: 'ALTER TABLE sales.sale ALTER COLUMN units_sold TYPE BIGINT;' },
  { title: 'Blocking index on brand', sql: 'CREATE INDEX idx_sale_brand ON sales.sale (brand_id);' },
];

const IMPACT_COLOR = { BREAKING: '#ba1a1a', WARNING: '#F59E0B', SAFE: '#006a61' } as const;

function ImpactGraph({ p }: { p: Proposal }) {
  const { nodes, edges } = useMemo(() => {
    const a = p.analysis;
    const nodes: Node[] = [];
    const edges: Edge[] = [];
    if (!a) return { nodes, edges };
    const checks = p.dependencyChecks ?? [];
    const impactOf = (name: string) => checks.find((c) => c.objectName === name)?.impact ?? 'SAFE';
    const style = (impact: keyof typeof IMPACT_COLOR, bg = '#fff') => ({ border: `2px solid ${IMPACT_COLOR[impact]}`, borderRadius: 8, background: bg, fontSize: 11, padding: 6, width: 220 });
    const targets = [...new Set(a.changes.filter((c) => c.object).map((c) => (c.column ? `${c.object}.${c.column}` : c.object!)))];
    targets.forEach((t, i) => nodes.push({ id: `t:${t}`, position: { x: 0, y: i * 90 }, data: { label: `✎ ${t}` }, style: style(impactOf(t), '#eff4ff') }));
    a.summary.affectedViews.forEach((v, i) => {
      nodes.push({ id: `v:${v}`, position: { x: 300, y: i * 90 }, data: { label: `▦ ${v}` }, style: style(impactOf(v)) });
      targets.forEach((t) => edges.push({ id: `${t}->${v}`, source: `t:${t}`, target: `v:${v}`, animated: impactOf(v) === 'BREAKING', markerEnd: { type: MarkerType.ArrowClosed } }));
    });
    const dashes = new Map<string, string>();
    a.summary.affectedWidgets.forEach((w, i) => {
      const id = `w:${w.widgetId}`;
      const imp = checks.find((c) => c.objectType === 'WIDGET' && c.objectName.endsWith(w.title))?.impact ?? 'WARNING';
      nodes.push({ id, position: { x: 600, y: i * 70 }, data: { label: `◧ ${w.title}` }, style: style(imp) });
      const srcs = a.summary.affectedViews.length ? a.summary.affectedViews.map((v) => `v:${v}`) : targets.map((t) => `t:${t}`);
      srcs.slice(0, 2).forEach((s) => edges.push({ id: `${s}->${id}`, source: s, target: id, markerEnd: { type: MarkerType.ArrowClosed } }));
      dashes.set(w.dashboardId, w.dashboard);
      edges.push({ id: `${id}->d:${w.dashboardId}`, source: id, target: `d:${w.dashboardId}`, markerEnd: { type: MarkerType.ArrowClosed } });
    });
    [...dashes.entries()].forEach(([id, title], i) => nodes.push({ id: `d:${id}`, position: { x: 900, y: i * 90 }, data: { label: `▣ ${title}` }, style: style('WARNING', '#e2dfff') }));
    return { nodes, edges };
  }, [p]);
  if (!nodes.length) return <EmptyState icon="hub" title="No dependent objects" description="No catalog dependencies were found for the changed objects." />;
  return (
    <div className="h-[380px] rounded-lg bg-surface-container-low">
      <ReactFlow nodes={nodes} edges={edges} fitView proOptions={{ hideAttribution: true }} nodesConnectable={false}>
        <Background gap={16} color="#d5e3fd" />
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
  );
}

export default function SchemaMigrationPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [title, setTitle] = useState('');
  const [sql, setSql] = useState('');
  const [description, setDescription] = useState('');
  const [note, setNote] = useState('');

  const list = useQuery({ queryKey: ['admin', 'migrations'], queryFn: () => api<{ items: Proposal[]; total: number }>('/admin/migrations', { query: { type: 'MIGRATION_SQL', pageSize: 50 } }) });
  const detail = useQuery({ queryKey: ['admin', 'migrations', id], queryFn: () => api<{ proposal: Proposal }>(`/admin/migrations/${id}`), enabled: Boolean(id && id !== 'new') });

  const create = useMutation({
    mutationFn: () => api<{ proposal: Proposal }>('/admin/migrations', { body: { title, sqlText: sql, description: description || undefined } }),
    onSuccess: (r) => {
      toast.success('Proposal analyzed — no SQL was executed');
      void qc.invalidateQueries({ queryKey: ['admin', 'migrations'] });
      nav(`/admin/schema-migrations/${r.proposal.id}`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const reanalyze = useMutation({
    mutationFn: () => api(`/admin/migrations/${id}/analyze`, { method: 'POST' }),
    onSuccess: () => (toast.success('Re-analyzed against the live catalog'), void qc.invalidateQueries({ queryKey: ['admin', 'migrations'] })),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const review = useMutation({
    mutationFn: (decision: 'APPROVED' | 'REJECTED') => api<{ execution: string }>(`/admin/migrations/${id}/review`, { body: { decision, note: note || undefined } }),
    onSuccess: (r) => {
      toast.info(r.execution);
      void qc.invalidateQueries({ queryKey: ['admin', 'migrations'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const p = detail.data?.proposal;
  const a = p?.analysis;
  const editorSql = p ? p.sqlText ?? '' : sql;
  const lines = editorSql.split('\n');

  return (
    <AdminShell section="Schema Migration Impact Simulation">
      <div className="flex flex-col gap-space-lg p-space-lg lg:p-space-xl">
        <div className="flex flex-col gap-space-md lg:flex-row lg:items-end lg:justify-between">
          <div>
            <nav className="mb-space-xs font-body-sm text-body-sm text-on-surface-variant" aria-label="Breadcrumb">
              <Link to="/admin/schema" className="hover:text-primary">Database Schema</Link> / <span className="font-semibold text-on-surface">Migration Impact Simulation</span>
            </nav>
            <h1 className="font-headline-lg text-headline-lg text-on-surface">{p ? p.title : 'Schema Migration Impact Simulation'}</h1>
            <p className="max-w-3xl font-body-md text-body-md text-on-surface-variant">Analyze proposed DDL against live PostgreSQL catalog dependencies and dashboard widget bindings. Simulations never execute SQL and never mutate data.</p>
          </div>
          <div className="flex flex-wrap gap-space-sm">
            {p && (
              <>
                <Button variant="secondary" icon="refresh" loading={reanalyze.isPending} onClick={() => reanalyze.mutate()}>
                  Re-run analysis
                </Button>
                <Button variant="secondary" icon="download" onClick={() => downloadUrl(`/admin/migrations/${p.id}/export.sql`)}>
                  Export SQL
                </Button>
              </>
            )}
            <Button icon="add" onClick={() => nav('/admin/schema-migrations/new')}>
              New proposal
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-space-lg xl:grid-cols-[300px_1fr]">
          {/* Proposals list */}
          <aside className="rounded-xl bg-surface-container-lowest p-space-md shadow-sm">
            <h2 className="mb-space-sm font-label-md text-label-md uppercase tracking-wider text-on-surface-variant">Proposals</h2>
            {list.isLoading && <Skeleton className="h-32" />}
            {list.isError && <ErrorState error={list.error} onRetry={() => list.refetch()} />}
            {list.data?.items.length === 0 && <p className="font-body-sm text-body-sm text-outline">No proposals yet.</p>}
            <ul className="space-y-1">
              {list.data?.items.map((x) => (
                <li key={x.id}>
                  <Link to={`/admin/schema-migrations/${x.id}`} className={cx('block rounded-lg px-space-sm py-space-sm hover:bg-surface-container-low', x.id === id && 'bg-primary-fixed/50')}>
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate font-body-sm text-body-sm font-semibold text-on-surface">{x.title}</span>
                      <StatusPill status={x.status} />
                    </div>
                    <span className="font-code-mono text-label-sm text-outline">
                      {relativeTime(x.createdAt)} · {x.analysis?.summary.breaking ?? 0} breaking
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </aside>

          <div className="flex flex-col gap-space-lg">
            {/* Editor */}
            <section className="overflow-hidden rounded-xl bg-surface-container-lowest shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-space-sm bg-inverse-surface px-space-md py-space-sm">
                <span className="flex items-center gap-space-sm font-code-mono text-code-mono text-tertiary-fixed">
                  <Icon name="code" className="text-[18px]" /> {p ? `proposal-${p.id.slice(0, 8)}.sql (read-only)` : 'proposed_migration.sql'}
                </span>
                {!p && (
                  <select aria-label="Load example SQL" className="rounded bg-on-background/30 px-space-sm py-1 font-code-mono text-label-sm text-tertiary-fixed" value="" onChange={(e) => { const pr = PRESETS[Number(e.target.value)]; if (pr) { setSql(pr.sql); setTitle(pr.title); } }}>
                    <option value="">Load example…</option>
                    {PRESETS.map((pr, i) => <option key={i} value={i}>{pr.title}</option>)}
                  </select>
                )}
              </div>
              <div className="flex max-h-80 overflow-auto bg-[#1b2433] font-code-mono text-code-mono">
                <div aria-hidden className="select-none px-space-sm py-space-sm text-right text-outline">
                  {lines.map((_, i) => <div key={i}>{i + 1}</div>)}
                </div>
                {p ? (
                  <pre className="flex-1 whitespace-pre-wrap py-space-sm pr-space-md text-inverse-on-surface">{editorSql}</pre>
                ) : (
                  <textarea aria-label="Migration SQL" spellCheck={false} value={sql} onChange={(e) => setSql(e.target.value)} placeholder="ALTER TABLE sales.sale ..." className="min-h-[180px] flex-1 resize-y bg-transparent py-space-sm pr-space-md text-inverse-on-surface outline-none placeholder:text-outline" />
                )}
              </div>
              {!p && (
                <div className="grid grid-cols-1 gap-space-sm p-space-md md:grid-cols-[1fr_1fr_auto]">
                  <input aria-label="Proposal title" placeholder="Proposal title" value={title} onChange={(e) => setTitle(e.target.value)} className="h-9 rounded-lg border border-outline-variant px-space-sm text-body-sm" />
                  <input aria-label="Description" placeholder="Description (optional)" value={description} onChange={(e) => setDescription(e.target.value)} className="h-9 rounded-lg border border-outline-variant px-space-sm text-body-sm" />
                  <Button icon="science" loading={create.isPending} disabled={title.length < 3 || sql.trim().length < 5} onClick={() => create.mutate()}>
                    Simulate impact
                  </Button>
                </div>
              )}
            </section>

            {!id && !p && <NotAvailableNote>Pick a proposal on the left or write a new one. Analysis uses static DDL parsing plus <code>pg_depend</code> view dependencies and dashboard widget field bindings.</NotAvailableNote>}
            {detail.isLoading && <Skeleton className="h-64" />}
            {detail.isError && <ErrorState error={detail.error} onRetry={() => detail.refetch()} />}

            {p && a && (
              <>
                <section className="grid grid-cols-2 gap-space-md xl:grid-cols-5">
                  {[
                    ['Breaking', a.summary.breaking, 'text-error', 'dangerous'],
                    ['Warnings', a.summary.warnings, 'text-warning', 'warning'],
                    ['Safe', a.summary.safe, 'text-secondary', 'verified'],
                    ['Affected views', a.summary.affectedViews.length, 'text-primary', 'view_list'],
                    ['Affected dashboards', a.summary.affectedDashboards, 'text-primary', 'dashboard'],
                  ].map(([l, v, c, ic]) => (
                    <div key={l as string} className="rounded-xl bg-surface-container-lowest p-space-md shadow-sm">
                      <div className="flex items-center justify-between font-label-md text-label-md uppercase tracking-wider text-on-surface-variant">
                        {l} <Icon name={ic as string} className={cx('text-[18px]', c as string)} />
                      </div>
                      <div className={cx('font-metric-display text-metric-display', c as string)}>{v as number}</div>
                    </div>
                  ))}
                </section>

                <section className="rounded-xl bg-surface-container-lowest p-space-lg shadow-sm">
                  <h2 className="mb-space-sm font-headline-sm text-headline-sm text-on-surface">Dependency impact graph</h2>
                  <ImpactGraph p={p} />
                  <p className="mt-space-sm font-code-mono text-label-sm text-outline">{a.method}</p>
                </section>

                <section className="grid grid-cols-1 gap-space-lg 2xl:grid-cols-2">
                  <div className="rounded-xl bg-surface-container-lowest p-space-lg shadow-sm">
                    <h2 className="mb-space-sm font-headline-sm text-headline-sm text-on-surface">Parsed changes ({a.statements} statements)</h2>
                    <ul className="space-y-space-sm">
                      {a.changes.map((c, i) => (
                        <li key={i} className="rounded-lg bg-surface-container-low p-space-sm">
                          <div className="font-code-mono text-label-sm font-semibold text-primary">{c.action}</div>
                          <div className="font-code-mono text-body-sm text-on-surface">
                            {c.object ?? '—'}
                            {c.column ? `.${c.column}` : ''} {c.detail && <span className="text-on-surface-variant">({c.detail})</span>}
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                  <div className="rounded-xl bg-surface-container-lowest p-space-lg shadow-sm">
                    <h2 className="mb-space-sm font-headline-sm text-headline-sm text-on-surface">Dependency checks</h2>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left font-body-sm text-body-sm">
                        <thead className="font-label-sm text-label-sm uppercase text-outline">
                          <tr><th className="py-1">Impact</th><th>Object</th><th>Detail</th></tr>
                        </thead>
                        <tbody>
                          {(p.dependencyChecks ?? []).map((c) => (
                            <tr key={c.id} className="border-t border-surface-container align-top">
                              <td className="py-space-sm pr-space-sm"><StatusPill status={c.impact} /></td>
                              <td className="pr-space-sm"><div className="font-code-mono">{c.objectName}</div><div className="text-label-sm text-outline">{c.objectType}</div></td>
                              <td className="text-on-surface-variant">{c.detail}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </section>

                {a.summary.affectedWidgets.length > 0 && (
                  <section className="rounded-xl bg-surface-container-lowest p-space-lg shadow-sm">
                    <h2 className="mb-space-sm font-headline-sm text-headline-sm text-on-surface">Affected dashboard mappings</h2>
                    <ul className="grid grid-cols-1 gap-space-sm md:grid-cols-2">
                      {a.summary.affectedWidgets.map((w) => (
                        <li key={w.widgetId} className="rounded-lg bg-surface-container-low p-space-sm">
                          <div className="flex items-center justify-between">
                            <span className="font-semibold">{w.title}</span>
                            <Link to={`/admin/widget-patches/${w.widgetId}`} className="font-label-sm text-label-sm text-primary hover:underline">Inspect mapping</Link>
                          </div>
                          <div className="text-label-sm text-on-surface-variant">{w.dashboard}</div>
                          <div className="font-code-mono text-label-sm text-outline">{w.refs.join(', ')}</div>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}

                <section className="rounded-xl bg-surface-container-lowest p-space-lg shadow-sm">
                  <h2 className="mb-space-sm font-headline-sm text-headline-sm text-on-surface">Review &amp; approval</h2>
                  <div className="mb-space-md grid grid-cols-1 gap-space-sm font-body-sm text-body-sm text-on-surface-variant md:grid-cols-3">
                    <div>Status: <StatusPill status={p.status} /></div>
                    <div>Baseline snapshot: {p.baseSnapshot ? `${p.baseSnapshot.label} (${fmtDateTime(p.baseSnapshot.createdAt)})` : '—'}</div>
                    <div>Dry run: {a.dryRun}</div>
                  </div>
                  {p.reviewedAt && (
                    <NotAvailableNote className="mb-space-md">
                      Reviewed {fmtDateTime(p.reviewedAt)}{p.reviewNote ? ` — “${p.reviewNote}”` : ''}. Approval is recorded in the audit log; it does not execute the migration.
                    </NotAvailableNote>
                  )}
                  <textarea aria-label="Review note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Review note (recorded in audit log)" className="h-20 w-full rounded-lg border border-outline-variant p-space-sm text-body-sm" />
                  <div className="mt-space-sm flex flex-wrap justify-end gap-space-sm">
                    <Button variant="destructive" icon="block" loading={review.isPending} onClick={() => review.mutate('REJECTED')}>
                      Reject
                    </Button>
                    <Button variant="teal" icon="task_alt" loading={review.isPending} onClick={() => review.mutate('APPROVED')}>
                      Approve proposal
                    </Button>
                    <UnavailableButton icon="play_arrow" reason="Execution is not available in this release. Export the SQL and apply it through your change-management process.">
                      Execute migration
                    </UnavailableButton>
                  </div>
                </section>
              </>
            )}
          </div>
        </div>
      </div>
    </AdminShell>
  );
}
