import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, errorMessage } from '@/lib/api';
import { Button, Icon, Modal } from '@/components/ui';
import { toast } from '@/stores';
import { RULE_LABELS, type DatasetColumn } from './types';

const FORM_RULE_TYPES = ['RENAME', 'TRIM', 'CAST', 'DATE_STANDARDIZE', 'NULL_HANDLING', 'CATEGORICAL_NORMALIZE', 'DERIVED', 'DEDUPLICATE', 'VALIDATE'] as const;
type FormRuleType = (typeof FORM_RULE_TYPES)[number];
const NO_COLUMN: FormRuleType[] = ['DERIVED', 'DEDUPLICATE'];
const ROWLESS_CHECKS = ['total_equals_price_x_units', 'margin_consistent'];

const schema = z
  .object({
    ruleType: z.enum(FORM_RULE_TYPES),
    columnName: z.string().optional(),
    renameTo: z.string().optional(),
    castTo: z.enum(['string', 'integer', 'decimal', 'date', 'boolean']),
    inputFormat: z.enum(['auto', 'excel_serial', 'iso', 'mdy', 'dmy']),
    strategy: z.enum(['reject_row', 'set_null', 'fill_value']),
    fillValue: z.string().optional(),
    nullTokens: z.string().optional(),
    mode: z.enum(['title_case', 'upper', 'lower', 'map']),
    mapping: z.string().optional(),
    derivedName: z.string().optional(),
    expression: z.enum(['ratio', 'product', 'difference', 'sum']),
    left: z.string().optional(),
    right: z.string().optional(),
    keyColumns: z.array(z.string()),
    keep: z.enum(['first', 'last']),
    check: z.enum(['non_negative', 'not_null', 'total_equals_price_x_units', 'valid_date', 'margin_consistent']),
    action: z.enum(['reject_row', 'flag']),
    rationale: z.string().max(500).optional(),
  })
  .superRefine((v, ctx) => {
    const needsColumn = !NO_COLUMN.includes(v.ruleType) && !(v.ruleType === 'VALIDATE' && ROWLESS_CHECKS.includes(v.check));
    if (needsColumn && !v.columnName) ctx.addIssue({ code: 'custom', path: ['columnName'], message: 'Select a column' });
    const ident = /^[A-Za-z_][A-Za-z0-9_]*$/;
    if (v.ruleType === 'RENAME') {
      if (!v.renameTo) ctx.addIssue({ code: 'custom', path: ['renameTo'], message: 'New name is required' });
      else if (v.renameTo.length > 63) ctx.addIssue({ code: 'custom', path: ['renameTo'], message: 'Max 63 characters' });
      else if (!ident.test(v.renameTo)) ctx.addIssue({ code: 'custom', path: ['renameTo'], message: 'Use letters, digits and underscores (must not start with a digit)' });
    }
    if (v.ruleType === 'NULL_HANDLING' && v.strategy === 'fill_value' && !v.fillValue) ctx.addIssue({ code: 'custom', path: ['fillValue'], message: 'Fill value is required' });
    if (v.ruleType === 'CATEGORICAL_NORMALIZE' && v.mode === 'map') {
      const lines = (v.mapping ?? '').split('\n').filter((l) => l.trim());
      if (!lines.length) ctx.addIssue({ code: 'custom', path: ['mapping'], message: 'Add at least one "from = to" line' });
      else if (lines.some((l) => !l.includes('='))) ctx.addIssue({ code: 'custom', path: ['mapping'], message: 'Each line must look like "from = to"' });
    }
    if (v.ruleType === 'DERIVED') {
      if (!v.derivedName) ctx.addIssue({ code: 'custom', path: ['derivedName'], message: 'Output column name is required' });
      else if (v.derivedName.length > 63 || !ident.test(v.derivedName)) ctx.addIssue({ code: 'custom', path: ['derivedName'], message: 'Letters, digits, underscores; max 63' });
      if (!v.left) ctx.addIssue({ code: 'custom', path: ['left'], message: 'Select the left operand' });
      if (!v.right) ctx.addIssue({ code: 'custom', path: ['right'], message: 'Select the right operand' });
    }
    if (v.ruleType === 'DEDUPLICATE' && v.keyColumns.length === 0) ctx.addIssue({ code: 'custom', path: ['keyColumns'], message: 'Select at least one key column' });
  });
type FormValues = z.infer<typeof schema>;

function buildParams(v: FormValues): Record<string, unknown> {
  switch (v.ruleType) {
    case 'TRIM':
      return {};
    case 'RENAME':
      return { to: v.renameTo };
    case 'CAST':
      return { to: v.castTo };
    case 'DATE_STANDARDIZE':
      return { inputFormat: v.inputFormat };
    case 'NULL_HANDLING': {
      const tokens = (v.nullTokens ?? '').split(',').map((t) => t.trim()).filter(Boolean);
      return { strategy: v.strategy, ...(v.strategy === 'fill_value' ? { fillValue: v.fillValue } : {}), ...(tokens.length ? { nullTokens: tokens } : {}) };
    }
    case 'CATEGORICAL_NORMALIZE': {
      if (v.mode !== 'map') return { mode: v.mode };
      const mapping: Record<string, string> = {};
      for (const line of (v.mapping ?? '').split('\n')) {
        const i = line.indexOf('=');
        if (i > 0) mapping[line.slice(0, i).trim()] = line.slice(i + 1).trim();
      }
      return { mode: 'map', mapping };
    }
    case 'DERIVED':
      return { name: v.derivedName, expression: v.expression, left: v.left, right: v.right };
    case 'DEDUPLICATE':
      return { keyColumns: v.keyColumns, keep: v.keep };
    case 'VALIDATE':
      return { check: v.check, action: v.action };
  }
}

const inputCls =
  'w-full rounded-lg border-none bg-surface-container-low px-space-md py-2 font-body-sm text-body-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary';
const labelCls = 'font-label-sm text-label-sm uppercase tracking-wider text-outline';

function Field({ label, htmlFor, error, children, hint }: { label: string; htmlFor: string; error?: string; children: React.ReactNode; hint?: string }) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={htmlFor} className={labelCls}>
        {label}
      </label>
      {children}
      {hint && !error && <span className="font-body-sm text-label-sm text-on-surface-variant">{hint}</span>}
      {error && (
        <span role="alert" className="font-body-sm text-label-sm text-error">
          {error}
        </span>
      )}
    </div>
  );
}

export function AddRuleModal({ open, onClose, datasetId, columns }: { open: boolean; onClose: () => void; datasetId: string; columns: DatasetColumn[] }) {
  const qc = useQueryClient();
  const [apiError, setApiError] = useState<unknown>(null);
  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      ruleType: 'TRIM',
      columnName: '',
      castTo: 'string',
      inputFormat: 'auto',
      strategy: 'set_null',
      mode: 'title_case',
      expression: 'ratio',
      keyColumns: [],
      keep: 'first',
      check: 'not_null',
      action: 'reject_row',
    },
  });
  const { register, handleSubmit, watch, formState, reset } = form;
  const errors = formState.errors;
  const ruleType = watch('ruleType');
  const strategy = watch('strategy');
  const mode = watch('mode');
  const check = watch('check');
  const needsColumn = !NO_COLUMN.includes(ruleType) && !(ruleType === 'VALIDATE' && ROWLESS_CHECKS.includes(check));
  const numericCols = columns.filter((c) => c.inferredType === 'integer' || c.inferredType === 'decimal');

  const create = useMutation({
    mutationFn: (v: FormValues) =>
      api(`/datasets/${datasetId}/rules`, {
        body: { ruleType: v.ruleType, columnName: needsColumn ? v.columnName : null, params: buildParams(v), ...(v.rationale ? { rationale: v.rationale } : {}) },
      }),
    onSuccess: () => {
      toast.success('Rule added and accepted');
      qc.invalidateQueries({ queryKey: ['dataset', datasetId] });
      setApiError(null);
      reset();
      onClose();
    },
    onError: (e) => setApiError(e),
  });

  const close = () => {
    setApiError(null);
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={close}
      title="Add transformation rule"
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" form="add-rule-form" icon="add" loading={create.isPending}>
            Add rule
          </Button>
        </>
      }
    >
      <form id="add-rule-form" className="flex flex-col gap-space-md" onSubmit={handleSubmit((v) => create.mutate(v))} noValidate>
        <p className="font-body-sm text-body-sm text-on-surface-variant">User rules are accepted immediately and applied in the canonical execution order (trim → nulls → categories → cast → dates → derived → validate → dedupe → rename).</p>
        <div className="grid grid-cols-1 gap-space-md sm:grid-cols-2">
          <Field label="Rule type" htmlFor="rf-type">
            <select id="rf-type" className={inputCls} {...register('ruleType')}>
              {FORM_RULE_TYPES.map((t) => (
                <option key={t} value={t}>
                  {RULE_LABELS[t]} ({t})
                </option>
              ))}
            </select>
          </Field>
          {needsColumn && (
            <Field label="Column" htmlFor="rf-col" error={errors.columnName?.message}>
              <select id="rf-col" className={inputCls} {...register('columnName')} aria-invalid={Boolean(errors.columnName)}>
                <option value="">Select column…</option>
                {columns.map((c) => (
                  <option key={c.id} value={c.normalizedName}>
                    {c.sourceName} ({c.inferredType}){c.isSensitive ? ' • sensitive' : ''}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </div>

        {ruleType === 'RENAME' && (
          <Field label="New column name" htmlFor="rf-rename" error={errors.renameTo?.message}>
            <input id="rf-rename" className={inputCls} placeholder="e.g. store_name" {...register('renameTo')} />
          </Field>
        )}
        {ruleType === 'CAST' && (
          <Field label="Target type" htmlFor="rf-cast" hint="Values that cannot be converted are quarantined.">
            <select id="rf-cast" className={inputCls} {...register('castTo')}>
              {['string', 'integer', 'decimal', 'date', 'boolean'].map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </Field>
        )}
        {ruleType === 'DATE_STANDARDIZE' && (
          <Field label="Input format" htmlFor="rf-df">
            <select id="rf-df" className={inputCls} {...register('inputFormat')}>
              <option value="auto">Auto-detect</option>
              <option value="excel_serial">Excel serial number</option>
              <option value="iso">ISO (YYYY-MM-DD)</option>
              <option value="mdy">MM/DD/YYYY</option>
              <option value="dmy">DD/MM/YYYY</option>
            </select>
          </Field>
        )}
        {ruleType === 'NULL_HANDLING' && (
          <div className="grid grid-cols-1 gap-space-md sm:grid-cols-2">
            <Field label="Strategy" htmlFor="rf-strat">
              <select id="rf-strat" className={inputCls} {...register('strategy')}>
                <option value="set_null">Set to NULL</option>
                <option value="fill_value">Fill with value</option>
                <option value="reject_row">Quarantine row</option>
              </select>
            </Field>
            {strategy === 'fill_value' && (
              <Field label="Fill value" htmlFor="rf-fill" error={errors.fillValue?.message}>
                <input id="rf-fill" className={inputCls} {...register('fillValue')} />
              </Field>
            )}
            <Field label="Extra null tokens" htmlFor="rf-tokens" hint="Comma separated, e.g. N/A, -, unknown">
              <input id="rf-tokens" className={inputCls} {...register('nullTokens')} />
            </Field>
          </div>
        )}
        {ruleType === 'CATEGORICAL_NORMALIZE' && (
          <>
            <Field label="Mode" htmlFor="rf-mode">
              <select id="rf-mode" className={inputCls} {...register('mode')}>
                <option value="title_case">Title Case</option>
                <option value="upper">UPPER</option>
                <option value="lower">lower</option>
                <option value="map">Explicit mapping</option>
              </select>
            </Field>
            {mode === 'map' && (
              <Field label="Mapping (one per line)" htmlFor="rf-map" error={errors.mapping?.message}>
                <textarea id="rf-map" rows={4} className={`${inputCls} font-code-mono`} placeholder={'coke = Coca-Cola\nCOKE = Coca-Cola'} {...register('mapping')} />
              </Field>
            )}
          </>
        )}
        {ruleType === 'DERIVED' && (
          <div className="grid grid-cols-1 gap-space-md sm:grid-cols-2">
            <Field label="Output column" htmlFor="rf-dname" error={errors.derivedName?.message}>
              <input id="rf-dname" className={inputCls} placeholder="e.g. profit_margin" {...register('derivedName')} />
            </Field>
            <Field label="Expression" htmlFor="rf-expr">
              <select id="rf-expr" className={inputCls} {...register('expression')}>
                <option value="ratio">ratio (left ÷ right)</option>
                <option value="product">product (left × right)</option>
                <option value="difference">difference (left − right)</option>
                <option value="sum">sum (left + right)</option>
              </select>
            </Field>
            <Field label="Left operand" htmlFor="rf-left" error={errors.left?.message}>
              <select id="rf-left" className={inputCls} {...register('left')}>
                <option value="">Select…</option>
                {numericCols.map((c) => (
                  <option key={c.id} value={c.normalizedName}>
                    {c.sourceName}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Right operand" htmlFor="rf-right" error={errors.right?.message}>
              <select id="rf-right" className={inputCls} {...register('right')}>
                <option value="">Select…</option>
                {numericCols.map((c) => (
                  <option key={c.id} value={c.normalizedName}>
                    {c.sourceName}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        )}
        {ruleType === 'DEDUPLICATE' && (
          <fieldset className="flex flex-col gap-1">
            <legend className={labelCls}>Key columns</legend>
            <div className="grid max-h-40 grid-cols-1 gap-1 overflow-y-auto rounded-lg bg-surface-container-low p-space-sm sm:grid-cols-2">
              {columns.map((c) => (
                <label key={c.id} className="flex items-center gap-space-xs font-body-sm text-body-sm text-on-surface">
                  <input type="checkbox" value={c.normalizedName} className="accent-primary" {...register('keyColumns')} />
                  {c.sourceName}
                </label>
              ))}
            </div>
            {errors.keyColumns && (
              <span role="alert" className="text-label-sm text-error">
                {errors.keyColumns.message}
              </span>
            )}
            <div className="mt-space-xs flex items-center gap-space-md">
              <span className={labelCls}>Keep</span>
              <label className="flex items-center gap-1 text-body-sm">
                <input type="radio" value="first" className="accent-primary" {...register('keep')} /> first
              </label>
              <label className="flex items-center gap-1 text-body-sm">
                <input type="radio" value="last" className="accent-primary" {...register('keep')} /> last
              </label>
            </div>
            <span className="text-label-sm text-on-surface-variant">Removed duplicates are recorded in quarantine. Deduplication is treated as a sensitive rule.</span>
          </fieldset>
        )}
        {ruleType === 'VALIDATE' && (
          <div className="grid grid-cols-1 gap-space-md sm:grid-cols-2">
            <Field label="Check" htmlFor="rf-check">
              <select id="rf-check" className={inputCls} {...register('check')}>
                <option value="not_null">Not null</option>
                <option value="non_negative">Non-negative</option>
                <option value="valid_date">Valid date</option>
                <option value="total_equals_price_x_units">Total = Price × Units</option>
                <option value="margin_consistent">Margin consistent</option>
              </select>
            </Field>
            <Field label="On failure" htmlFor="rf-action">
              <select id="rf-action" className={inputCls} {...register('action')}>
                <option value="reject_row">Quarantine row</option>
                <option value="flag">Flag only</option>
              </select>
            </Field>
          </div>
        )}
        <Field label="Rationale (optional)" htmlFor="rf-rat" error={errors.rationale?.message}>
          <input id="rf-rat" className={inputCls} placeholder="Why is this rule needed?" {...register('rationale')} />
        </Field>
        {apiError !== null && (
          <div role="alert" className="flex items-start gap-space-sm rounded-lg bg-error-container/60 px-space-md py-space-sm font-body-sm text-body-sm text-on-error-container">
            <Icon name="error" className="text-[18px]" />
            <div className="flex flex-col">
              <span className="font-semibold">The API rejected this rule</span>
              <span>{errorMessage(apiError)}</span>
              {apiError instanceof ApiError && apiError.status === 400 && !apiError.issues?.length && <span className="text-label-sm">Check the column selection and parameters.</span>}
            </div>
          </div>
        )}
      </form>
    </Modal>
  );
}
