import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { ErrorState, Icon, Skeleton, StatusPill } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { toast, useActiveCompany } from '@/stores';
import { FIELD_PALETTE, type CrossFieldRule, type FormFieldDef, type SmartFormDTO, type SmartFormFieldType } from './smartFormsTypes';

function makeField(type: SmartFormFieldType, idx: number): FormFieldDef {
  const meta = FIELD_PALETTE.find((p) => p.type === type)!;
  const key = `${type.toLowerCase()}_${idx + 1}`;
  const isNum = ['INTEGER', 'DECIMAL', 'CURRENCY_USD', 'CURRENCY_KHR', 'CALCULATED'].includes(type);
  const isChoice = ['DROPDOWN', 'MULTISELECT', 'RADIO'].includes(type);
  return {
    fieldKey: key,
    label: meta.label,
    labelKm: meta.labelKm,
    fieldType: type,
    position: idx,
    required: false,
    options: isChoice
      ? [
          { value: 'Option A', label: 'Option A' },
          { value: 'Option B', label: 'Option B' },
        ]
      : undefined,
    subFields:
      type === 'REPEATING_SECTION'
        ? [
            { fieldKey: 'item_name', label: 'Item', fieldType: 'TEXT', position: 0, required: true },
            { fieldKey: 'qty', label: 'Qty', fieldType: 'INTEGER', position: 1, required: true },
            { fieldKey: 'price', label: 'Price', fieldType: 'CURRENCY_USD', position: 2, required: true },
          ]
        : undefined,
    calculationFormula: type === 'CALCULATED' ? 'quantity * unit_price' : undefined,
    isDimension: isChoice || type === 'LOOKUP',
    isMeasure: isNum,
  };
}

export default function SmartFormBuilderPage() {
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const activeCompany = useActiveCompany();

  const q = useQuery({
    queryKey: ['forms', 'detail', id, activeCompany?.id],
    queryFn: () => api<{ form: SmartFormDTO; datasets: { id: string; name: string }[] }>(`/forms/${id}`),
    enabled: Boolean(id),
  });

  const [fields, setFields] = useState<FormFieldDef[]>([]);
  const [rules, setRules] = useState<CrossFieldRule[]>([]);
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [initialized, setInitialized] = useState(false);

  useEffect(() => {
    if (q.data?.form && !initialized) {
      setFields((q.data.form.draftSchema ?? []).map((f, i) => ({ ...f, position: i })));
      setRules(q.data.form.draftRules ?? []);
      setSelectedIdx((q.data.form.draftSchema ?? []).length > 0 ? 0 : null);
      setInitialized(true);
    }
  }, [q.data?.form, initialized]);

  const saveMut = useMutation({
    mutationFn: () =>
      api(`/forms/${id}`, {
        method: 'PATCH',
        body: {
          draftSchema: fields.map((f, i) => ({ ...f, position: i })),
          draftRules: rules,
        },
      }),
    onSuccess: () => {
      toast.success('Draft saved');
      void qc.invalidateQueries({ queryKey: ['forms', 'detail', id] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const publishMut = useMutation({
    mutationFn: async () => {
      await api(`/forms/${id}`, {
        method: 'PATCH',
        body: {
          draftSchema: fields.map((f, i) => ({ ...f, position: i })),
          draftRules: rules,
        },
      });
      return api<{ version: { version: number } }>(`/forms/${id}/publish`, { method: 'POST', body: {} });
    },
    onSuccess: (res) => {
      toast.success(`Published immutable version v${res.version.version} & auto-configured analytics!`);
      void qc.invalidateQueries({ queryKey: ['forms'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const addField = (type: SmartFormFieldType) => {
    const next = [...fields, makeField(type, fields.length)];
    setFields(next);
    setSelectedIdx(next.length - 1);
  };

  const removeField = (idx: number) => {
    const next = fields.filter((_, i) => i !== idx).map((f, i) => ({ ...f, position: i }));
    setFields(next);
    setSelectedIdx(next.length ? Math.min(idx, next.length - 1) : null);
  };

  const moveField = (from: number, to: number) => {
    if (to < 0 || to >= fields.length || from === to) return;
    const copy = [...fields];
    const [item] = copy.splice(from, 1);
    copy.splice(to, 0, item);
    setFields(copy.map((f, i) => ({ ...f, position: i })));
    setSelectedIdx(to);
  };

  const updateSelected = (patch: Partial<FormFieldDef>) => {
    if (selectedIdx === null) return;
    setFields((prev) => prev.map((f, i) => (i === selectedIdx ? { ...f, ...patch } : f)));
  };

  const form = q.data?.form;
  const datasets = q.data?.datasets ?? [];
  const selected = selectedIdx !== null ? fields[selectedIdx] ?? null : null;

  return (
    <UserShell breadcrumb={`Builder · ${form?.name ?? 'Smart Form'}`}>
      <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-4 px-space-lg py-space-lg">
        {q.isLoading ? (
          <Skeleton className="h-96 rounded-3xl" />
        ) : q.isError || !form ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : (
          <>
            {/* Top Builder Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-surface-container-lowest px-4 py-3 shadow-sm ring-1 ring-outline-variant/15">
              <div className="flex items-center gap-3">
                <Link to="/app/forms" className="flex h-8 w-8 items-center justify-center rounded-full bg-surface-container-low hover:bg-primary hover:text-white">
                  <Icon name="arrow_back" className="text-[17px]" />
                </Link>
                <div>
                  <div className="flex items-center gap-2">
                    <h1 className="text-base font-bold text-on-surface">{form.name}</h1>
                    <StatusPill status={form.status === 'PUBLISHED' ? 'READY' : 'QUEUED'} label={form.status} />
                  </div>
                  <div className="text-[11px] text-outline">
                    {fields.length} fields · {form.versions?.length ?? 0} published version(s)
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Link to={`/app/forms/${form.id}/preview`} className="inline-flex h-9 items-center gap-1 rounded-full bg-surface-container px-3.5 text-xs font-bold text-on-surface hover:bg-surface-container-high">
                  <Icon name="visibility" className="text-[16px]" /> Preview
                </Link>
                <Link to={`/app/forms/${form.id}/submissions`} className="inline-flex h-9 items-center gap-1 rounded-full bg-surface-container px-3.5 text-xs font-bold text-on-surface hover:bg-surface-container-high">
                  <Icon name="table_chart" className="text-[16px]" /> Records
                </Link>
                <Link to={`/app/forms/${form.id}/analytics`} className="inline-flex h-9 items-center gap-1 rounded-full bg-indigo-100 px-3.5 text-xs font-bold text-indigo-800 hover:bg-indigo-200">
                  <Icon name="bar_chart" className="text-[16px]" /> Analytics
                </Link>
                <Link to={`/app/forms/${form.id}/settings`} className="inline-flex h-9 items-center gap-1 rounded-full bg-surface-container px-3.5 text-xs font-bold text-on-surface hover:bg-surface-container-high">
                  <Icon name="settings" className="text-[16px]" /> Settings
                </Link>
                <button type="button" disabled={saveMut.isPending} onClick={() => saveMut.mutate()} className="inline-flex h-9 items-center gap-1 rounded-full bg-surface-container-high px-4 text-xs font-bold text-on-surface hover:bg-outline-variant/30">
                  <Icon name="save" className="text-[16px]" /> Save Draft
                </button>
                <button type="button" disabled={publishMut.isPending} onClick={() => publishMut.mutate()} className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-5 text-xs font-bold text-white shadow-sm hover:bg-primary-container">
                  <Icon name="publish" className="text-[16px]" />
                  {publishMut.isPending ? 'Publishing…' : 'Publish Version'}
                </button>
              </div>
            </div>

            {/* 3-Column Drag-and-Drop Builder */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              {/* Left: Field Palette */}
              <div className="rounded-3xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15 lg:col-span-3">
                <div className="mb-2 text-xs font-bold uppercase tracking-wider text-outline">Field Palette (Click to Add)</div>
                <div className="grid grid-cols-2 gap-1.5">
                  {FIELD_PALETTE.map((item) => (
                    <button
                      key={item.type}
                      type="button"
                      onClick={() => addField(item.type)}
                      className="flex items-center gap-2 rounded-xl bg-surface-container-low px-2.5 py-2 text-left text-[11px] font-semibold text-on-surface transition-colors hover:bg-primary-fixed hover:text-primary"
                    >
                      <Icon name={item.icon} className="text-[16px] shrink-0 text-primary" />
                      <span className="truncate">{item.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Center: Interactive Drag-and-Drop Form Canvas */}
              <div className="space-y-2.5 rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15 lg:col-span-5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-outline">Form Canvas (Drag to Reorder)</span>
                  <span className="font-code-mono text-[11px] text-outline">{fields.length} field(s)</span>
                </div>
                {fields.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-outline-variant/40 py-16 text-center text-xs text-outline">
                    Click any field type on the left palette to add it to your form.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {fields.map((f, idx) => (
                      <div
                        key={`${f.fieldKey}-${idx}`}
                        draggable
                        onDragStart={() => setDragIdx(idx)}
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={() => {
                          if (dragIdx !== null) moveField(dragIdx, idx);
                          setDragIdx(null);
                        }}
                        onClick={() => setSelectedIdx(idx)}
                        className={cx(
                          'flex cursor-pointer items-center justify-between gap-2 rounded-2xl border p-3.5 transition-all',
                          selectedIdx === idx ? 'border-primary bg-primary-fixed/30 ring-2 ring-primary/20' : 'border-outline-variant/20 bg-surface-container-low/50 hover:border-primary/40',
                        )}
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <Icon name="drag_indicator" className="cursor-grab text-[18px] text-outline" />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 text-sm font-bold text-on-surface">
                              <span className="truncate">{f.label}</span>
                              {f.required && <span className="text-error">*</span>}
                              {f.labelKm && <span className="truncate text-xs font-normal text-outline font-khmer">({f.labelKm})</span>}
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 font-code-mono text-[10px] text-outline">
                              <span>{f.fieldKey}</span>
                              <span>·</span>
                              <span className="text-primary">{f.fieldType}</span>
                              {f.isDimension && <span className="rounded bg-sky-100 px-1 text-sky-800">DIM</span>}
                              {f.isMeasure && <span className="rounded bg-emerald-100 px-1 text-emerald-800">MEASURE</span>}
                              {f.calculationFormula && <span className="rounded bg-amber-100 px-1 text-amber-800">= {f.calculationFormula}</span>}
                            </div>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1" onClick={(e) => e.stopPropagation()}>
                          <button type="button" onClick={() => moveField(idx, idx - 1)} className="rounded p-1 text-outline hover:bg-surface-container">
                            <Icon name="arrow_upward" className="text-[15px]" />
                          </button>
                          <button type="button" onClick={() => moveField(idx, idx + 1)} className="rounded p-1 text-outline hover:bg-surface-container">
                            <Icon name="arrow_downward" className="text-[15px]" />
                          </button>
                          <button type="button" onClick={() => removeField(idx)} className="rounded p-1 text-error hover:bg-rose-100">
                            <Icon name="delete" className="text-[15px]" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Right: Field Properties, Validation & Conditional Logic Inspector */}
              <div className="space-y-4 rounded-3xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15 lg:col-span-4">
                <div className="text-xs font-bold uppercase tracking-wider text-outline">Field Inspector</div>
                {!selected ? (
                  <div className="py-12 text-center text-xs text-outline">Select a field on the canvas to configure its properties and validations.</div>
                ) : (
                  <div className="space-y-3 text-xs">
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="font-bold">Label (EN)</label>
                        <input value={selected.label} onChange={(e) => updateSelected({ label: e.target.value })} className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3" />
                      </div>
                      <div>
                        <label className="font-bold">Label (ខ្មែរ)</label>
                        <input value={selected.labelKm ?? ''} onChange={(e) => updateSelected({ labelKm: e.target.value })} className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3 font-khmer" />
                      </div>
                    </div>
                    <div>
                      <label className="font-bold">Field Key (identifier)</label>
                      <input
                        value={selected.fieldKey}
                        onChange={(e) => updateSelected({ fieldKey: e.target.value.replace(/[^a-zA-Z0-9_]/g, '_') })}
                        className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3 font-code-mono"
                      />
                    </div>
                    <div className="flex flex-wrap gap-3 pt-1">
                      <label className="flex items-center gap-1.5 font-semibold">
                        <input type="checkbox" checked={Boolean(selected.required)} onChange={(e) => updateSelected({ required: e.target.checked })} /> Required
                      </label>
                      <label className="flex items-center gap-1.5 font-semibold">
                        <input type="checkbox" checked={Boolean(selected.validation?.unique)} onChange={(e) => updateSelected({ validation: { ...selected.validation, unique: e.target.checked } })} /> Unique
                      </label>
                      <label className="flex items-center gap-1.5 font-semibold">
                        <input type="checkbox" checked={Boolean(selected.isDimension)} onChange={(e) => updateSelected({ isDimension: e.target.checked })} /> BI Dimension
                      </label>
                      <label className="flex items-center gap-1.5 font-semibold">
                        <input type="checkbox" checked={Boolean(selected.isMeasure)} onChange={(e) => updateSelected({ isMeasure: e.target.checked })} /> BI Measure
                      </label>
                    </div>

                    {selected.fieldType === 'CALCULATED' && (
                      <div>
                        <label className="font-bold text-primary">Formula (safe arithmetic)</label>
                        <input
                          value={selected.calculationFormula ?? ''}
                          onChange={(e) => updateSelected({ calculationFormula: e.target.value })}
                          placeholder="e.g. quantity * unit_price - discount"
                          className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3 font-code-mono"
                        />
                      </div>
                    )}

                    {['DROPDOWN', 'MULTISELECT', 'RADIO'].includes(selected.fieldType) && (
                      <div>
                        <label className="font-bold">Options (one per line)</label>
                        <textarea
                          rows={3}
                          value={(selected.options ?? []).map((o) => o.label).join('\n')}
                          onChange={(e) =>
                            updateSelected({
                              options: e.target.value
                                .split('\n')
                                .map((s) => s.trim())
                                .filter(Boolean)
                                .map((s) => ({ value: s, label: s })),
                            })
                          }
                          className="mt-1 w-full rounded-xl bg-surface-container-low p-2.5"
                        />
                      </div>
                    )}

                    {selected.fieldType === 'LOOKUP' && (
                      <div>
                        <label className="font-bold">Linked Dataset</label>
                        <select
                          value={selected.lookupDatasetId ?? ''}
                          onChange={(e) => updateSelected({ lookupDatasetId: e.target.value || undefined })}
                          className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3"
                        >
                          <option value="">Select dataset…</option>
                          {datasets.map((ds) => (
                            <option key={ds.id} value={ds.id}>{ds.name}</option>
                          ))}
                        </select>
                      </div>
                    )}

                    {['INTEGER', 'DECIMAL', 'CURRENCY_USD', 'CURRENCY_KHR'].includes(selected.fieldType) && (
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="font-bold">Min Value</label>
                          <input
                            type="number"
                            value={selected.validation?.min ?? ''}
                            onChange={(e) => updateSelected({ validation: { ...selected.validation, min: e.target.value === '' ? undefined : Number(e.target.value) } })}
                            className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3"
                          />
                        </div>
                        <div>
                          <label className="font-bold">Max Value</label>
                          <input
                            type="number"
                            value={selected.validation?.max ?? ''}
                            onChange={(e) => updateSelected({ validation: { ...selected.validation, max: e.target.value === '' ? undefined : Number(e.target.value) } })}
                            className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3"
                          />
                        </div>
                      </div>
                    )}

                    {['TEXT', 'LONG_TEXT'].includes(selected.fieldType) && (
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="font-bold">Min Length</label>
                          <input
                            type="number"
                            value={selected.validation?.minLength ?? ''}
                            onChange={(e) => updateSelected({ validation: { ...selected.validation, minLength: e.target.value === '' ? undefined : Number(e.target.value) } })}
                            className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3"
                          />
                        </div>
                        <div>
                          <label className="font-bold">Regex Pattern</label>
                          <input
                            value={selected.validation?.regex ?? ''}
                            onChange={(e) => updateSelected({ validation: { ...selected.validation, regex: e.target.value || undefined } })}
                            placeholder="^[A-Z0-9-]+$"
                            className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3 font-code-mono"
                          />
                        </div>
                      </div>
                    )}

                    {/* Conditional Show-If */}
                    <div className="rounded-2xl bg-surface-container-low/80 p-3">
                      <div className="font-bold text-on-surface">Conditional Visibility (Show If)</div>
                      <div className="mt-2 grid grid-cols-3 gap-1.5">
                        <select
                          value={selected.conditionalLogic?.showIf?.[0]?.fieldKey ?? ''}
                          onChange={(e) => {
                            const fk = e.target.value;
                            updateSelected({
                              conditionalLogic: fk
                                ? { ...selected.conditionalLogic, showIf: [{ fieldKey: fk, operator: 'equals', value: selected.conditionalLogic?.showIf?.[0]?.value ?? '' }] }
                                : { ...selected.conditionalLogic, showIf: [] },
                            });
                          }}
                          className="h-8 rounded-lg bg-surface-container-lowest px-2 text-[11px]"
                        >
                          <option value="">Always show</option>
                          {fields
                            .filter((other) => other.fieldKey !== selected.fieldKey)
                            .map((other) => (
                              <option key={other.fieldKey} value={other.fieldKey}>{other.label}</option>
                            ))}
                        </select>
                        <select
                          value={selected.conditionalLogic?.showIf?.[0]?.operator ?? 'equals'}
                          onChange={(e) => {
                            const cur = selected.conditionalLogic?.showIf?.[0];
                            if (!cur) return;
                            updateSelected({ conditionalLogic: { ...selected.conditionalLogic, showIf: [{ ...cur, operator: e.target.value as any }] } });
                          }}
                          className="h-8 rounded-lg bg-surface-container-lowest px-2 text-[11px]"
                        >
                          <option value="equals">=</option>
                          <option value="not_equals">!=</option>
                          <option value="gt">&gt;</option>
                          <option value="not_empty">not empty</option>
                        </select>
                        <input
                          value={String(selected.conditionalLogic?.showIf?.[0]?.value ?? '')}
                          onChange={(e) => {
                            const cur = selected.conditionalLogic?.showIf?.[0];
                            if (!cur) return;
                            updateSelected({ conditionalLogic: { ...selected.conditionalLogic, showIf: [{ ...cur, value: e.target.value }] } });
                          }}
                          placeholder="value"
                          className="h-8 rounded-lg bg-surface-container-lowest px-2 text-[11px]"
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </UserShell>
  );
}
