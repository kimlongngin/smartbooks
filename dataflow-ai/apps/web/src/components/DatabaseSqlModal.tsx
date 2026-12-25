import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ErrorState, Icon, Modal, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { cx, fmtInt } from '@/lib/format';
import { toast } from '@/stores';

interface SqlStatementOption {
  id: string;
  label: string;
  category: 'DDL' | 'DQL' | 'DML';
  description: string;
  sql: string;
}

interface ExplorerTable {
  id: string;
  schema: string;
  name: string;
  kind: 'table' | 'view' | 'materialized_view';
  role: 'fact' | 'dimension' | 'view' | 'storage';
  rowCount: number | null;
  columns: {
    name: string;
    type: string;
    nullable: boolean;
    default: string | null;
    isPrimaryKey: boolean;
    foreignKeyRef: string | null;
  }[];
  primaryKey: string[];
  foreignKeys: { name: string; columns: string[]; refSchema: string; refTable: string; refColumns: string[]; definition: string }[];
  indexes: { name: string; definition: string; unique: boolean }[];
  createSql: string;
  sampleColumns: string[];
  sampleRows: Record<string, unknown>[];
}

interface DatasetSqlExplorerPayload {
  dataset: {
    id: string;
    name: string;
    storageKind: string;
    classification: string;
    rowCount: number;
    columnCount: number;
    normalizationLevel: string;
  };
  tables: ExplorerTable[];
  fullSchemaDdl: string;
  statements: SqlStatementOption[];
}

const ROLE_BADGE: Record<ExplorerTable['role'], { label: string; cls: string; icon: string }> = {
  fact: { label: 'FACT', cls: 'bg-indigo-100 text-indigo-700', icon: 'hub' },
  dimension: { label: 'DIM', cls: 'bg-emerald-100 text-emerald-700', icon: 'category' },
  view: { label: 'VIEW', cls: 'bg-violet-100 text-violet-700', icon: 'visibility' },
  storage: { label: 'TABLE', cls: 'bg-slate-100 text-slate-700', icon: 'table_chart' },
};

const CAT_BADGE: Record<SqlStatementOption['category'], string> = {
  DDL: 'bg-indigo-500/20 text-indigo-300',
  DQL: 'bg-emerald-500/20 text-emerald-300',
  DML: 'bg-amber-500/20 text-amber-300',
};

export function DatabaseSqlModal({
  datasetId,
  datasetName,
  open,
  onClose,
}: {
  datasetId: string | null | undefined;
  datasetName?: string;
  open: boolean;
  onClose: () => void;
}) {
  const [selectedTableId, setSelectedTableId] = useState<string>('');
  const [activeTab, setActiveTab] = useState<'sql' | 'structure' | 'data'>('sql');
  const [selectedStmtId, setSelectedStmtId] = useState<string>('ddl_table');

  const q = useQuery({
    queryKey: ['dataset-sql-explorer', datasetId],
    queryFn: () => api<DatasetSqlExplorerPayload>(`/datasets/${datasetId}/database-sql`),
    enabled: open && Boolean(datasetId),
  });

  useEffect(() => {
    if (q.data?.tables.length && !selectedTableId) {
      setSelectedTableId(q.data.tables[0].id);
    }
  }, [q.data, selectedTableId]);

  useEffect(() => {
    if (!open) {
      setSelectedTableId('');
      setActiveTab('sql');
      setSelectedStmtId('ddl_table');
    }
  }, [open]);

  const tables = q.data?.tables ?? [];
  const currentTable = tables.find((t) => t.id === selectedTableId) ?? tables[0];
  const statements = q.data?.statements ?? [];

  const activeSql =
    selectedStmtId === 'ddl_table'
      ? currentTable?.createSql ?? ''
      : statements.find((s) => s.id === selectedStmtId)?.sql ?? q.data?.fullSchemaDdl ?? '';

  const activeDesc =
    selectedStmtId === 'ddl_table'
      ? `PostgreSQL CREATE ${currentTable?.kind === 'view' ? 'VIEW' : 'TABLE'} DDL with keys and indexes for ${currentTable?.id ?? ''}.`
      : statements.find((s) => s.id === selectedStmtId)?.description ?? '';

  const copySql = async () => {
    try {
      await navigator.clipboard.writeText(activeSql);
      toast.success('SQL copied to clipboard');
    } catch {
      toast.error('Could not copy to clipboard');
    }
  };

  const downloadSql = () => {
    const slug = (q.data?.dataset.name ?? datasetName ?? 'schema').toLowerCase().replace(/[^a-z0-9]+/g, '_');
    const filename = `${slug}_${selectedStmtId}.sql`;
    const blob = new Blob([activeSql], { type: 'application/sql;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
    toast.success(`Downloaded ${filename}`);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`3NF Database & SQL Studio${datasetName ? ` — ${datasetName}` : ''}`}
      wide
    >
      {q.isPending ? (
        <div className="space-y-3 py-4">
          <Skeleton className="h-10 w-full rounded-2xl" />
          <div className="grid grid-cols-12 gap-4">
            <Skeleton className="col-span-4 h-72 rounded-2xl" />
            <Skeleton className="col-span-8 h-72 rounded-2xl" />
          </div>
        </div>
      ) : q.isError || !q.data ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} title="Could not load 3NF database metadata" />
      ) : (
        <div className="space-y-4">
          {/* Top Summary Strip */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-surface-container-low/80 px-4 py-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-indigo-100 px-3 py-1 font-bold text-indigo-800">
                <Icon name="schema" className="text-[15px]" />
                {q.data.dataset.normalizationLevel}
              </span>
              <span className="font-code-mono text-outline">
                {tables.length} object{tables.length === 1 ? '' : 's'} · {fmtInt(q.data.dataset.rowCount)} rows · {q.data.dataset.columnCount} cols
              </span>
            </div>
            <div className="inline-flex rounded-full bg-surface-container p-0.5">
              {(
                [
                  { k: 'sql', icon: 'code', label: 'SQL Statements' },
                  { k: 'structure', icon: 'table_chart', label: '3NF Columns & Keys' },
                  { k: 'data', icon: 'dataset', label: 'Live Table Data' },
                ] as const
              ).map((t) => (
                <button
                  key={t.k}
                  type="button"
                  onClick={() => setActiveTab(t.k)}
                  className={cx(
                    'inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold transition-colors',
                    activeTab === t.k ? 'bg-primary text-white shadow-xs' : 'text-on-surface-variant hover:text-on-surface',
                  )}
                >
                  <Icon name={t.icon} className="text-[15px]" />
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            {/* Left Pane: 3NF Tables & Views */}
            <aside className="space-y-1.5 rounded-2xl bg-surface-container-low/60 p-2.5 ring-1 ring-outline-variant/15 lg:col-span-4 xl:col-span-3">
              <div className="px-2 pb-1 text-[10px] font-bold uppercase tracking-wider text-outline">
                PostgreSQL 3NF Tables ({tables.length})
              </div>
              <div className="max-h-[420px] space-y-1 overflow-y-auto pr-0.5">
                {tables.map((t) => {
                  const rb = ROLE_BADGE[t.role];
                  const active = currentTable?.id === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setSelectedTableId(t.id)}
                      className={cx(
                        'flex w-full flex-col gap-1 rounded-xl px-3 py-2.5 text-left transition-colors',
                        active ? 'bg-surface-container-lowest shadow-xs ring-1 ring-primary/40' : 'hover:bg-surface-container-lowest/70',
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-code-mono text-xs font-bold text-on-surface" title={t.id}>
                          {t.schema}.{t.name}
                        </span>
                        <span className={cx('shrink-0 rounded-md px-1.5 py-0.5 font-code-mono text-[9px] font-bold', rb.cls)}>
                          {rb.label}
                        </span>
                      </div>
                      <div className="flex items-center justify-between font-code-mono text-[10px] text-outline">
                        <span>{t.columns.length} cols · {t.foreignKeys.length} FK</span>
                        <span>{t.rowCount !== null ? `${fmtInt(t.rowCount)} rows` : 'view'}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </aside>

            {/* Right Pane */}
            <div className="min-w-0 lg:col-span-8 xl:col-span-9">
              {activeTab === 'sql' && (
                <div className="space-y-3">
                  {/* SQL Statement Option Selector */}
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => setSelectedStmtId('ddl_table')}
                      className={cx(
                        'inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold transition-colors',
                        selectedStmtId === 'ddl_table' ? 'bg-primary text-white shadow-xs' : 'bg-surface-container-low text-on-surface-variant hover:bg-surface-container',
                      )}
                    >
                      <Icon name="table_view" className="text-[14px]" />
                      CREATE TABLE ({currentTable?.name})
                    </button>
                    {statements.map((st) => (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => setSelectedStmtId(st.id)}
                        className={cx(
                          'inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold transition-colors',
                          selectedStmtId === st.id ? 'bg-primary text-white shadow-xs' : 'bg-surface-container-low text-on-surface-variant hover:bg-surface-container',
                        )}
                      >
                        <span className={cx('rounded px-1 py-0.2 font-code-mono text-[9px]', selectedStmtId === st.id ? 'bg-white/20 text-white' : 'bg-surface-container-high text-outline')}>
                          {st.category}
                        </span>
                        {st.label}
                      </button>
                    ))}
                  </div>

                  {/* SQL Code Panel */}
                  <div className="overflow-hidden rounded-2xl bg-[#0f172a] text-slate-100 shadow-md ring-1 ring-slate-800">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/90 px-4 py-2.5">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className={cx('rounded px-1.5 py-0.5 font-code-mono text-[10px] font-bold', CAT_BADGE[statements.find((s) => s.id === selectedStmtId)?.category ?? 'DDL'])}>
                            {statements.find((s) => s.id === selectedStmtId)?.category ?? 'DDL'}
                          </span>
                          <span className="truncate text-xs font-semibold text-slate-200">{activeDesc}</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={copySql}
                          className="inline-flex h-7 items-center gap-1 rounded-full bg-white/10 px-3 text-[11px] font-bold text-white hover:bg-white/20"
                        >
                          <Icon name="content_copy" className="text-[13px]" /> Copy SQL
                        </button>
                        <button
                          type="button"
                          onClick={downloadSql}
                          className="inline-flex h-7 items-center gap-1 rounded-full bg-indigo-500 px-3 text-[11px] font-bold text-white hover:bg-indigo-400"
                        >
                          <Icon name="download" className="text-[13px]" /> Download .sql
                        </button>
                      </div>
                    </div>
                    <pre className="max-h-[360px] overflow-auto p-4 font-code-mono text-xs leading-relaxed text-emerald-300">
                      <code>{activeSql}</code>
                    </pre>
                  </div>
                </div>
              )}

              {activeTab === 'structure' && currentTable && (
                <div className="space-y-3">
                  <div className="overflow-hidden rounded-2xl bg-surface-container-lowest ring-1 ring-outline-variant/15">
                    <div className="max-h-[340px] overflow-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="sticky top-0 border-b border-outline-variant/15 bg-surface-container-low uppercase text-outline">
                          <tr>
                            <th className="px-4 py-2.5">Column</th>
                            <th className="px-3 py-2.5">PostgreSQL Type</th>
                            <th className="px-3 py-2.5">Key / Relation</th>
                            <th className="px-3 py-2.5">Nullable</th>
                            <th className="px-3 py-2.5">Default</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-outline-variant/10 font-code-mono">
                          {currentTable.columns.map((c) => (
                            <tr key={c.name} className="hover:bg-surface-container-low/40">
                              <td className="px-4 py-2 font-bold text-on-surface">{c.name}</td>
                              <td className="px-3 py-2 text-indigo-700">{c.type}</td>
                              <td className="px-3 py-2">
                                <div className="flex flex-wrap gap-1">
                                  {c.isPrimaryKey && (
                                    <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">PK</span>
                                  )}
                                  {c.foreignKeyRef && (
                                    <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800">
                                      FK → {c.foreignKeyRef}
                                    </span>
                                  )}
                                  {!c.isPrimaryKey && !c.foreignKeyRef && <span className="text-outline">—</span>}
                                </div>
                              </td>
                              <td className="px-3 py-2 text-outline">{c.nullable ? 'YES' : 'NOT NULL'}</td>
                              <td className="max-w-[180px] truncate px-3 py-2 text-outline" title={c.default ?? ''}>
                                {c.default ?? '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {currentTable.indexes.length > 0 && (
                    <div className="rounded-2xl bg-surface-container-low/70 p-3 text-xs">
                      <div className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-outline">Indexes ({currentTable.indexes.length})</div>
                      <div className="space-y-1 font-code-mono text-[11px] text-on-surface-variant">
                        {currentTable.indexes.map((ix) => (
                          <div key={ix.name} className="truncate" title={ix.definition}>
                            • {ix.definition}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {activeTab === 'data' && currentTable && (
                <div className="overflow-hidden rounded-2xl bg-surface-container-lowest ring-1 ring-outline-variant/15">
                  {currentTable.sampleRows.length === 0 ? (
                    <div className="flex flex-col items-center justify-center gap-2 py-14 text-center text-xs text-outline">
                      <Icon name="table_rows" className="text-[28px] text-outline/60" />
                      <div className="font-bold text-on-surface">No live sample rows for {currentTable.schema}.{currentTable.name}</div>
                      <p className="max-w-md">
                        {q.data.dataset.storageKind === 'sales_3nf'
                          ? 'Run the ETL pipeline to populate this table.'
                          : 'Switch to the fact table to inspect the live rows committed in ds.dataset_rows, or use the 3NF CREATE TABLE DDL to materialize dimension tables.'}
                      </p>
                    </div>
                  ) : (
                    <div className="max-h-[400px] overflow-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="sticky top-0 border-b border-outline-variant/15 bg-surface-container-low font-code-mono text-[11px] text-outline">
                          <tr>
                            {currentTable.sampleColumns.map((col) => (
                              <th key={col} className="whitespace-nowrap px-3 py-2.5 font-bold">
                                {col}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-outline-variant/10 font-code-mono text-[11px]">
                          {currentTable.sampleRows.map((row, idx) => (
                            <tr key={idx} className="hover:bg-surface-container-low/40">
                              {currentTable.sampleColumns.map((col) => {
                                const val = row[col];
                                const str = val === null || val === undefined ? 'NULL' : typeof val === 'object' ? JSON.stringify(val) : String(val);
                                return (
                                  <td key={col} className="max-w-[200px] truncate whitespace-nowrap px-3 py-2 text-on-surface" title={str}>
                                    {val === null || val === undefined ? <span className="italic text-outline">NULL</span> : str}
                                  </td>
                                );
                              })}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}
