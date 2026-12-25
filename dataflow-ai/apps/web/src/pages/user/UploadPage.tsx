import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { Button, ErrorState, Icon, Skeleton, UnavailableButton } from '@/components/ui';
import { api, errorMessage, uploadFile } from '@/lib/api';
import { cx, fmtBytes, fmtInt } from '@/lib/format';
import { toast } from '@/stores';

interface Limits {
  maxBytes: number;
  maxMb: number;
  extensions: string[];
  maxSheetRows: number;
  designAdvertisedMb: number;
}
interface SheetInfo {
  name: string;
  headerRow: number;
  headers: string[];
  dataRowCount: number;
  columnCount: number;
  range: string | null;
}
interface UploadedFile {
  id: string;
  originalName: string;
  extension: string;
  sizeBytes: number;
  sha256: string;
  status: string;
  sheets: SheetInfo[];
}
interface PreviewColumn {
  name: string;
  inferredType: string;
  semanticRole: string;
  nullCount: number;
  canonicalField: string | null;
}
interface Preview {
  sheetName: string;
  headerRow: number;
  headers: string[];
  totalRows: number;
  rows: { rowNumber: number; values: (string | number | boolean | null)[] }[];
  columns: PreviewColumn[];
  inferenceSampleSize: number;
  classification: { type: 'beverage_sales' | 'generic'; confidence: number; evidence: { matchedRequired?: string[]; missingRequired?: string[] } };
}

function typeBadge(c: PreviewColumn) {
  if (c.semanticRole === 'identifier') return { icon: 'key', label: 'Key', cls: 'bg-primary-fixed text-on-primary-fixed-variant' };
  switch (c.inferredType) {
    case 'date':
      return { icon: 'calendar_month', label: 'Date', cls: 'bg-secondary-fixed/60 text-on-secondary-fixed-variant' };
    case 'integer':
      return { icon: 'tag', label: 'Integer', cls: 'bg-primary-fixed text-on-primary-fixed-variant' };
    case 'decimal':
      return { icon: 'attach_money', label: 'Decimal', cls: 'bg-secondary-fixed text-on-secondary-fixed-variant' };
    case 'boolean':
      return { icon: 'toggle_on', label: 'Boolean', cls: 'bg-tertiary-fixed text-on-tertiary-fixed-variant' };
    case 'empty':
      return { icon: 'block', label: 'Empty', cls: 'bg-error-container text-on-error-container' };
    default:
      return { icon: 'category', label: c.semanticRole === 'dimension' ? 'Category' : 'Text', cls: 'bg-surface-container-high text-on-surface-variant' };
  }
}

export default function UploadPage() {
  const nav = useNavigate();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [file, setFile] = useState<UploadedFile | null>(null);
  const [sheet, setSheet] = useState<string | null>(null);
  const [headerRow, setHeaderRow] = useState<number | undefined>(undefined);
  const [headerInput, setHeaderInput] = useState('');
  const [name, setName] = useState('');

  const limits = useQuery({ queryKey: ['upload-limits'], queryFn: () => api<Limits>('/uploads/limits') });

  const preview = useQuery({
    queryKey: ['sheet-preview', file?.id, sheet, headerRow],
    queryFn: () => api<Preview>(`/uploads/${file!.id}/sheets/${encodeURIComponent(sheet!)}/preview`, { query: { limit: 10, headerRow } }),
    enabled: Boolean(file && sheet),
  });

  useEffect(() => {
    if (preview.data) setHeaderInput(String(preview.data.headerRow));
  }, [preview.data]);

  const selectSheet = useCallback(
    (f: UploadedFile, s: string) => {
      setSheet(s);
      setHeaderRow(undefined);
      const base = f.originalName.replace(/\.[^.]+$/, '');
      setName(f.sheets.length > 1 ? `${base} / ${s}` : base);
    },
    [setSheet],
  );

  const startUpload = async (f: File) => {
    setUploadError(null);
    const ext = f.name.split('.').pop()?.toLowerCase() ?? '';
    const lim = limits.data;
    if (lim && !lim.extensions.includes(ext)) return setUploadError(`Unsupported file type ".${ext}". Allowed: ${lim.extensions.map((e) => `.${e}`).join(', ')}`);
    if (lim && f.size > lim.maxBytes) return setUploadError(`File is ${fmtBytes(f.size)}; the configured maximum is ${fmtBytes(lim.maxBytes)}.`);
    if (f.size === 0) return setUploadError('File is empty.');
    setProgress(0);
    try {
      const r = await uploadFile<{ file: UploadedFile }>('/uploads', f, setProgress);
      setFile(r.file);
      const first = r.file.sheets.find((s) => s.dataRowCount > 0) ?? r.file.sheets[0];
      if (first) selectSheet(r.file, first.name);
      toast.success(`${r.file.originalName} uploaded`);
    } catch (e) {
      setUploadError(errorMessage(e));
    } finally {
      setProgress(null);
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const f = e.dataTransfer.files?.[0];
    if (f) void startUpload(f);
  };

  const createDataset = useMutation({
    mutationFn: () => api<{ dataset: { id: string } }>('/datasets', { body: { fileId: file!.id, sheetName: sheet!, headerRow: preview.data?.headerRow, name: name.trim() || undefined } }),
    onSuccess: (r) => nav(`/app/analysis/${r.dataset.id}`),
    onError: (e) => toast.error(errorMessage(e)),
  });

  const reset = () => {
    setFile(null);
    setSheet(null);
    setHeaderRow(undefined);
    setUploadError(null);
    if (inputRef.current) inputRef.current.value = '';
  };

  const pv = preview.data;
  const nullCols = useMemo(() => pv?.columns.filter((c) => c.nullCount > 0).length ?? 0, [pv]);
  const activeSheet = file?.sheets.find((s) => s.name === sheet);

  return (
    <UserShell breadcrumb="Upload Data">
      <div className="flex flex-col gap-space-xl p-space-lg pb-32 lg:p-space-xl lg:pb-32">
        <div className="flex flex-col gap-space-sm">
          <div className="flex flex-wrap items-center gap-space-sm">
            <h1 className="font-headline-xl text-headline-xl text-on-surface">Import Spreadsheet or CSV</h1>
            <span className="rounded bg-primary-fixed px-space-sm py-0.5 font-label-sm text-label-sm text-on-primary-fixed-variant">Step 1 of 2</span>
          </div>
        </div>

        {/* Drop zone */}
        <section className="rounded-2xl border border-slate-200 bg-white p-space-lg shadow-sm">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
            className={cx('flex flex-col items-center justify-center gap-space-md rounded-xl border-2 border-dashed px-space-lg py-space-xl text-center transition-colors', dragging ? 'border-primary bg-primary-fixed/30' : 'border-slate-200')}
          >
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-blue-50 text-blue-600">
              <Icon name={progress !== null ? 'progress_activity' : 'cloud_upload'} className={cx('text-[30px]', progress !== null && 'animate-spin')} />
            </div>
            <h2 className="font-headline-sm text-headline-sm text-on-surface">Drop your Excel or CSV file here</h2>
            <p className="max-w-lg font-body-sm text-body-sm text-slate-500">
              Upload sales, inventory, or financial sheets to create interactive dashboards and reports in AutoBooks.
            </p>
            {progress !== null ? (
              <div className="w-full max-w-md" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100} aria-label="Upload progress">
                <div className="h-2 overflow-hidden rounded-full bg-surface-container">
                  <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${progress}%` }} />
                </div>
                <p className="mt-1 font-code-mono text-label-sm text-on-surface-variant">{progress < 100 ? `Uploading… ${progress}%` : 'Discovering sheets…'}</p>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-center gap-space-md">
                <Button icon="folder_open" onClick={() => inputRef.current?.click()} className="px-space-xl py-3">
                  Browse Files
                </Button>
              </div>
            )}
            <input ref={inputRef} type="file" className="sr-only" accept=".xlsx,.xls,.csv" aria-label="Choose spreadsheet file" onChange={(e) => e.target.files?.[0] && void startUpload(e.target.files[0])} />
            <div className="flex flex-wrap items-center justify-center gap-space-sm font-label-md text-label-md text-slate-500">
              {(limits.data?.extensions ?? ['xlsx', 'xls', 'csv']).map((e) => (
                <span key={e} className="rounded-md bg-slate-100 px-2 py-0.5 font-code-mono text-xs font-semibold text-blue-700">
                  .{e.toUpperCase()}
                </span>
              ))}
              <span className="text-xs text-slate-400">
                Up to {limits.data ? `${limits.data.maxMb} MB` : '50 MB'} · {fmtInt(limits.data?.maxSheetRows)} rows/sheet
              </span>
            </div>
            {uploadError && (
              <p role="alert" className="rounded-lg bg-error-container px-space-md py-space-sm font-body-sm text-body-sm text-on-error-container">
                {uploadError}
              </p>
            )}
          </div>
        </section>

        {/* Direct AutoBooks ERP Import Shortcuts */}
        {!file && (
          <section className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <Link to="/app/lists/bulk" className="group flex items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4 transition hover:border-blue-300 hover:shadow-sm">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
                <Icon name="table_chart" className="text-[20px]" />
              </span>
              <div className="min-w-0">
                <div className="text-sm font-bold text-slate-900 group-hover:text-blue-700">Bulk Import Lists</div>
                <div className="text-xs text-slate-500">Customers, Vendors &amp; Products</div>
              </div>
            </Link>
            <Link to="/app/dashboards" className="group flex items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4 transition hover:border-emerald-300 hover:shadow-sm">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
                <Icon name="analytics" className="text-[20px]" />
              </span>
              <div className="min-w-0">
                <div className="text-sm font-bold text-slate-900 group-hover:text-emerald-700">Live Sale Dashboards</div>
                <div className="text-xs text-slate-500">Auto-updated from POS &amp; Invoices</div>
              </div>
            </Link>
          </section>
        )}

        {file && (
          <section className="flex flex-col gap-space-lg rounded-xl bg-surface-container-lowest p-space-lg shadow-sm">
            {/* File card */}
            <div className="flex flex-col gap-space-md rounded-xl bg-surface-container-low p-space-md md:flex-row md:items-center md:justify-between">
              <div className="flex items-center gap-space-md">
                <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-secondary-fixed/50 text-secondary">
                  <Icon name="table_chart" className="text-[26px]" />
                </div>
                <div className="flex flex-col">
                  <div className="flex flex-wrap items-center gap-space-sm">
                    <span className="font-headline-sm text-headline-sm text-on-surface">{file.originalName}</span>
                    <span className="rounded bg-secondary-fixed px-space-sm py-0.5 font-label-sm text-label-sm text-on-secondary-fixed">Active File</span>
                  </div>
                  <span className="font-body-sm text-body-sm text-on-surface-variant">
                    Size: <b>{fmtBytes(file.sizeBytes)}</b> • Sheets found: <b>{file.sheets.length}</b> •{' '}
                    <span className="inline-flex items-center gap-1 text-secondary" title={`sha256 ${file.sha256}`}>
                      <Icon name="verified" className="text-[14px]" /> Signature verified · sha256 {file.sha256.slice(0, 10)}…
                    </span>
                  </span>
                </div>
              </div>
              <button type="button" onClick={reset} className="flex items-center gap-1 self-start rounded-lg px-space-sm py-1 font-body-sm text-body-sm text-on-surface-variant hover:bg-surface-container md:self-center" aria-label="Remove file and upload another">
                <Icon name="delete_sweep" className="text-[18px]" /> Choose another file
              </button>
            </div>

            {/* Sheet tabs */}
            <div className="flex flex-col gap-space-sm">
              <div className="flex flex-wrap items-center gap-space-sm" role="tablist" aria-label="Worksheets">
                {file.sheets.map((s, i) => (
                  <button
                    key={s.name}
                    role="tab"
                    type="button"
                    aria-selected={s.name === sheet}
                    disabled={s.dataRowCount === 0}
                    onClick={() => selectSheet(file, s.name)}
                    className={cx(
                      'flex items-center gap-space-sm rounded-lg px-space-md py-space-sm text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50',
                      s.name === sheet ? 'bg-surface-container-lowest shadow-sm ring-1 ring-primary/30' : 'bg-surface-container-low hover:bg-surface-container',
                    )}
                  >
                    <Icon name={s.name === sheet ? 'table_view' : 'description'} className="text-[18px] text-primary" />
                    <span className="flex flex-col">
                      <span className="font-body-sm text-body-sm font-semibold text-on-surface">
                        Sheet {i + 1}: {s.name}
                      </span>
                      <span className="font-code-mono text-label-sm text-outline">
                        {fmtInt(s.dataRowCount)} records, {s.columnCount} cols · header row {s.headerRow}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
              {activeSheet && (
                <div className="flex flex-wrap items-center gap-space-sm font-body-sm text-body-sm text-on-surface-variant">
                  <Icon name="check_circle" className="text-[16px] text-secondary" />
                  Automatic header detection: row {preview.data?.headerRow ?? activeSheet.headerRow}
                  <label className="ml-space-md flex items-center gap-space-xs">
                    Override header row
                    <input
                      type="number"
                      min={1}
                      max={1000}
                      value={headerInput}
                      onChange={(e) => setHeaderInput(e.target.value)}
                      className="h-8 w-20 rounded-lg border border-outline-variant bg-surface-container-lowest px-space-sm font-code-mono text-body-sm focus:border-primary-container focus:outline-none"
                    />
                  </label>
                  <Button size="sm" variant="secondary" icon="refresh" onClick={() => setHeaderRow(Number(headerInput) || undefined)}>
                    Re-preview
                  </Button>
                </div>
              )}
            </div>

            {preview.isError && <ErrorState error={preview.error} onRetry={() => preview.refetch()} />}
            {preview.isLoading && <Skeleton className="h-64" />}
            {pv && (
              <>
                <div className="flex flex-col gap-space-md rounded-xl bg-gradient-to-r from-secondary-fixed/40 to-primary-fixed/30 p-space-md md:flex-row md:items-center md:justify-between">
                  <div className="flex items-start gap-space-md">
                    <div className="flex h-9 w-9 items-center justify-center rounded-full bg-secondary text-on-secondary">
                      <Icon name="check" />
                    </div>
                    <div>
                      <p className="font-headline-sm text-headline-sm text-on-surface">Ready for analysis. {fmtInt(pv.totalRows)} rows parsed.</p>
                      <p className="font-body-sm text-body-sm text-on-surface-variant">
                        {pv.headers.length} columns detected{nullCols ? `, ${nullCols} with missing values` : ''}. Types inferred from the first {fmtInt(pv.inferenceSampleSize)} rows (full profiling runs in the next step).
                      </p>
                    </div>
                  </div>
                  <span
                    className="self-start rounded-lg bg-surface-container-lowest px-space-md py-1 font-label-md text-label-md text-on-surface md:self-center"
                    title="Rule-based classification from header names and inferred types (no AI service)"
                  >
                    {pv.classification.type === 'beverage_sales'
                      ? `Recognized: Beverage Sales (${Math.round(pv.classification.confidence * 100)}% fields matched)`
                      : `Generic dataset (${Math.round(pv.classification.confidence * 100)}% sales fields matched)`}
                  </span>
                </div>

                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-space-sm">
                    <h2 className="font-headline-md text-headline-md text-on-surface">Data Preview</h2>
                    <span className="rounded bg-primary-fixed px-space-sm py-0.5 font-label-sm text-label-sm text-on-primary-fixed-variant">
                      First {pv.rows.length} of {fmtInt(pv.totalRows)} rows
                    </span>
                  </div>
                  <span className="font-body-sm text-body-sm text-on-surface-variant">Columns profiled: {pv.columns.length}</span>
                </div>
                <div className="scroll-thin overflow-x-auto rounded-xl">
                  <table className="w-full min-w-max text-left">
                    <thead className="bg-surface-container-high/40">
                      <tr>
                        <th scope="col" className="px-space-md py-space-sm font-label-sm text-label-sm uppercase text-outline">
                          Row
                        </th>
                        {pv.columns.map((c) => {
                          const b = typeBadge(c);
                          return (
                            <th key={c.name} scope="col" className="px-space-md py-space-sm align-top">
                              <div className="font-label-md text-label-md text-on-surface">{c.name}</div>
                              <span className={cx('mt-1 inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-code-mono text-[10px]', b.cls)}>
                                <Icon name={b.icon} className="text-[12px]" /> {b.label}
                                {c.nullCount > 0 && <span className="text-error">· {c.nullCount} null</span>}
                              </span>
                            </th>
                          );
                        })}
                      </tr>
                    </thead>
                    <tbody className="font-body-sm text-body-sm text-on-surface">
                      {pv.rows.map((r) => (
                        <tr key={r.rowNumber} className="hover:bg-surface-container-low">
                          <td className="px-space-md py-space-sm font-code-mono text-label-sm text-outline">{r.rowNumber}</td>
                          {pv.columns.map((c, i) => {
                            const v = r.values[i];
                            const numeric = typeof v === 'number';
                            return (
                              <td key={c.name} className={cx('whitespace-nowrap px-space-md py-space-sm', numeric && 'text-right font-code-mono')}>
                                {v === null || v === '' ? <span className="text-outline-variant">∅</span> : numeric ? (v as number).toLocaleString('en-US', { maximumFractionDigits: 4 }) : String(v)}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>
        )}
      </div>

      {/* Sticky action bar */}
      {file && (
        <div className="fixed bottom-0 right-0 z-20 flex flex-wrap items-center justify-end gap-space-md bg-surface-container-lowest/95 px-space-xl py-space-md shadow-[0_-4px_12px_rgba(0,0,0,0.06)] backdrop-blur-md lg:left-72">
          <div className="flex items-center gap-space-sm rounded-lg bg-surface-container-low px-space-md py-space-sm font-code-mono text-label-sm text-on-surface">
            <Icon name="grid_on" className="text-[18px] text-primary" />
            {pv ? `${pv.columns.length} columns • ${fmtInt(pv.totalRows)} rows` : '—'}
          </div>
          <label className="flex items-center gap-space-sm font-body-sm text-body-sm text-on-surface-variant">
            Dataset name
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} className="h-9 w-64 rounded-lg border border-outline-variant bg-surface-container-lowest px-space-sm text-body-sm text-on-surface focus:border-primary-container focus:outline-none" />
          </label>
          <Button variant="secondary" onClick={reset}>
            Cancel / Re-upload
          </Button>
          <Button icon="auto_awesome" loading={createDataset.isPending} disabled={!pv || !sheet} onClick={() => createDataset.mutate()} className="px-space-xl py-3">
            Analyze &amp; Process Data
          </Button>
        </div>
      )}
    </UserShell>
  );
}
