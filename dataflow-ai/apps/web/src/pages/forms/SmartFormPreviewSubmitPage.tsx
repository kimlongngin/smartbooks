import { useMemo, useState } from 'react';
import { useI18n } from '@/lib/i18n';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { ErrorState, Icon, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { toast, useActiveCompany } from '@/stores';
import { evalClientCondition, evalClientFormula, type FormFieldDef, type SmartFormDTO } from './smartFormsTypes';

export default function SmartFormPreviewSubmitPage({ mode }: { mode: 'preview' | 'submit' }) {
  const { id } = useParams<{ id: string }>();
  const nav = useNavigate();
  const activeCompany = useActiveCompany();
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>('desktop');
  const { lang, setLang } = useI18n();
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const km = lang === 'km';
  const q = useQuery({
    queryKey: ['forms', 'detail', id, activeCompany?.id],
    queryFn: () => api<{ form: SmartFormDTO }>(`/forms/${id}`),
    enabled: Boolean(id),
  });

  const form = q.data?.form;
  const fields: FormFieldDef[] = useMemo(() => {
    if (!form) return [];
    if (mode === 'submit' && form.versions?.length) {
      return form.versions[0].schema ?? form.draftSchema ?? [];
    }
    return form.draftSchema ?? [];
  }, [form, mode]);

  // Live computed values for preview & entry
  const computed = useMemo(() => {
    const out: Record<string, unknown> = { ...values };
    for (const f of fields) {
      if (f.fieldType === 'CALCULATED' && f.calculationFormula) {
        out[f.fieldKey] = evalClientFormula(f.calculationFormula, out);
      }
    }
    return out;
  }, [fields, values]);

  const submitMut = useMutation({
    mutationFn: (isDraft: boolean) =>
      api<{ submission: { id: string; status: string } }>(`/forms/${id}/submissions`, {
        method: 'POST',
        body: { values, isDraft },
      }),
    onSuccess: (res, isDraft) => {
      setFieldErrors({});
      toast.success(
        isDraft
          ? 'Draft saved'
          : res.submission.status === 'PENDING_APPROVAL'
            ? 'Submitted for approval!'
            : 'Submitted & synced to live dashboard!',
      );
      nav(`/app/forms/${id}/submissions`);
    },
    onError: (err: any) => {
      const valErrors = err?.body?.validationErrors as { fieldKey: string; message: string }[] | undefined;
      if (Array.isArray(valErrors)) {
        const map: Record<string, string> = {};
        valErrors.forEach((e) => (map[e.fieldKey] = e.message));
        setFieldErrors(map);
        toast.error('Please fix the highlighted validation errors');
      } else {
        toast.error(errorMessage(err));
      }
    },
  });

  const setVal = (key: string, val: unknown) => {
    setValues((prev) => ({ ...prev, [key]: val }));
    setFieldErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  return (
    <UserShell breadcrumb={`${mode === 'preview' ? 'Preview' : 'Submit'} · ${form?.name ?? 'Smart Form'}`}>
      <div className={cx('mx-auto flex w-full max-w-5xl flex-col gap-5 px-space-lg py-space-xl', km && 'font-khmer')}>
        {q.isLoading ? (
          <Skeleton className="h-96 rounded-3xl" />
        ) : q.isError || !form ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <Link to={`/app/forms/${form.id}/builder`} className="flex h-9 w-9 items-center justify-center rounded-full bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/20 hover:bg-primary hover:text-white">
                  <Icon name="arrow_back" className="text-[18px]" />
                </Link>
                <div>
                  <h1 className="text-lg font-bold text-on-surface">{km && form.nameKm ? form.nameKm : form.name}</h1>
                  <p className="text-xs text-outline">{mode === 'preview' ? 'Live Desktop & Mobile Layout Preview' : 'Submit Validated Business Record'}</p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                {mode === 'preview' && (
                  <div className="inline-flex rounded-full bg-surface-container-lowest p-1 shadow-sm ring-1 ring-outline-variant/20">
                    <button type="button" onClick={() => setViewport('desktop')} className={cx('inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-bold', viewport === 'desktop' ? 'bg-primary text-white' : 'text-on-surface-variant')}>
                      <Icon name="desktop_windows" className="text-[15px]" /> Desktop
                    </button>
                    <button type="button" onClick={() => setViewport('mobile')} className={cx('inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-bold', viewport === 'mobile' ? 'bg-primary text-white' : 'text-on-surface-variant')}>
                      <Icon name="smartphone" className="text-[15px]" /> Mobile
                    </button>
                  </div>
                )}
                <div className="inline-flex rounded-full bg-surface-container-lowest p-1 shadow-sm ring-1 ring-outline-variant/20">
                  <button type="button" onClick={() => setLang('en')} className={cx('rounded-full px-2.5 py-1 text-xs font-bold', lang === 'en' ? 'bg-primary text-white' : 'text-on-surface-variant')}>EN</button>
                  <button type="button" onClick={() => setLang('km')} className={cx('rounded-full px-2.5 py-1 text-xs font-bold', lang === 'km' ? 'bg-primary text-white' : 'text-on-surface-variant')} style={{ fontFamily: "'Kantumruy Pro', sans-serif" }}>ខ្មែរ</button>
                </div>
              </div>
            </div>

            {/* Responsive Form Card */}
            <div className={cx('mx-auto w-full rounded-3xl bg-surface-container-lowest p-6 shadow-md ring-1 ring-outline-variant/15 transition-all', viewport === 'mobile' ? 'max-w-sm' : 'max-w-2xl')}>
              {form.description && <p className="mb-5 text-xs text-outline">{form.description}</p>}

              <div className="space-y-4">
                {fields.map((f) => {
                  const showIf = f.conditionalLogic?.showIf;
                  if (showIf && showIf.length > 0 && !showIf.every((r) => evalClientCondition(r, computed))) {
                    return null;
                  }
                  const label = km && f.labelKm ? f.labelKm : f.label;
                  const err = fieldErrors[f.fieldKey];

                  if (f.fieldType === 'CONDITIONAL_SECTION') {
                    return (
                      <div key={f.fieldKey} className="border-t border-outline-variant/20 pt-3">
                        <h3 className="text-sm font-bold text-primary">{label}</h3>
                      </div>
                    );
                  }

                  if (f.fieldType === 'CALCULATED') {
                    return (
                      <div key={f.fieldKey} className="rounded-2xl bg-indigo-50/70 px-4 py-3 ring-1 ring-indigo-200/70">
                        <div className="text-xs font-bold text-indigo-900">{label}</div>
                        <div className="mt-1 font-code-mono text-lg font-black text-primary">
                          {computed[f.fieldKey] !== null && computed[f.fieldKey] !== undefined ? String(computed[f.fieldKey]) : '0'}
                        </div>
                      </div>
                    );
                  }

                  if (f.fieldType === 'REPEATING_SECTION') {
                    const rows = (Array.isArray(values[f.fieldKey]) ? values[f.fieldKey] : [{}]) as Record<string, unknown>[];
                    const subFields = f.subFields ?? [{ fieldKey: 'item', label: 'Item', fieldType: 'TEXT', position: 0 }];
                    return (
                      <div key={f.fieldKey} className="space-y-2 rounded-2xl border border-dashed border-outline-variant/40 p-4">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-bold text-on-surface">{label}</span>
                          <button type="button" onClick={() => setVal(f.fieldKey, [...rows, {}])} className="inline-flex h-7 items-center gap-1 rounded-full bg-primary/10 px-3 text-[11px] font-bold text-primary">
                            <Icon name="add" className="text-[14px]" /> Add Row
                          </button>
                        </div>
                        {rows.map((row, rIdx) => (
                          <div key={rIdx} className="grid grid-cols-1 gap-2 rounded-xl bg-surface-container-low p-2.5 sm:grid-cols-3">
                            {subFields.map((sf) => (
                              <input
                                key={sf.fieldKey}
                                placeholder={sf.label}
                                type={['INTEGER', 'DECIMAL', 'CURRENCY_USD', 'CURRENCY_KHR'].includes(sf.fieldType) ? 'number' : 'text'}
                                value={String(row[sf.fieldKey] ?? '')}
                                onChange={(e) => {
                                  const next = rows.map((r, i) => (i === rIdx ? { ...r, [sf.fieldKey]: e.target.value } : r));
                                  setVal(f.fieldKey, next);
                                }}
                                className="h-8 rounded-lg bg-surface-container-lowest px-2.5 text-xs"
                              />
                            ))}
                          </div>
                        ))}
                      </div>
                    );
                  }

                  return (
                    <div key={f.fieldKey}>
                      <label className="text-xs font-bold text-on-surface">
                        {label} {f.required && <span className="text-error">*</span>}
                      </label>
                      {f.fieldType === 'LONG_TEXT' ? (
                        <textarea
                          rows={3}
                          value={String(values[f.fieldKey] ?? '')}
                          onChange={(e) => setVal(f.fieldKey, e.target.value)}
                          className="mt-1 w-full rounded-xl bg-surface-container-low p-3 text-sm"
                        />
                      ) : f.fieldType === 'DROPDOWN' ? (
                        <select value={String(values[f.fieldKey] ?? '')} onChange={(e) => setVal(f.fieldKey, e.target.value)} className="mt-1 h-10 w-full rounded-xl bg-surface-container-low px-3 text-sm">
                          <option value="">Select…</option>
                          {(f.options ?? []).map((o) => (
                            <option key={o.value} value={o.value}>{o.label}</option>
                          ))}
                        </select>
                      ) : f.fieldType === 'RADIO' ? (
                        <div className="mt-1.5 flex flex-wrap gap-3">
                          {(f.options ?? []).map((o) => (
                            <label key={o.value} className="inline-flex items-center gap-1.5 text-xs font-semibold">
                              <input type="radio" name={f.fieldKey} checked={values[f.fieldKey] === o.value} onChange={() => setVal(f.fieldKey, o.value)} />
                              {o.label}
                            </label>
                          ))}
                        </div>
                      ) : f.fieldType === 'CHECKBOX' ? (
                        <label className="mt-1.5 flex items-center gap-2 text-xs font-semibold">
                          <input type="checkbox" checked={Boolean(values[f.fieldKey])} onChange={(e) => setVal(f.fieldKey, e.target.checked)} />
                          {f.description || label}
                        </label>
                      ) : (
                        <input
                          type={
                            f.fieldType === 'DATE'
                              ? 'date'
                              : f.fieldType === 'TIME'
                                ? 'time'
                                : f.fieldType === 'EMAIL'
                                  ? 'email'
                                  : ['INTEGER', 'DECIMAL', 'CURRENCY_USD', 'CURRENCY_KHR'].includes(f.fieldType)
                                    ? 'number'
                                    : 'text'
                          }
                          step={f.fieldType === 'INTEGER' ? '1' : 'any'}
                          value={String(values[f.fieldKey] ?? '')}
                          onChange={(e) => setVal(f.fieldKey, e.target.value)}
                          className={cx('mt-1 h-10 w-full rounded-xl bg-surface-container-low px-3.5 text-sm', err && 'ring-2 ring-error')}
                        />
                      )}
                      {err && <p className="mt-1 text-[11px] font-semibold text-error">{err}</p>}
                    </div>
                  );
                })}
              </div>

              {mode === 'submit' && (
                <div className="mt-6 flex flex-wrap justify-end gap-2 border-t border-outline-variant/15 pt-4">
                  <button
                    type="button"
                    disabled={submitMut.isPending}
                    onClick={() => submitMut.mutate(true)}
                    className="inline-flex h-10 items-center gap-1.5 rounded-full bg-surface-container px-5 text-xs font-bold text-on-surface hover:bg-surface-container-high"
                  >
                    <Icon name="save" className="text-[16px]" /> Save Draft
                  </button>
                  <button
                    type="button"
                    disabled={submitMut.isPending}
                    onClick={() => submitMut.mutate(false)}
                    className="inline-flex h-10 items-center gap-1.5 rounded-full bg-primary px-6 text-xs font-bold text-white shadow-sm hover:bg-primary-container"
                  >
                    <Icon name="send" className="text-[16px]" />
                    {submitMut.isPending ? 'Validating…' : 'Submit Record'}
                  </button>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </UserShell>
  );
}
