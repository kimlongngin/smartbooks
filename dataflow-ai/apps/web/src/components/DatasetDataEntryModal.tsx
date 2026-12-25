import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ErrorState, Icon, Modal, Skeleton } from '@/components/ui';
import { api, downloadUrl, errorMessage } from '@/lib/api';
import { cx, fmtInt } from '@/lib/format';
import { toast } from '@/stores';

interface EntryField {
  name: string;
  label: string;
  sourceName: string;
  inferredType: string;
  inputType: 'text' | 'number' | 'integer' | 'date' | 'boolean';
  required: boolean;
  canonicalField: string | null;
  sampleValues: string[];
}

interface EntrySchemaResp {
  dataset: { id: string; name: string; storageKind: string; rowCount: number };
  fields: EntryField[];
}

interface InsertResult {
  inserted: number;
  rejectedCount: number;
  rejected: { rowNumber: number; reason: string }[];
  newRowCount: number;
}

export function DatasetDataEntryModal({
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
  const qc = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<'form' | 'excel'>('form');
  const [values, setValues] = useState<Record<string, string | boolean>>({});
  const [sessionInserted, setSessionInserted] = useState(0);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [importResult, setImportResult] = useState<InsertResult | null>(null);

  const schemaQ = useQuery({
    queryKey: ['dataset-entry-schema', datasetId],
    queryFn: () => api<EntrySchemaResp>(`/datasets/${datasetId}/entry-schema`),
    enabled: open && Boolean(datasetId),
  });

  useEffect(() => {
    if (!open) {
      setValues({});
      setSessionInserted(0);
      setSelectedFile(null);
      setImportResult(null);
      setTab('form');
    }
  }, [open]);

  const invalidateAll = () => {
    void qc.invalidateQueries({ queryKey: ['datasets'] });
    void qc.invalidateQueries({ queryKey: ['uploads'] });
    void qc.invalidateQueries({ queryKey: ['dataset-sql-explorer', datasetId] });
    void qc.invalidateQueries({ queryKey: ['dataset-entry-schema', datasetId] });
    void qc.invalidateQueries({ queryKey: ['dashboard'] });
  };

  const insertMut = useMutation({
    mutationFn: ({ row }: { row: Record<string, unknown>; closeAfter: boolean }) =>
      api<InsertResult>(`/datasets/${datasetId}/rows`, { method: 'POST', body: { row } }),
    onSuccess: (res, vars) => {
      if (res.inserted > 0) {
        toast.success(`Inserted ${res.inserted} row into PostgreSQL (total ${fmtInt(res.newRowCount)} rows)`);
        setSessionInserted((n) => n + res.inserted);
        setValues({});
        invalidateAll();
        if (vars.closeAfter) onClose();
      } else if (res.rejected.length > 0) {
        toast.error(res.rejected[0].reason);
      }
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const importMut = useMutation({
    mutationFn: async (file: File) => {
      const fd = new FormData();
      fd.append('file', file);
      return api<InsertResult>(`/datasets/${datasetId}/import-excel`, { method: 'POST', body: fd });
    },
    onSuccess: (res) => {
      setImportResult(res);
      setSelectedFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      if (res.inserted > 0) {
        toast.success(`Imported ${fmtInt(res.inserted)} rows into PostgreSQL!`);
        invalidateAll();
      } else {
        toast.error('0 rows imported. Check validation notes below.');
      }
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const fields = schemaQ.data?.fields ?? [];
  const isSales3nf = schemaQ.data?.dataset.storageKind === 'sales_3nf';

  const handleFieldChange = (name: string, nextVal: string | boolean) => {
    setValues((prev) => {
      const updated = { ...prev, [name]: nextVal };
      if (isSales3nf && (name === 'price_per_unit' || name === 'units_sold')) {
        const p = Number(updated.price_per_unit);
        const u = Number(updated.units_sold);
        if (Number.isFinite(p) && Number.isFinite(u) && updated.price_per_unit !== '' && updated.units_sold !== '') {
          updated.total_sales = String(Number((p * u).toFixed(2)));
        }
      }
      return updated;
    });
  };

  const submitForm = (closeAfter: boolean) => {
    const payload: Record<string, unknown> = {};
    for (const f of fields) {
      const raw = values[f.name];
      if (f.inputType === 'boolean') {
        payload[f.name] = Boolean(raw);
      } else if (raw !== undefined && raw !== '') {
        payload[f.name] = raw;
      }
    }
    insertMut.mutate({ row: payload, closeAfter });
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Add & Import Data${datasetName ? ` — ${datasetName}` : ''}`}
      wide
    >
      {schemaQ.isPending ? (
        <div className="space-y-3 py-4">
          <Skeleton className="h-10 w-full rounded-2xl" />
          <div className="grid grid-cols-2 gap-3">
            {[1, 2, 3, 4, 5, 6].map((i) => (
              <Skeleton key={i} className="h-14 rounded-xl" />
            ))}
          </div>
        </div>
      ) : schemaQ.isError || !schemaQ.data ? (
        <ErrorState error={schemaQ.error} onRetry={() => schemaQ.refetch()} title="Could not load dataset form schema" />
      ) : (
        <div className="space-y-4">
          {/* Header Mode Switcher */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-surface-container-low/80 px-4 py-2.5 text-xs">
            <div className="inline-flex rounded-full bg-surface-container p-0.5">
              <button
                type="button"
                onClick={() => setTab('form')}
                className={cx(
                  'inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-bold transition-colors',
                  tab === 'form' ? 'bg-primary text-white shadow-xs' : 'text-on-surface-variant hover:text-on-surface',
                )}
              >
                <Icon name="edit_note" className="text-[16px]" />
                Manual Entry Form
              </button>
              <button
                type="button"
                onClick={() => setTab('excel')}
                className={cx(
                  'inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-bold transition-colors',
                  tab === 'excel' ? 'bg-emerald-600 text-white shadow-xs' : 'text-on-surface-variant hover:text-on-surface',
                )}
              >
                <Icon name="table_view" className="text-[16px]" />
                Excel Template &amp; Bulk Import
              </button>
            </div>

            <div className="flex items-center gap-2 font-code-mono text-[11px] text-outline">
              <span>{fmtInt(schemaQ.data.dataset.rowCount)} existing rows</span>
              {sessionInserted > 0 && (
                <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 font-bold text-emerald-800">
                  +{sessionInserted} added
                </span>
              )}
            </div>
          </div>

          {tab === 'form' ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                submitForm(false);
              }}
              className="space-y-4"
            >
              <div className="grid max-h-[380px] grid-cols-1 gap-3 overflow-y-auto pr-1 sm:grid-cols-2 lg:grid-cols-3">
                {fields.map((f) => {
                  const listId = `dl-${datasetId}-${f.name}`;
                  const val = values[f.name];
                  return (
                    <div key={f.name} className="space-y-1">
                      <label className="flex items-center justify-between text-xs font-bold text-on-surface">
                        <span className="truncate" title={f.label}>
                          {f.label}
                          {f.required && <span className="ml-0.5 text-error">*</span>}
                        </span>
                        <span className="font-code-mono text-[10px] font-normal uppercase text-outline">{f.inputType}</span>
                      </label>
                      {f.inputType === 'boolean' ? (
                        <label className="flex h-10 items-center gap-2 rounded-xl bg-surface-container-low px-3 text-xs font-semibold text-on-surface">
                          <input
                            type="checkbox"
                            checked={Boolean(val)}
                            onChange={(e) => handleFieldChange(f.name, e.target.checked)}
                            className="h-4 w-4 rounded"
                          />
                          <span>{Boolean(val) ? 'True' : 'False'}</span>
                        </label>
                      ) : (
                        <>
                          <input
                            type={f.inputType === 'date' ? 'date' : f.inputType === 'number' || f.inputType === 'integer' ? 'number' : 'text'}
                            step={f.inputType === 'integer' ? '1' : f.inputType === 'number' ? 'any' : undefined}
                            required={f.required}
                            list={f.sampleValues.length > 0 && f.inputType === 'text' ? listId : undefined}
                            value={typeof val === 'string' ? val : ''}
                            onChange={(e) => handleFieldChange(f.name, e.target.value)}
                            placeholder={f.sampleValues[0] ? `e.g. ${f.sampleValues[0]}` : `Enter ${f.label.toLowerCase()}…`}
                            className="h-10 w-full rounded-xl bg-surface-container-low px-3 text-xs text-on-surface ring-1 ring-outline-variant/20 focus:bg-white focus:outline-none focus:ring-2 focus:ring-primary/40"
                          />
                          {f.sampleValues.length > 0 && f.inputType === 'text' && (
                            <datalist id={listId}>
                              {f.sampleValues.map((sv) => (
                                <option key={sv} value={sv} />
                              ))}
                            </datalist>
                          )}
                        </>
                      )}
                    </div>
                  );
                })}
              </div>

              {isSales3nf && (
                <div className="flex items-center gap-2 rounded-xl bg-indigo-50 px-3.5 py-2 text-[11px] text-indigo-900">
                  <Icon name="auto_awesome" className="text-[16px] text-indigo-600" />
                  <span>
                    <strong>Total Sales</strong> auto-calculates from <code>Price per Unit × Units Sold</code> and upserts normalized 3NF dimensions automatically.
                  </span>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-outline-variant/15 pt-3">
                <button
                  type="button"
                  onClick={() => setValues({})}
                  className="h-9 rounded-full bg-surface-container-low px-4 text-xs font-bold text-on-surface-variant hover:bg-surface-container"
                >
                  Clear Fields
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="submit"
                    disabled={insertMut.isPending}
                    className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary-fixed px-4 text-xs font-bold text-primary hover:bg-primary/20 disabled:opacity-50"
                  >
                    <Icon name="add_circle" className="text-[16px]" />
                    {insertMut.isPending ? 'Saving…' : 'Save & Add Another'}
                  </button>
                  <button
                    type="button"
                    disabled={insertMut.isPending}
                    onClick={() => submitForm(true)}
                    className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-5 text-xs font-bold text-white shadow-sm hover:bg-primary-container disabled:opacity-50"
                  >
                    <Icon name="check" className="text-[16px]" />
                    Save to Database
                  </button>
                </div>
              </div>
            </form>
          ) : (
            <div className="space-y-4">
              {/* Step 1: Download Formatted Excel Template */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-gradient-to-r from-indigo-50 to-emerald-50/70 p-4 ring-1 ring-indigo-200/70">
                <div className="flex items-start gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-emerald-600 text-white shadow-xs">
                    <Icon name="download" className="text-[20px]" />
                  </span>
                  <div>
                    <div className="text-sm font-bold text-on-surface">Step 1: Download Excel Import Template</div>
                    <p className="mt-0.5 text-xs text-outline">
                      Pre-formatted <code>.xlsx</code> workbook with exact database column headers, sample row, and an <strong>Instructions</strong> sheet.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => downloadUrl(`/datasets/${datasetId}/excel-template`)}
                  className="inline-flex h-9 items-center gap-1.5 rounded-full bg-emerald-600 px-4 text-xs font-bold text-white shadow-sm hover:bg-emerald-700"
                >
                  <Icon name="table_view" className="text-[16px]" />
                  Download .xlsx Template
                </button>
              </div>

              {/* Step 2: Upload Filled Excel / CSV */}
              <div className="rounded-2xl border-2 border-dashed border-outline-variant/40 bg-surface-container-low/50 p-6 text-center">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  onChange={(e) => {
                    setSelectedFile(e.target.files?.[0] ?? null);
                    setImportResult(null);
                  }}
                  className="hidden"
                />
                <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-primary-fixed text-primary">
                  <Icon name="cloud_upload" className="text-[26px]" />
                </span>
                <div className="mt-2.5 text-sm font-bold text-on-surface">
                  {selectedFile ? selectedFile.name : 'Step 2: Upload Filled Excel or CSV File'}
                </div>
                <p className="mt-0.5 text-xs text-outline">
                  {selectedFile
                    ? `${(selectedFile.size / 1024).toFixed(1)} KB · Ready to insert into PostgreSQL`
                    : 'Supports .xlsx, .xls, and .csv (up to 20,000 rows per batch)'}
                </p>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex h-9 items-center gap-1.5 rounded-full bg-surface-container-lowest px-4 text-xs font-bold text-on-surface shadow-xs ring-1 ring-outline-variant/25 hover:bg-surface-container"
                  >
                    <Icon name="folder_open" className="text-[16px]" />
                    {selectedFile ? 'Choose Another File' : 'Select Excel / CSV File'}
                  </button>
                  {selectedFile && (
                    <button
                      type="button"
                      disabled={importMut.isPending}
                      onClick={() => importMut.mutate(selectedFile)}
                      className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-5 text-xs font-bold text-white shadow-sm hover:bg-primary-container disabled:opacity-50"
                    >
                      <Icon name="upload" className="text-[16px]" />
                      {importMut.isPending ? 'Importing…' : 'Import into Database'}
                    </button>
                  )}
                </div>
              </div>

              {/* Import Result Banner */}
              {importResult && (
                <div className={cx('rounded-2xl p-4 text-xs ring-1', importResult.inserted > 0 ? 'bg-emerald-50 text-emerald-950 ring-emerald-200' : 'bg-rose-50 text-rose-950 ring-rose-200')}>
                  <div className="flex items-center justify-between font-bold">
                    <span className="inline-flex items-center gap-1.5">
                      <Icon name={importResult.inserted > 0 ? 'check_circle' : 'error'} className="text-[18px]" />
                      {fmtInt(importResult.inserted)} row(s) inserted into PostgreSQL
                    </span>
                    <span className="font-code-mono">Total rows: {fmtInt(importResult.newRowCount)}</span>
                  </div>
                  {importResult.rejectedCount > 0 && (
                    <div className="mt-2 space-y-1 border-t border-black/10 pt-2">
                      <div className="font-bold text-amber-900">{importResult.rejectedCount} row(s) skipped due to validation:</div>
                      <ul className="max-h-28 space-y-0.5 overflow-y-auto font-code-mono text-[11px]">
                        {importResult.rejected.map((r) => (
                          <li key={r.rowNumber}>
                            Row {r.rowNumber}: {r.reason}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
