import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { AdminHero } from '@/components/AdminHero';
import { EmptyState, ErrorState, Icon, Skeleton, StatusPill } from '@/components/ui';
import { api, downloadUrl, errorMessage } from '@/lib/api';
import { cx, fmtDateTime, fmtInt } from '@/lib/format';
import { toast, useActiveCompany } from '@/stores';

interface ProviderStatus {
  defaultProvider: 'gemini' | 'claude' | 'deterministic';
  gemini: { configured: boolean; model: string };
  claude: { configured: boolean; model: string };
  deterministic: { configured: boolean; model: string };
}

interface TableColumn {
  name: string;
  pgType: string;
  nullable: boolean;
  primaryKey: boolean;
  unique: boolean;
  description?: string | null;
  references?: { table: string; column: string } | null;
}
interface TableDef {
  name: string;
  layer?: 'dimension' | 'fact' | 'denormalized';
  naturalKey?: string | null;
  description?: string | null;
  rationale?: string | null;
  columns: TableColumn[];
  indexes?: string[][];
}
interface DenormalizedViewDef {
  name: string;
  kind: 'VIEW' | 'MATERIALIZED_VIEW';
  purpose: string;
  description?: string | null;
  rationale?: string | null;
}
interface Blueprint {
  id: string;
  name: string;
  sourceType: string;
  sourceName: string;
  provider: 'gemini' | 'claude' | 'deterministic';
  model: string | null;
  pgSchemaName: string;
  tablesJson: TableDef[];
  ddlSql: string;
  prismaSchema: string;
  openapiSpec: Record<string, unknown>;
  insights: {
    summary?: string;
    domain?: string;
    normalForm?: string;
    denormalizedViews?: DenormalizedViewDef[];
    recommendations?: string[];
    fallbackReason?: string | null;
  };
  status: 'DRAFT' | 'LOADED' | 'FAILED';
  loadedAt: string | null;
  loadedRowCount: number;
  createdAt: string;
}
interface ApiKeyRow {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export default function AiSchemaStudioPage() {
  const activeCompany = useActiveCompany();
  const qc = useQueryClient();
  const [mode, setMode] = useState<'document' | 'dataset'>('document');
  const [provider, setProvider] = useState<'auto' | 'gemini' | 'claude' | 'deterministic'>('auto');
  const [selectedDatasetId, setSelectedDatasetId] = useState('');
  const [docFile, setDocFile] = useState<File | null>(null);
  const [schemaName, setSchemaName] = useState('');
  const [selectedBpId, setSelectedBpId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'tables' | 'sql' | 'prisma' | 'openapi' | 'api'>('tables');
  const [keyName, setKeyName] = useState('');
  const [keyWrite, setKeyWrite] = useState(false);
  const [createdSecret, setCreatedSecret] = useState<string | null>(null);

  const statusQ = useQuery({
    queryKey: ['ai-studio', 'status'],
    queryFn: () => api<ProviderStatus>('/ai-studio/status'),
  });
  const datasetsQ = useQuery({
    queryKey: ['datasets', 'studio-list', activeCompany?.id],
    queryFn: () => api<{ items: { id: string; name: string; rowCount: number; status: string }[] }>('/datasets', { query: { pageSize: 50 } }),
  });
  const blueprintsQ = useQuery({
    queryKey: ['ai-studio', 'blueprints', activeCompany?.id],
    queryFn: () => api<{ items: Blueprint[]; companySlug: string; pgSchemaName: string }>('/ai-studio/blueprints'),
  });
  const keysQ = useQuery({
    queryKey: ['ai-studio', 'api-keys', activeCompany?.id],
    queryFn: () => api<{ items: ApiKeyRow[]; companySlug: string }>('/ai-studio/api-keys'),
  });

  const analyze = useMutation({
    mutationFn: async () => {
      if (mode === 'document') {
        if (!docFile) throw new Error('Select a document file to analyze');
        const fd = new FormData();
        fd.append('file', docFile);
        fd.append('provider', provider);
        if (schemaName.trim()) fd.append('name', schemaName.trim());
        return api<{ blueprint: Blueprint }>('/ai-studio/analyze', { method: 'POST', form: fd });
      }
      if (!selectedDatasetId) throw new Error('Select a dataset to analyze');
      return api<{ blueprint: Blueprint }>('/ai-studio/analyze', {
        method: 'POST',
        body: { datasetId: selectedDatasetId, provider, name: schemaName.trim() || undefined },
      });
    },
    onSuccess: async (res) => {
      toast.success(`Schema generated via ${res.blueprint.provider.toUpperCase()}`);
      setSelectedBpId(res.blueprint.id);
      setDocFile(null);
      setSchemaName('');
      await qc.invalidateQueries({ queryKey: ['ai-studio', 'blueprints'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const loadSchema = useMutation({
    mutationFn: (id: string) => api<{ blueprint: Blueprint; tablesCreated: number; rowsLoaded: number }>(`/ai-studio/blueprints/${id}/load`, { method: 'POST' }),
    onSuccess: async (res) => {
      toast.success(`Loaded ${res.tablesCreated} table(s) & ${fmtInt(res.rowsLoaded)} row(s) into PostgreSQL`);
      await qc.invalidateQueries({ queryKey: ['ai-studio', 'blueprints'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const createKey = useMutation({
    mutationFn: () =>
      api<{ apiKey: ApiKeyRow; secret: string }>('/ai-studio/api-keys', {
        method: 'POST',
        body: { name: keyName.trim(), scopes: keyWrite ? ['read', 'write'] : ['read'] },
      }),
    onSuccess: async (res) => {
      setCreatedSecret(res.secret);
      setKeyName('');
      toast.success('API key generated — copy the secret now (shown once)');
      await qc.invalidateQueries({ queryKey: ['ai-studio', 'api-keys'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const revokeKey = useMutation({
    mutationFn: (id: string) => api(`/ai-studio/api-keys/${id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      toast.info('API key revoked');
      await qc.invalidateQueries({ queryKey: ['ai-studio', 'api-keys'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const blueprints = blueprintsQ.data?.items ?? [];
  const selected = blueprints.find((b) => b.id === selectedBpId) ?? blueprints[0] ?? null;
  const companySlug = blueprintsQ.data?.companySlug ?? activeCompany?.slug ?? 'company';
  const primaryTable = selected?.tablesJson?.[0]?.name ?? 'records';
  const apiOrigin = window.location.origin;
  const liveEndpoint = `${apiOrigin}/api/v1/public/data/${companySlug}/${primaryTable}`;
  const sampleKey = createdSecret ?? 'df_live_YOUR_API_KEY';

  const copyText = async (txt: string, label: string) => {
    await navigator.clipboard.writeText(txt);
    toast.success(`${label} copied`);
  };

  return (
    <UserShell breadcrumb="AI Studio">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-space-lg py-space-xl">
        <AdminHero
          icon="auto_awesome"
          title="AI Schema & API Studio"
          badge={
            statusQ.data ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className={cx('rounded-full px-2.5 py-0.5 font-code-mono text-xs font-semibold', statusQ.data.gemini.configured ? 'bg-emerald-500/25 text-emerald-200' : 'bg-white/15 text-white/70')}>
                  Gemini
                </span>
                <span className={cx('rounded-full px-2.5 py-0.5 font-code-mono text-xs font-semibold', statusQ.data.claude.configured ? 'bg-emerald-500/25 text-emerald-200' : 'bg-white/15 text-white/70')}>
                  Claude
                </span>
              </div>
            ) : undefined
          }
          stats={[
            { icon: 'schema', label: 'Schemas', value: blueprints.length, color: 'bg-pink-500/20 text-pink-200' },
            { icon: 'vpn_key', label: 'API Keys', value: keysQ.data?.items.length ?? 0, color: 'bg-sky-500/20 text-sky-300' },
          ]}
        />

        {/* Analyzer Form */}
        <section className="rounded-xl bg-surface-container-lowest p-space-xl shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-space-md">
            <div className="inline-flex rounded-lg bg-surface-container-low p-1">
              <button
                type="button"
                onClick={() => setMode('document')}
                className={cx('rounded-md px-space-md py-1.5 font-body-sm text-body-sm font-semibold', mode === 'document' ? 'bg-surface-container-lowest text-primary shadow-sm' : 'text-on-surface-variant')}
              >
                Upload Document
              </button>
              <button
                type="button"
                onClick={() => setMode('dataset')}
                className={cx('rounded-md px-space-md py-1.5 font-body-sm text-body-sm font-semibold', mode === 'dataset' ? 'bg-surface-container-lowest text-primary shadow-sm' : 'text-on-surface-variant')}
              >
                Existing Dataset
              </button>
            </div>
            <div className="flex items-center gap-space-sm">
              <label className="font-label-sm text-label-sm uppercase tracking-wider text-outline" htmlFor="ai-provider">
                Analyzer Engine
              </label>
              <select
                id="ai-provider"
                value={provider}
                onChange={(e) => setProvider(e.target.value as typeof provider)}
                className="h-9 rounded-lg bg-surface-container-low px-space-md font-body-sm text-body-sm text-on-surface ring-1 ring-outline-variant/40"
              >
                <option value="auto">Auto (Gemini → Claude → Deterministic)</option>
                <option value="gemini">Google Gemini API</option>
                <option value="claude">Anthropic Claude API</option>
                <option value="deterministic">Deterministic Schema Engine</option>
              </select>
            </div>
          </div>

          <div className="mt-space-lg grid grid-cols-1 gap-space-md md:grid-cols-12">
            <div className="md:col-span-6">
              {mode === 'document' ? (
                <div>
                  <label className="font-label-md text-label-md font-semibold text-on-surface" htmlFor="doc-upload">
                    Document File (.xlsx, .csv, .json, .txt, .md, .pdf)
                  </label>
                  <input
                    id="doc-upload"
                    type="file"
                    accept=".xlsx,.xls,.csv,.json,.txt,.md,.pdf"
                    onChange={(e) => setDocFile(e.target.files?.[0] ?? null)}
                    className="mt-1 block w-full rounded-lg bg-surface-container-low p-2 text-body-sm text-on-surface ring-1 ring-outline-variant/40"
                  />
                </div>
              ) : (
                <div>
                  <label className="font-label-md text-label-md font-semibold text-on-surface" htmlFor="ds-select">
                    Company Dataset
                  </label>
                  <select
                    id="ds-select"
                    value={selectedDatasetId}
                    onChange={(e) => setSelectedDatasetId(e.target.value)}
                    className="mt-1 h-10 w-full rounded-lg bg-surface-container-low px-space-md font-body-sm text-body-sm text-on-surface ring-1 ring-outline-variant/40"
                  >
                    <option value="">Select a dataset…</option>
                    {(datasetsQ.data?.items ?? []).map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name} ({fmtInt(d.rowCount)} rows · {d.status})
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
            <div className="md:col-span-3">
              <label className="font-label-md text-label-md font-semibold text-on-surface" htmlFor="bp-name">
                Schema Name (optional)
              </label>
              <input
                id="bp-name"
                value={schemaName}
                onChange={(e) => setSchemaName(e.target.value)}
                placeholder="e.g. Sales CRM Schema"
                className="mt-1 h-10 w-full rounded-lg bg-surface-container-low px-space-md font-body-sm text-body-sm text-on-surface ring-1 ring-outline-variant/40"
              />
            </div>
            <div className="flex items-end md:col-span-3">
              <button
                type="button"
                disabled={analyze.isPending || (mode === 'document' ? !docFile : !selectedDatasetId)}
                onClick={() => analyze.mutate()}
                className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-lg bg-gradient-to-r from-primary to-primary-container px-space-lg font-label-md text-label-md font-semibold text-on-primary shadow-sm hover:shadow-md disabled:opacity-50"
              >
                <Icon name="auto_awesome" className="text-[18px]" />
                {analyze.isPending ? 'Analyzing…' : 'Analyze & Generate Schema'}
              </button>
            </div>
          </div>
        </section>

        {/* Blueprints List + Inspector */}
        <div className="grid grid-cols-1 gap-space-lg xl:grid-cols-12">
          {/* Left: Blueprints list */}
          <aside className="rounded-xl bg-surface-container-lowest p-space-lg shadow-sm xl:col-span-4">
            <h2 className="mb-space-md font-headline-md text-headline-md font-semibold text-on-surface">
              Generated Schemas ({blueprints.length})
            </h2>
            {blueprintsQ.isError ? (
              <ErrorState error={blueprintsQ.error} onRetry={() => blueprintsQ.refetch()} />
            ) : blueprintsQ.isLoading ? (
              <Skeleton className="h-48" />
            ) : blueprints.length === 0 ? (
              <EmptyState icon="schema" title="No schemas yet" description="Upload a document or pick a dataset above to generate your first database schema." />
            ) : (
              <div className="space-y-space-sm">
                {blueprints.map((bp) => {
                  const active = bp.id === selected?.id;
                  return (
                    <button
                      key={bp.id}
                      type="button"
                      onClick={() => setSelectedBpId(bp.id)}
                      className={cx(
                        'w-full rounded-xl p-space-md text-left transition-colors',
                        active ? 'bg-primary-fixed/50 ring-2 ring-primary/50' : 'bg-surface-container-low hover:bg-surface-container',
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-body-sm text-body-sm font-semibold text-on-surface">{bp.name}</span>
                        <StatusPill status={bp.status === 'LOADED' ? 'READY' : 'PROFILED'} label={bp.status} />
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 font-code-mono text-[11px] text-outline">
                        <span>{bp.provider}</span>
                        <span>·</span>
                        <span>{bp.tablesJson.length} table(s)</span>
                        {bp.status === 'LOADED' && (
                          <>
                            <span>·</span>
                            <span>{fmtInt(bp.loadedRowCount)} rows</span>
                          </>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </aside>

          {/* Right: Selected Blueprint Inspector */}
          <section className="rounded-xl bg-surface-container-lowest p-space-xl shadow-sm xl:col-span-8">
            {!selected ? (
              <EmptyState icon="hub" title="Select or generate a schema" description="Inspect generated PostgreSQL tables, load them into your database, download schemas, or copy live REST API snippets." />
            ) : (
              <div className="flex flex-col gap-space-lg">
                <div className="flex flex-wrap items-start justify-between gap-space-md">
                  <div>
                    <div className="flex flex-wrap items-center gap-space-sm">
                      <h2 className="font-headline-lg text-headline-lg font-bold text-on-surface">{selected.name}</h2>
                      <StatusPill status={selected.status === 'LOADED' ? 'READY' : 'PROFILED'} label={selected.status} />
                      <span className="rounded bg-surface-container px-2 py-0.5 font-code-mono text-label-sm text-on-surface-variant">
                        {selected.provider}
                        {selected.model ? ` · ${selected.model}` : ''}
                      </span>
                    </div>
                    <p className="mt-1 font-code-mono text-label-sm text-outline">
                      PG Schema: <strong>{selected.pgSchemaName}</strong> · Source: {selected.sourceName}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-space-sm">
                    <button
                      type="button"
                      disabled={loadSchema.isPending}
                      onClick={() => loadSchema.mutate(selected.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-secondary px-space-md py-2 font-label-md text-label-md font-semibold text-on-secondary shadow-sm hover:opacity-90 disabled:opacity-50"
                    >
                      <Icon name="database" className="text-[18px]" />
                      {loadSchema.isPending ? 'Loading…' : selected.status === 'LOADED' ? 'Reload to PostgreSQL' : 'Load into PostgreSQL'}
                    </button>
                    {(['sql', 'prisma', 'openapi', 'json'] as const).map((fmt) => (
                      <button
                        key={fmt}
                        type="button"
                        onClick={() => downloadUrl(`/ai-studio/blueprints/${selected.id}/download`, { format: fmt })}
                        className="inline-flex items-center gap-1 rounded-lg bg-surface-container px-2.5 py-2 font-code-mono text-label-sm font-semibold text-on-surface hover:bg-surface-container-high"
                      >
                        <Icon name="download" className="text-[15px]" />.{fmt}
                      </button>
                    ))}
                  </div>
                </div>

                {selected.insights?.fallbackReason && (
                  <div className="rounded-lg bg-surface-container-low px-space-md py-space-sm font-body-sm text-body-sm text-on-surface-variant">
                    <Icon name="info" className="mr-1.5 inline text-[16px] text-primary" />
                    {selected.insights.fallbackReason}
                  </div>
                )}

                {/* Tabs */}
                <div className="flex flex-wrap gap-1 border-b border-outline-variant/25 pb-2">
                  {[
                    { k: 'tables', label: 'Tables & Insights' },
                    { k: 'sql', label: 'PostgreSQL SQL' },
                    { k: 'prisma', label: 'Prisma Schema' },
                    { k: 'openapi', label: 'OpenAPI 3.0' },
                    { k: 'api', label: 'Live REST API' },
                  ].map((t) => (
                    <button
                      key={t.k}
                      type="button"
                      onClick={() => setActiveTab(t.k as typeof activeTab)}
                      className={cx(
                        'rounded-lg px-space-md py-1.5 font-body-sm text-body-sm font-semibold',
                        activeTab === t.k ? 'bg-primary text-on-primary' : 'text-on-surface-variant hover:bg-surface-container',
                      )}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>

                {activeTab === 'tables' && (
                  <div className="space-y-space-md">
                    {selected.insights?.normalForm && (
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-full bg-primary-fixed px-2.5 py-0.5 font-code-mono text-label-sm font-semibold text-on-primary-fixed-variant">
                          {selected.insights.normalForm}
                        </span>
                        <span className="font-code-mono text-label-sm text-outline">
                          {selected.tablesJson.filter((t) => t.layer === 'dimension').length} dimension(s) · {selected.tablesJson.filter((t) => t.layer !== 'dimension').length} fact table(s) · {(selected.insights.denormalizedViews ?? []).length} denormalized view(s)
                        </span>
                      </div>
                    )}
                    {selected.insights?.summary && <p className="font-body-sm text-body-sm text-on-surface-variant">{selected.insights.summary}</p>}
                    {selected.tablesJson.map((t) => (
                      <div key={t.name} className="overflow-hidden rounded-xl ring-1 ring-outline-variant/30">
                        <div className="flex flex-wrap items-center justify-between gap-2 bg-surface-container-low px-space-md py-space-sm">
                          <div className="flex items-center gap-2">
                            <span className="font-code-mono text-body-sm font-semibold text-primary">
                              {selected.pgSchemaName}.{t.name}
                            </span>
                            <span
                              className={cx(
                                'rounded px-1.5 py-0.5 font-code-mono text-[10px] font-semibold uppercase',
                                t.layer === 'dimension'
                                  ? 'bg-secondary-fixed text-on-secondary-fixed'
                                  : t.layer === 'denormalized'
                                    ? 'bg-tertiary-fixed text-on-tertiary-fixed-variant'
                                    : 'bg-primary-fixed text-on-primary-fixed-variant',
                              )}
                            >
                              {t.layer === 'dimension' ? '3NF Dimension' : t.layer === 'denormalized' ? 'Denormalized' : '3NF Fact'}
                            </span>
                          </div>
                          <span className="font-code-mono text-label-sm text-outline">{t.columns.length} columns</span>
                        </div>
                        {t.rationale && <div className="border-b border-outline-variant/15 bg-surface-container-low/40 px-space-md py-1 text-label-md text-on-surface-variant">{t.rationale}</div>}
                        <table className="w-full text-left text-body-sm">
                          <thead>
                            <tr className="border-b border-outline-variant/20 font-label-sm text-label-sm uppercase text-outline">
                              <th className="px-space-md py-1.5">Column</th>
                              <th className="px-space-md py-1.5">PostgreSQL Type</th>
                              <th className="px-space-md py-1.5">Constraints</th>
                              <th className="px-space-md py-1.5">Description</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-outline-variant/15">
                            {t.columns.map((c) => (
                              <tr key={c.name}>
                                <td className="px-space-md py-1.5 font-code-mono font-semibold text-on-surface">{c.name}</td>
                                <td className="px-space-md py-1.5 font-code-mono text-primary">{c.pgType}</td>
                                <td className="px-space-md py-1.5 font-code-mono text-label-sm text-outline">
                                  {[c.primaryKey && 'PK', !c.nullable && !c.primaryKey && 'NOT NULL', c.unique && !c.primaryKey && 'UNIQUE', c.references && `FK→${c.references.table}`]
                                    .filter(Boolean)
                                    .join(', ') || 'nullable'}
                                </td>
                                <td className="px-space-md py-1.5 text-on-surface-variant">{c.description ?? '—'}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ))}

                    {(selected.insights?.denormalizedViews ?? []).length > 0 && (
                      <div className="space-y-space-sm pt-2">
                        <h3 className="font-label-md text-label-md font-semibold uppercase tracking-wider text-secondary">
                          Selective Denormalization Layer (Reporting &amp; API Views)
                        </h3>
                        {(selected.insights.denormalizedViews ?? []).map((v) => (
                          <div key={v.name} className="rounded-xl bg-secondary-fixed/20 p-space-md ring-1 ring-secondary/30">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-code-mono text-body-sm font-semibold text-on-surface">
                                {selected.pgSchemaName}.{v.name}
                              </span>
                              <span className="rounded bg-secondary-fixed px-2 py-0.5 font-code-mono text-[10px] font-semibold uppercase text-on-secondary-fixed">
                                {v.kind === 'MATERIALIZED_VIEW' ? 'Materialized View (Pre-Aggregated)' : 'Denormalized View (Flattened)'}
                              </span>
                            </div>
                            {v.description && <p className="mt-1 text-body-sm text-on-surface-variant">{v.description}</p>}
                            {v.rationale && <p className="mt-0.5 font-code-mono text-label-sm text-outline">{v.rationale}</p>}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {activeTab === 'sql' && <CodeBlock title="PostgreSQL DDL (.sql)" code={selected.ddlSql} onCopy={() => copyText(selected.ddlSql, 'SQL')} />}
                {activeTab === 'prisma' && <CodeBlock title="Prisma Schema (.prisma)" code={selected.prismaSchema} onCopy={() => copyText(selected.prismaSchema, 'Prisma schema')} />}
                {activeTab === 'openapi' && (
                  <CodeBlock title="OpenAPI 3.0.3 (.openapi.json)" code={JSON.stringify(selected.openapiSpec, null, 2)} onCopy={() => copyText(JSON.stringify(selected.openapiSpec, null, 2), 'OpenAPI spec')} />
                )}
                {activeTab === 'api' && (
                  <div className="space-y-space-md">
                    <div className="rounded-lg bg-surface-container-low p-space-md">
                      <div className="font-label-sm text-label-sm uppercase tracking-wider text-outline">Live Endpoint Base URL</div>
                      <div className="mt-1 font-code-mono text-body-sm font-semibold text-primary">{liveEndpoint}</div>
                      <p className="mt-1 text-label-md text-on-surface-variant">
                        {selected.status === 'LOADED'
                          ? 'Schema is loaded in PostgreSQL and ready to query with a Company API Key below.'
                          : 'Click "Load into PostgreSQL" above to activate this live endpoint.'}
                      </p>
                    </div>
                    <CodeBlock
                      title="cURL (GET records)"
                      code={`curl -H "X-API-Key: ${sampleKey}" \\\n  "${liveEndpoint}?page=1&pageSize=25"`}
                      onCopy={() => copyText(`curl -H "X-API-Key: ${sampleKey}" "${liveEndpoint}?page=1&pageSize=25"`, 'cURL snippet')}
                    />
                    <CodeBlock
                      title="JavaScript / TypeScript (fetch)"
                      code={`const res = await fetch("${liveEndpoint}?page=1&pageSize=25", {\n  headers: { "X-API-Key": "${sampleKey}" }\n});\nconst { items, total } = await res.json();`}
                      onCopy={() => copyText(`const res = await fetch("${liveEndpoint}?page=1&pageSize=25", { headers: { "X-API-Key": "${sampleKey}" } });\nconst { items, total } = await res.json();`, 'JS snippet')}
                    />
                    <CodeBlock
                      title="Python (requests)"
                      code={`import requests\nr = requests.get("${liveEndpoint}", headers={"X-API-Key": "${sampleKey}"}, params={"page": 1, "pageSize": 25})\nprint(r.json())`}
                      onCopy={() => copyText(`import requests\nr = requests.get("${liveEndpoint}", headers={"X-API-Key": "${sampleKey}"}, params={"page": 1, "pageSize": 25})\nprint(r.json())`, 'Python snippet')}
                    />
                  </div>
                )}
              </div>
            )}
          </section>
        </div>

        {/* Company API Keys Management */}
        <section className="rounded-xl bg-surface-container-lowest p-space-xl shadow-sm">
          <div className="flex flex-col justify-between gap-space-md sm:flex-row sm:items-center">
            <div>
              <h2 className="font-headline-md text-headline-md font-semibold text-on-surface">Developer API Keys</h2>
              <p className="font-body-sm text-body-sm text-on-surface-variant">
                Generate scoped API keys for external apps to connect to this company&apos;s loaded PostgreSQL tables via REST API.
              </p>
            </div>
          </div>

          <form
            className="mt-space-md flex flex-col gap-space-sm sm:flex-row sm:items-center"
            onSubmit={(e) => {
              e.preventDefault();
              if (keyName.trim()) createKey.mutate();
            }}
          >
            <input
              value={keyName}
              onChange={(e) => setKeyName(e.target.value)}
              placeholder="Key name (e.g. Mobile App Production)"
              className="h-10 flex-1 rounded-lg bg-surface-container-low px-space-md font-body-sm text-body-sm text-on-surface ring-1 ring-outline-variant/40"
            />
            <label className="inline-flex items-center gap-2 font-body-sm text-body-sm text-on-surface-variant">
              <input type="checkbox" checked={keyWrite} onChange={(e) => setKeyWrite(e.target.checked)} />
              Allow POST (write)
            </label>
            <button
              type="submit"
              disabled={!keyName.trim() || createKey.isPending}
              className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg bg-primary px-space-lg font-label-md text-label-md font-semibold text-on-primary shadow-sm hover:bg-primary-container disabled:opacity-50"
            >
              <Icon name="vpn_key" className="text-[18px]" /> Generate API Key
            </button>
          </form>

          {createdSecret && (
            <div className="mt-space-md flex flex-wrap items-center justify-between gap-space-sm rounded-lg bg-secondary-fixed/50 px-space-md py-space-sm">
              <div className="min-w-0 flex-1">
                <div className="font-label-sm text-label-sm font-semibold text-on-secondary-fixed">New API Key Secret (shown once — copy now)</div>
                <div className="truncate font-code-mono text-body-sm font-semibold text-on-surface">{createdSecret}</div>
              </div>
              <button
                type="button"
                onClick={() => copyText(createdSecret, 'API Key')}
                className="rounded-lg bg-surface-container-lowest px-space-md py-1.5 font-label-md text-label-md font-semibold text-primary shadow-sm"
              >
                Copy Key
              </button>
            </div>
          )}

          <div className="mt-space-md divide-y divide-outline-variant/20">
            {(keysQ.data?.items ?? []).map((k) => (
              <div key={k.id} className="flex flex-wrap items-center justify-between gap-space-sm py-space-sm">
                <div>
                  <div className="font-body-sm text-body-sm font-semibold text-on-surface">{k.name}</div>
                  <div className="font-code-mono text-label-sm text-outline">
                    {k.keyPrefix}… · Scopes: {k.scopes.join(', ')} · Created {fmtDateTime(k.createdAt)}
                    {k.lastUsedAt ? ` · Last used ${fmtDateTime(k.lastUsedAt)}` : ''}
                  </div>
                </div>
                {k.revokedAt ? (
                  <StatusPill status="FAILED" label="REVOKED" />
                ) : (
                  <button
                    type="button"
                    onClick={() => revokeKey.mutate(k.id)}
                    className="rounded-lg px-space-md py-1 font-label-md text-label-md font-semibold text-error hover:bg-error-container/40"
                  >
                    Revoke
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      </div>
    </UserShell>
  );
}

function CodeBlock({ title, code, onCopy }: { title: string; code: string; onCopy: () => void }) {
  return (
    <div className="overflow-hidden rounded-xl ring-1 ring-outline-variant/30">
      <div className="flex items-center justify-between bg-surface-container-low px-space-md py-space-xs">
        <span className="font-label-sm text-label-sm font-semibold uppercase tracking-wider text-outline">{title}</span>
        <button type="button" onClick={onCopy} className="inline-flex items-center gap-1 rounded px-2 py-1 font-label-sm text-label-sm font-semibold text-primary hover:bg-surface-container">
          <Icon name="content_copy" className="text-[14px]" /> Copy
        </button>
      </div>
      <pre className="max-h-96 overflow-auto bg-inverse-surface p-space-md font-code-mono text-label-sm text-inverse-on-surface">{code}</pre>
    </div>
  );
}
