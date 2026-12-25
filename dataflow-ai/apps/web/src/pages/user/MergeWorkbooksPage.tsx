import { useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { AdminHero } from '@/components/AdminHero';
import { EmptyState, ErrorState, Icon, Skeleton, StatusPill } from '@/components/ui';
import { api, downloadUrl, errorMessage, uploadFile } from '@/lib/api';
import { cx, fmtBytes, fmtInt } from '@/lib/format';
import { toast, useActiveCompany } from '@/stores';

interface SheetInfo {
  name: string;
  headerRow: number;
  headers: string[];
  dataRowCount: number;
  columnCount: number;
}
interface UploadFileRow {
  id: string;
  originalName: string;
  extension: string;
  sizeBytes: number;
  status: string;
  sheets: SheetInfo[];
  createdAt: string;
}
interface SelectedSource {
  key: string;
  fileId: string;
  fileName: string;
  sheetName: string;
  headers: string[];
  dataRowCount: number;
}
interface MergeResponse {
  file: { id: string; originalName: string };
  dataset: { id: string; name: string; status: string } | null;
  stats: { sourceCount: number; inputRows: number; outputRows: number; columnCount: number; duplicatesRemoved: number };
  headers: string[];
  previewRows: (string | number | boolean | null)[][];
}

export default function MergeWorkbooksPage() {
  const activeCompany = useActiveCompany();
  const qc = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [selected, setSelected] = useState<SelectedSource[]>([]);
  const [name, setName] = useState('');
  const [mode, setMode] = useState<'append' | 'join'>('append');
  const [columnStrategy, setColumnStrategy] = useState<'union' | 'intersection'>('union');
  const [joinType, setJoinType] = useState<'left' | 'inner'>('left');
  const [joinKey, setJoinKey] = useState('');
  const [includeSourceColumns, setIncludeSourceColumns] = useState(true);
  const [deduplicate, setDeduplicate] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [result, setResult] = useState<MergeResponse | null>(null);

  const uploadsQ = useQuery({
    queryKey: ['uploads', 'merge-sources', activeCompany?.id],
    queryFn: () => api<{ items: UploadFileRow[]; total: number }>('/uploads', { query: { status: 'PARSED', pageSize: 50 } }),
  });

  const files = uploadsQ.data?.items ?? [];

  const toggleSheet = (f: UploadFileRow, s: SheetInfo) => {
    const key = `${f.id}::${s.name}`;
    setSelected((cur) => {
      if (cur.some((x) => x.key === key)) return cur.filter((x) => x.key !== key);
      return [...cur, { key, fileId: f.id, fileName: f.originalName, sheetName: s.name, headers: s.headers ?? [], dataRowCount: s.dataRowCount }];
    });
  };

  const selectAllSheetsOfFile = (f: UploadFileRow) => {
    setSelected((cur) => {
      const existingKeys = new Set(cur.map((x) => x.key));
      const allSelected = f.sheets.every((s) => existingKeys.has(`${f.id}::${s.name}`));
      if (allSelected) return cur.filter((x) => x.fileId !== f.id);
      const additions = f.sheets
        .filter((s) => !existingKeys.has(`${f.id}::${s.name}`))
        .map((s) => ({ key: `${f.id}::${s.name}`, fileId: f.id, fileName: f.originalName, sheetName: s.name, headers: s.headers ?? [], dataRowCount: s.dataRowCount }));
      return [...cur, ...additions];
    });
  };

  // Common headers across all selected sources (for Join Key dropdown)
  const commonHeaders = useMemo(() => {
    if (selected.length < 2) return [];
    const first = selected[0].headers;
    const otherSets = selected.slice(1).map((s) => new Set(s.headers.map((h) => h.trim().toLowerCase())));
    return first.filter((h) => h.trim() && otherSets.every((set) => set.has(h.trim().toLowerCase())));
  }, [selected]);

  const handleMultiUpload = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setUploading(true);
    let okCount = 0;
    try {
      for (const f of Array.from(fileList)) {
        try {
          await uploadFile('/uploads', f);
          okCount++;
        } catch (e) {
          toast.error(`${f.name}: ${errorMessage(e)}`);
        }
      }
      if (okCount > 0) {
        toast.success(`Uploaded ${okCount} file(s)`);
        await qc.invalidateQueries({ queryKey: ['uploads'] });
      }
    } finally {
      setUploading(false);
    }
  };

  const merge = useMutation({
    mutationFn: () =>
      api<MergeResponse>('/uploads/merge', {
        method: 'POST',
        body: {
          name: name.trim() || `Merged_${new Date().toISOString().slice(0, 10)}`,
          mode,
          columnStrategy,
          joinType,
          joinKey: mode === 'join' ? joinKey || commonHeaders[0] : undefined,
          includeSourceColumns,
          deduplicate,
          createDataset: true,
          sources: selected.map((s) => ({ fileId: s.fileId, sheetName: s.sheetName })),
        },
      }),
    onSuccess: async (res) => {
      setResult(res);
      toast.success(`Merged ${res.stats.sourceCount} sheets into ${fmtInt(res.stats.outputRows)} rows`);
      await qc.invalidateQueries({ queryKey: ['uploads'] });
      await qc.invalidateQueries({ queryKey: ['datasets'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <UserShell breadcrumb="Merge Excel">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-space-lg py-space-xl">
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".xlsx,.xls,.csv"
          className="hidden"
          onChange={(e) => {
            void handleMultiUpload(e.target.files);
            e.target.value = '';
          }}
        />
        <AdminHero
          icon="merge"
          title="Merge Excel & Sheets"
          badge={<span className="rounded-full bg-white/15 px-3 py-0.5 font-code-mono text-xs font-semibold">{selected.length} selected</span>}
          actions={
            <button
              type="button"
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white px-4 text-xs font-bold text-[#141b2d] shadow-sm hover:opacity-95 disabled:opacity-50"
            >
              <Icon name="upload_file" className="text-[17px]" />
              {uploading ? 'Uploading…' : 'Upload Files'}
            </button>
          }
        />

        {/* Main 2-column workspace */}
        <div className="grid grid-cols-1 gap-space-lg xl:grid-cols-12">
          {/* Left: File & Sheet Picker */}
          <section className="rounded-xl bg-surface-container-lowest p-space-lg shadow-sm xl:col-span-7">
            <div className="mb-space-md flex items-center justify-between">
              <h2 className="font-headline-md text-headline-md font-semibold text-on-surface">
                1. Select Files &amp; Worksheets ({selected.length} selected)
              </h2>
              {selected.length > 0 && (
                <button type="button" onClick={() => setSelected([])} className="font-label-sm text-label-sm font-semibold text-error hover:underline">
                  Clear selection
                </button>
              )}
            </div>

            {uploadsQ.isError ? (
              <ErrorState error={uploadsQ.error} onRetry={() => uploadsQ.refetch()} />
            ) : uploadsQ.isLoading ? (
              <Skeleton className="h-56" />
            ) : files.length === 0 ? (
              <EmptyState
                icon="table_chart"
                title="No uploaded files in this company yet"
                description="Upload two or more Excel/CSV files (or a single multi-sheet Excel workbook) using the button above."
              />
            ) : (
              <div className="space-y-space-sm">
                {files.map((f) => {
                  const sheets = Array.isArray(f.sheets) ? f.sheets : [];
                  const allPicked = sheets.length > 0 && sheets.every((s) => selected.some((x) => x.key === `${f.id}::${s.name}`));
                  return (
                    <div key={f.id} className="rounded-xl bg-surface-container-low p-space-md">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-space-sm">
                          <Icon name={f.extension === 'csv' ? 'csv' : 'description'} className="text-body-lg text-primary" />
                          <div className="min-w-0">
                            <div className="truncate font-body-sm text-body-sm font-semibold text-on-surface">{f.originalName}</div>
                            <div className="font-code-mono text-label-sm text-outline">
                              {f.extension.toUpperCase()} · {fmtBytes(f.sizeBytes)} · {sheets.length} sheet{sheets.length === 1 ? '' : 's'}
                            </div>
                          </div>
                        </div>
                        {sheets.length > 1 && (
                          <button
                            type="button"
                            onClick={() => selectAllSheetsOfFile(f)}
                            className="rounded-lg bg-surface-container-lowest px-2.5 py-1 font-label-sm text-label-sm font-semibold text-primary shadow-sm hover:bg-primary-fixed/40"
                          >
                            {allPicked ? 'Unselect All Sheets' : 'Select All Sheets'}
                          </button>
                        )}
                      </div>
                      <div className="mt-space-sm flex flex-wrap gap-2">
                        {sheets.map((s) => {
                          const key = `${f.id}::${s.name}`;
                          const checked = selected.some((x) => x.key === key);
                          return (
                            <button
                              key={key}
                              type="button"
                              onClick={() => toggleSheet(f, s)}
                              className={cx(
                                'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-body-sm text-body-sm transition-colors',
                                checked
                                  ? 'bg-primary text-on-primary shadow-sm'
                                  : 'bg-surface-container-lowest text-on-surface ring-1 ring-outline-variant/40 hover:bg-surface-container',
                              )}
                            >
                              <Icon name={checked ? 'check_box' : 'check_box_outline_blank'} className="text-[16px]" />
                              <span className="font-semibold">{s.name}</span>
                              <span className={cx('font-code-mono text-[11px]', checked ? 'text-on-primary/80' : 'text-outline')}>
                                ({fmtInt(s.dataRowCount)}×{s.columnCount})
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Right: Merge Configuration */}
          <section className="flex flex-col gap-space-md rounded-xl bg-surface-container-lowest p-space-lg shadow-sm xl:col-span-5">
            <h2 className="font-headline-md text-headline-md font-semibold text-on-surface">2. Configure Merge</h2>

            <div>
              <label className="font-label-sm text-label-sm font-semibold uppercase tracking-wider text-outline" htmlFor="merge-name">
                Merged Output Name
              </label>
              <input
                id="merge-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Q1 Combined Regional Sales"
                className="mt-1 h-10 w-full rounded-lg bg-surface-container-low px-space-md text-body-sm text-on-surface ring-1 ring-outline-variant/40 focus:outline-none focus:ring-2 focus:ring-primary"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setMode('append')}
                className={cx(
                  'rounded-xl p-space-md text-left transition-colors',
                  mode === 'append' ? 'bg-primary-fixed/60 ring-2 ring-primary' : 'bg-surface-container-low hover:bg-surface-container',
                )}
              >
                <div className="flex items-center gap-1.5 font-body-sm text-body-sm font-semibold text-on-surface">
                  <Icon name="view_agenda" className="text-[18px] text-primary" /> Append Rows
                </div>
                <p className="mt-0.5 text-label-sm text-on-surface-variant">Stack sheets/files vertically (e.g. Jan + Feb + Mar)</p>
              </button>
              <button
                type="button"
                onClick={() => setMode('join')}
                className={cx(
                  'rounded-xl p-space-md text-left transition-colors',
                  mode === 'join' ? 'bg-primary-fixed/60 ring-2 ring-primary' : 'bg-surface-container-low hover:bg-surface-container',
                )}
              >
                <div className="flex items-center gap-1.5 font-body-sm text-body-sm font-semibold text-on-surface">
                  <Icon name="join_inner" className="text-[18px] text-primary" /> Join Columns
                </div>
                <p className="mt-0.5 text-label-sm text-on-surface-variant">Match rows horizontally on a shared key (e.g. SKU)</p>
              </button>
            </div>

            {mode === 'append' ? (
              <div className="space-y-space-sm rounded-xl bg-surface-container-low p-space-md">
                <div>
                  <label className="font-label-sm text-label-sm font-semibold text-on-surface" htmlFor="col-strategy">
                    Column Alignment
                  </label>
                  <select
                    id="col-strategy"
                    value={columnStrategy}
                    onChange={(e) => setColumnStrategy(e.target.value as 'union' | 'intersection')}
                    className="mt-1 h-9 w-full rounded-lg bg-surface-container-lowest px-space-sm text-body-sm text-on-surface ring-1 ring-outline-variant/40"
                  >
                    <option value="union">Union — keep all columns from every sheet</option>
                    <option value="intersection">Intersection — keep only shared columns</option>
                  </select>
                </div>
                <label className="flex items-center gap-2 text-body-sm text-on-surface">
                  <input type="checkbox" checked={includeSourceColumns} onChange={(e) => setIncludeSourceColumns(e.target.checked)} />
                  Include <code className="font-code-mono text-label-sm">_source_file</code> &amp; <code className="font-code-mono text-label-sm">_source_sheet</code> columns
                </label>
                <label className="flex items-center gap-2 text-body-sm text-on-surface">
                  <input type="checkbox" checked={deduplicate} onChange={(e) => setDeduplicate(e.target.checked)} />
                  Remove exact duplicate rows across merged sources
                </label>
              </div>
            ) : (
              <div className="space-y-space-sm rounded-xl bg-surface-container-low p-space-md">
                <div>
                  <label className="font-label-sm text-label-sm font-semibold text-on-surface" htmlFor="join-key">
                    Shared Join Key Column
                  </label>
                  <select
                    id="join-key"
                    value={joinKey || commonHeaders[0] || ''}
                    onChange={(e) => setJoinKey(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg bg-surface-container-lowest px-space-sm text-body-sm text-on-surface ring-1 ring-outline-variant/40"
                  >
                    {commonHeaders.length === 0 ? (
                      <option value="">No shared column names found across selected sheets</option>
                    ) : (
                      commonHeaders.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))
                    )}
                  </select>
                </div>
                <div>
                  <label className="font-label-sm text-label-sm font-semibold text-on-surface" htmlFor="join-type">
                    Join Type
                  </label>
                  <select
                    id="join-type"
                    value={joinType}
                    onChange={(e) => setJoinType(e.target.value as 'left' | 'inner')}
                    className="mt-1 h-9 w-full rounded-lg bg-surface-container-lowest px-space-sm text-body-sm text-on-surface ring-1 ring-outline-variant/40"
                  >
                    <option value="left">Left Join — keep all rows from first selected sheet</option>
                    <option value="inner">Inner Join — keep only matching keys</option>
                  </select>
                </div>
              </div>
            )}

            {/* Selected queue */}
            {selected.length > 0 && (
              <div className="rounded-xl bg-surface-container-low p-space-sm">
                <div className="mb-1 px-1 font-label-sm text-[11px] uppercase tracking-wider text-outline">Merge Order</div>
                <ol className="space-y-1 text-label-md">
                  {selected.map((s, idx) => (
                    <li key={s.key} className="flex items-center justify-between gap-2 rounded-lg bg-surface-container-lowest px-2.5 py-1.5">
                      <span className="truncate font-medium text-on-surface">
                        {idx + 1}. {s.fileName} <span className="font-code-mono text-primary">/ {s.sheetName}</span>
                      </span>
                      <button
                        type="button"
                        aria-label={`Remove ${s.sheetName}`}
                        onClick={() => setSelected((cur) => cur.filter((x) => x.key !== s.key))}
                        className="text-outline hover:text-error"
                      >
                        <Icon name="close" className="text-[16px]" />
                      </button>
                    </li>
                  ))}
                </ol>
              </div>
            )}

            <button
              type="button"
              disabled={selected.length < 2 || merge.isPending || (mode === 'join' && commonHeaders.length === 0)}
              onClick={() => merge.mutate()}
              className="mt-auto inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-primary to-primary-container px-space-xl font-headline-sm text-headline-sm text-on-primary shadow-md hover:shadow-lg disabled:opacity-50"
            >
              <Icon name="merge" className="text-[20px]" />
              {merge.isPending ? 'Merging Sheets…' : `Merge ${selected.length} Source${selected.length === 1 ? '' : 's'} & Create Dataset`}
            </button>
          </section>
        </div>

        {/* Merge Result Preview */}
        {result && (
          <section className="flex flex-col gap-space-md rounded-xl bg-surface-container-lowest p-space-xl shadow-sm ring-2 ring-secondary/40">
            <div className="flex flex-wrap items-center justify-between gap-space-md">
              <div>
                <div className="flex items-center gap-space-sm">
                  <StatusPill status="READY" label="MERGED" />
                  <h2 className="font-headline-md text-headline-md font-bold text-on-surface">{result.file.originalName}</h2>
                </div>
                <p className="mt-1 font-code-mono text-label-sm text-outline">
                  {result.stats.sourceCount} sources → {fmtInt(result.stats.outputRows)} rows × {result.stats.columnCount} columns
                  {result.stats.duplicatesRemoved > 0 ? ` (${fmtInt(result.stats.duplicatesRemoved)} duplicates removed)` : ''}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-space-sm">
                <button
                  type="button"
                  onClick={() => downloadUrl(`/uploads/${result.file.id}/download`)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-surface-container px-space-md py-2 font-label-md text-label-md font-semibold text-on-surface hover:bg-surface-container-high"
                >
                  <Icon name="download" className="text-[18px]" /> Download Merged .xlsx
                </button>
                {result.dataset && (
                  <Link
                    to={`/app/analysis/${result.dataset.id}`}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-space-lg py-2 font-label-md text-label-md font-semibold text-on-primary shadow-sm hover:bg-primary-container"
                  >
                    <Icon name="analytics" className="text-[18px]" /> Analyze &amp; Run ETL
                  </Link>
                )}
              </div>
            </div>

            <div className="overflow-x-auto rounded-lg ring-1 ring-outline-variant/30">
              <table className="w-full text-left font-code-mono text-label-sm">
                <thead>
                  <tr className="bg-surface-container-low text-outline">
                    {result.headers.map((h) => (
                      <th key={h} className="whitespace-nowrap px-3 py-2 font-semibold">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-outline-variant/15">
                  {result.previewRows.map((row, ri) => (
                    <tr key={ri} className="hover:bg-surface-container-low/50">
                      {row.map((cell, ci) => (
                        <td key={ci} className="max-w-[220px] truncate whitespace-nowrap px-3 py-1.5 text-on-surface">
                          {cell === null || cell === undefined ? '—' : String(cell)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </div>
    </UserShell>
  );
}
