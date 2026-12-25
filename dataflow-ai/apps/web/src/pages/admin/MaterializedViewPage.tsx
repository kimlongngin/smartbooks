import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AdminShell } from '@/components/shells';
import { Button, EmptyState, ErrorState, Icon, NotAvailableNote, Skeleton, StatusPill, UnavailableButton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx, fmtBytes, fmtDateTime, fmtInt, relativeTime } from '@/lib/format';
import { toast } from '@/stores';

interface View {
  name: string;
  populated: boolean;
  sizeBytes: number;
  rowCount: number;
  ddl: string;
  columns: { name: string; type: string }[];
  indexes: { name: string; definition: string }[];
  dependents: { name: string; kind: string }[];
  dependsOn: { name: string; kind: string }[];
  lastRefresh: { at: string; message: string; jobId: string } | null;
  hotSwap: { available: boolean; reason: string };
}
interface DiffResp {
  diff: { lines: { type: 'same' | 'add' | 'del'; text: string; a?: number; b?: number }[]; stats: { added: number; removed: number; unchanged: number } };
  problems: string[];
  dryRun: { executed: boolean; mode?: string; totalCost?: number; planRows?: number; nodeType?: string; outputColumns?: string[]; error?: string };
  checks: { objectType: string; objectName: string; impact: string; detail: string }[];
  removedColumns: string[];
  proposalId: string | null;
  hotSwap: { available: boolean; reason: string };
}

const KIND: Record<string, string> = { r: 'table', v: 'view', m: 'materialized view', p: 'table' };

export default function MaterializedViewPage() {
  const { id = 'sales.mv_monthly_sales' } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['admin', 'matviews'], queryFn: () => api<{ items: { name: string; ispopulated: boolean }[] }>('/admin/materialized-views') });
  const known = list.data?.items.some((x) => x.name === id) ?? false;
  const info = useQuery({ enabled: known, queryKey: ['admin', 'matviews', id], queryFn: () => api<{ view: View; proposals: { id: string; title: string; status: string; createdAt: string }[] }>(`/admin/materialized-views/${encodeURIComponent(id)}`) });
  const [proposed, setProposed] = useState('');
  const [title, setTitle] = useState('');
  const [result, setResult] = useState<DiffResp | null>(null);
  const [mode, setMode] = useState<'split' | 'unified'>('split');

  // Open the first view that exists when the URL names one that does not (e.g. the old default).
  useEffect(() => {
    const first = list.data?.items[0]?.name;
    if (list.data && !known && first) nav(`/admin/materialized-views/${first}`, { replace: true });
  }, [list.data, known, nav]);

  useEffect(() => {
    if (info.data) {
      setProposed(info.data.view.ddl);
      setResult(null);
    }
  }, [info.data?.view.name]); // eslint-disable-line react-hooks/exhaustive-deps

  const diff = useMutation({
    mutationFn: (save: boolean) => api<DiffResp>(`/admin/materialized-views/${encodeURIComponent(id)}/diff`, { body: { proposedDdl: proposed, save, title: title || undefined } }),
    onSuccess: (r, save) => {
      setResult(r);
      if (save && r.proposalId) {
        toast.success('Proposal saved for review');
        void qc.invalidateQueries({ queryKey: ['admin', 'matviews', id] });
      }
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const exportSql = () => {
    const body = `-- AutoBooks materialized view proposal for ${id}\n-- PREVIEW ONLY: exported for review; NOT executed by AutoBooks.\n-- PostgreSQL has no CREATE OR REPLACE MATERIALIZED VIEW: dependents must be dropped/recreated.\n\n${proposed}\n`;
    const url = URL.createObjectURL(new Blob([body], { type: 'application/sql' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${id.replace(/\W+/g, '_')}_proposal.sql`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const v = info.data?.view;
  const lines = result?.diff.lines ?? [];
  const left = lines.filter((l) => l.type !== 'add');
  const right = lines.filter((l) => l.type !== 'del');

  return (
    <AdminShell section="Materialized View DDL Diff">
      <div className="flex flex-col gap-space-lg p-space-lg lg:p-space-xl">
        <div className="flex flex-col gap-space-md lg:flex-row lg:items-end lg:justify-between">
          <div>
            <nav className="mb-space-xs font-body-sm text-body-sm text-on-surface-variant" aria-label="Breadcrumb">
              <Link to="/admin/schema" className="hover:text-primary">Database Schema</Link> / Materialized Views / <span className="font-semibold text-on-surface">{id}</span>
            </nav>
            <div className="flex flex-wrap items-center gap-space-sm">
              <h1 className="font-headline-lg text-headline-lg text-on-surface">Materialized View DDL Diff</h1>
              <select aria-label="Materialized view" value={id} onChange={(e) => nav(`/admin/materialized-views/${e.target.value}`)} className="h-9 rounded-lg bg-surface-container-low px-space-sm font-code-mono text-body-sm">
                {(list.data?.items ?? [{ name: id, ispopulated: true }]).map((x) => <option key={x.name}>{x.name}</option>)}
              </select>
            </div>
            <p className="max-w-3xl font-body-md text-body-md text-on-surface-variant">Inspect the live definition, compare a proposed DDL, check dependencies and validate it with a read-only EXPLAIN. High-risk operations are preview-only in this release.</p>
          </div>
          <div className="flex flex-wrap gap-space-sm">
            <Button variant="secondary" icon="download" onClick={exportSql} disabled={!proposed}>Export SQL</Button>
            <UnavailableButton icon="swap_horiz" reason={v?.hotSwap.reason ?? 'Hot-swap is disabled.'}>Zero-downtime hot-swap</UnavailableButton>
          </div>
        </div>

        {list.data && list.data.items.length === 0 && (
          <EmptyState
            icon="view_timeline"
            title="No materialized views"
            description="Monthly sales numbers are kept in the table sales.monthly_sales_agg, rebuilt per dataset when its data loads, so there is no view to refresh."
          />
        )}
        {info.isError && <ErrorState error={info.error} onRetry={() => info.refetch()} />}
        {known && info.isLoading && <Skeleton className="h-40" />}

        {v && (
          <>
            <section className="grid grid-cols-2 gap-space-md xl:grid-cols-5">
              {[
                ['Rows', fmtInt(v.rowCount), 'table_rows'],
                ['Size', fmtBytes(v.sizeBytes), 'storage'],
                ['Columns', String(v.columns.length), 'view_column'],
                ['Indexes', String(v.indexes.length), 'bolt'],
                ['Last refresh', v.lastRefresh ? relativeTime(v.lastRefresh.at) : 'not recorded', 'update'],
              ].map(([l, val, ic]) => (
                <div key={l} className="rounded-xl bg-surface-container-lowest p-space-md shadow-sm">
                  <div className="flex items-center justify-between font-label-md text-label-md uppercase tracking-wider text-on-surface-variant">{l}<Icon name={ic} className="text-[18px] text-primary" /></div>
                  <div className="font-headline-md text-headline-md text-on-surface">{val}</div>
                </div>
              ))}
            </section>

            <div className="grid grid-cols-1 gap-space-lg xl:grid-cols-[1fr_320px]">
              <div className="flex flex-col gap-space-lg">
                <section className="overflow-hidden rounded-xl bg-surface-container-lowest shadow-sm">
                  <div className="flex items-center justify-between bg-inverse-surface px-space-md py-space-sm font-code-mono text-code-mono text-tertiary-fixed">
                    <span><Icon name="edit_note" className="align-middle text-[18px]" /> Proposed DDL (editable)</span>
                    <button type="button" className="text-label-sm text-secondary-fixed-dim hover:underline" onClick={() => setProposed(v.ddl)}>Reset to current</button>
                  </div>
                  <textarea aria-label="Proposed DDL" spellCheck={false} value={proposed} onChange={(e) => setProposed(e.target.value)} className="h-72 w-full resize-y bg-[#1b2433] p-space-md font-code-mono text-code-mono text-inverse-on-surface outline-none" />
                  <div className="flex flex-wrap items-center gap-space-sm p-space-md">
                    <input aria-label="Proposal title" placeholder="Proposal title (when saving)" value={title} onChange={(e) => setTitle(e.target.value)} className="h-9 min-w-[220px] flex-1 rounded-lg border border-outline-variant px-space-sm text-body-sm" />
                    <Button variant="secondary" icon="difference" loading={diff.isPending} onClick={() => diff.mutate(false)}>Diff &amp; dry-run</Button>
                    <Button icon="save" loading={diff.isPending} onClick={() => diff.mutate(true)}>Save proposal</Button>
                  </div>
                </section>

                {result && (
                  <>
                    {result.problems.length > 0 && (
                      <ul role="alert" className="list-inside list-disc rounded-xl bg-error-container px-space-lg py-space-md font-body-sm text-body-sm text-on-error-container">
                        {result.problems.map((p) => <li key={p}>{p}</li>)}
                      </ul>
                    )}
                    <section className="overflow-hidden rounded-xl bg-surface-container-lowest shadow-sm">
                      <div className="flex flex-wrap items-center justify-between gap-space-sm px-space-lg py-space-md">
                        <h2 className="font-headline-sm text-headline-sm text-on-surface">DDL diff</h2>
                        <div className="flex items-center gap-space-sm font-code-mono text-label-sm">
                          <span className="text-secondary">+{result.diff.stats.added}</span>
                          <span className="text-error">−{result.diff.stats.removed}</span>
                          <span className="text-outline">{result.diff.stats.unchanged} unchanged</span>
                          <div className="ml-space-sm flex rounded-lg bg-surface-container p-0.5">
                            {(['split', 'unified'] as const).map((m) => (
                              <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)} className={cx('rounded px-space-sm py-0.5', mode === m && 'bg-surface-container-lowest shadow-sm')}>{m}</button>
                            ))}
                          </div>
                        </div>
                      </div>
                      {mode === 'unified' ? (
                        <pre className="max-h-[480px] overflow-auto bg-surface-container-low font-code-mono text-code-mono">
                          {lines.map((l, i) => (
                            <div key={i} className={cx('flex', l.type === 'add' && 'bg-secondary-fixed/40', l.type === 'del' && 'bg-error-container/60')}>
                              <span className="w-10 shrink-0 select-none pr-1 text-right text-outline">{l.a ?? ''}</span>
                              <span className="w-10 shrink-0 select-none pr-1 text-right text-outline">{l.b ?? ''}</span>
                              <span className="w-4 select-none">{l.type === 'add' ? '+' : l.type === 'del' ? '−' : ' '}</span>
                              <span className="whitespace-pre-wrap">{l.text}</span>
                            </div>
                          ))}
                        </pre>
                      ) : (
                        <div className="grid max-h-[480px] grid-cols-2 overflow-auto bg-surface-container-low font-code-mono text-code-mono">
                          {[left, right].map((side, si) => (
                            <pre key={si} className={cx(si === 0 && 'border-r border-surface-container')}>
                              <div className="sticky top-0 bg-surface-container px-space-sm py-1 font-label-sm text-label-sm uppercase text-on-surface-variant">{si === 0 ? 'Current (live)' : 'Proposed'}</div>
                              {side.map((l, i) => (
                                <div key={i} className={cx('flex', l.type === 'add' && 'bg-secondary-fixed/40', l.type === 'del' && 'bg-error-container/60')}>
                                  <span className="w-10 shrink-0 select-none pr-1 text-right text-outline">{si === 0 ? l.a : l.b}</span>
                                  <span className="whitespace-pre-wrap pl-1">{l.text}</span>
                                </div>
                              ))}
                            </pre>
                          ))}
                        </div>
                      )}
                    </section>
                    <section className="grid grid-cols-1 gap-space-lg 2xl:grid-cols-2">
                      <div className="rounded-xl bg-surface-container-lowest p-space-lg shadow-sm">
                        <h2 className="mb-space-sm font-headline-sm text-headline-sm text-on-surface">Dry run</h2>
                        {!result.dryRun.executed ? (
                          <p className="font-body-sm text-body-sm text-outline">Not executed — fix the problems above first.</p>
                        ) : result.dryRun.error ? (
                          <p className="font-code-mono text-body-sm text-error">{result.dryRun.error}</p>
                        ) : (
                          <dl className="grid grid-cols-[auto_1fr] gap-x-space-md gap-y-1 font-body-sm text-body-sm">
                            <dt className="text-outline">Mode</dt><dd>{result.dryRun.mode}</dd>
                            <dt className="text-outline">Plan root</dt><dd className="font-code-mono">{result.dryRun.nodeType}</dd>
                            <dt className="text-outline">Estimated cost</dt><dd className="font-code-mono">{result.dryRun.totalCost}</dd>
                            <dt className="text-outline">Estimated rows</dt><dd className="font-code-mono">{fmtInt(result.dryRun.planRows)}</dd>
                            <dt className="text-outline">Output</dt><dd className="font-code-mono text-label-sm">{result.dryRun.outputColumns?.join(', ')}</dd>
                          </dl>
                        )}
                        {result.removedColumns.length > 0 && <p className="mt-space-sm font-body-sm text-body-sm text-error">Possibly removed columns: {result.removedColumns.join(', ')}</p>}
                      </div>
                      <div className="rounded-xl bg-surface-container-lowest p-space-lg shadow-sm">
                        <h2 className="mb-space-sm font-headline-sm text-headline-sm text-on-surface">Dependency checks</h2>
                        <ul className="space-y-space-sm">
                          {result.checks.map((c, i) => (
                            <li key={i} className="flex items-start gap-space-sm">
                              <StatusPill status={c.impact} />
                              <div>
                                <div className="font-code-mono text-body-sm">{c.objectName} <span className="text-label-sm text-outline">{c.objectType}</span></div>
                                <div className="font-body-sm text-body-sm text-on-surface-variant">{c.detail}</div>
                              </div>
                            </li>
                          ))}
                        </ul>
                        {result.proposalId && (
                          <Link to={`/admin/schema-migrations/${result.proposalId}`} className="mt-space-md inline-flex items-center gap-1 font-body-sm text-body-sm font-semibold text-primary hover:underline">
                            Saved proposal → review <Icon name="arrow_forward" className="text-[16px]" />
                          </Link>
                        )}
                      </div>
                    </section>
                  </>
                )}
              </div>

              <aside className="flex flex-col gap-space-lg">
                <section className="rounded-xl bg-surface-container-lowest p-space-md shadow-sm">
                  <h2 className="mb-space-sm font-label-md text-label-md uppercase tracking-wider text-on-surface-variant">Depends on</h2>
                  <ul className="space-y-1 font-code-mono text-body-sm">{v.dependsOn.map((d) => <li key={d.name}>{d.name} <span className="text-label-sm text-outline">{KIND[d.kind] ?? d.kind}</span></li>)}</ul>
                  <h2 className="mb-space-sm mt-space-md font-label-md text-label-md uppercase tracking-wider text-on-surface-variant">Dependents</h2>
                  <ul className="space-y-1 font-code-mono text-body-sm">{v.dependents.length ? v.dependents.map((d) => <li key={d.name}>{d.name} <span className="text-label-sm text-outline">{KIND[d.kind] ?? d.kind}</span></li>) : <li className="text-outline">none</li>}</ul>
                  <h2 className="mb-space-sm mt-space-md font-label-md text-label-md uppercase tracking-wider text-on-surface-variant">Indexes</h2>
                  <ul className="space-y-1 font-code-mono text-label-sm text-on-surface-variant">{v.indexes.map((i) => <li key={i.name} title={i.definition}>{i.name}</li>)}</ul>
                </section>
                <section className="rounded-xl bg-surface-container-lowest p-space-md shadow-sm">
                  <h2 className="mb-space-sm font-label-md text-label-md uppercase tracking-wider text-on-surface-variant">Refresh history</h2>
                  {v.lastRefresh ? (
                    <p className="font-body-sm text-body-sm">
                      {v.lastRefresh.message} · {fmtDateTime(v.lastRefresh.at)} · <Link className="text-primary hover:underline" to={`/admin/pipelines/${v.lastRefresh.jobId}`}>job</Link>
                    </p>
                  ) : (
                    <p className="font-body-sm text-body-sm text-outline">No refresh recorded by the ETL worker yet.</p>
                  )}
                </section>
                <section className="rounded-xl bg-surface-container-lowest p-space-md shadow-sm">
                  <h2 className="mb-space-sm font-label-md text-label-md uppercase tracking-wider text-on-surface-variant">Proposals</h2>
                  {info.data?.proposals.length ? (
                    <ul className="space-y-1">
                      {info.data.proposals.map((p) => (
                        <li key={p.id} className="flex items-center justify-between gap-1">
                          <Link to={`/admin/schema-migrations/${p.id}`} className="truncate font-body-sm text-body-sm text-primary hover:underline">{p.title}</Link>
                          <StatusPill status={p.status} />
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="font-body-sm text-body-sm text-outline">No saved proposals.</p>
                  )}
                </section>
                <NotAvailableNote>{v.hotSwap.reason}</NotAvailableNote>
              </aside>
            </div>
          </>
        )}
      </div>
    </AdminShell>
  );
}
