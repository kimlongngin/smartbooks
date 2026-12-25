import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { cx, fmtInt } from '@/lib/format';
import { EmptyState, ErrorState, Icon, Skeleton } from '@/components/ui';
import { fmtCell, RULE_LABELS, type PreviewResponse, type TransformationRule } from './types';

type Mode = 'accepted' | 'accepted_and_suggested';

export function usePreview(datasetId: string, mode: Mode, limit: number) {
  return useQuery({
    queryKey: ['dataset', datasetId, 'preview', mode, limit],
    queryFn: () => api<PreviewResponse>(`/datasets/${datasetId}/preview`, { query: { rules: mode, limit } }),
    placeholderData: (prev) => prev,
  });
}

export function PreviewPanel({ rules, mode, setMode, preview }: { rules: TransformationRule[]; mode: Mode; setMode: (m: Mode) => void; preview: ReturnType<typeof usePreview> }) {
  const [onlyChanged, setOnlyChanged] = useState(false);
  const data = preview.data;
  const ruleById = new Map(rules.map((r) => [r.id, r]));
  const rows = (data?.rows ?? []).filter((r) => !onlyChanged || r.rejectedReason || (r.after && Object.keys(r.before).some((k) => r.before[k] !== r.after![k])) || (r.after && Object.keys(r.after).length !== Object.keys(r.before).length));
  const outCols = data?.outputColumns ?? [];
  const derived = outCols.filter((c) => !data?.columns.some((ic) => ic.name === c.from));

  return (
    <section className="flex flex-col overflow-hidden rounded-xl bg-surface-container-lowest shadow-sm" aria-labelledby="preview-title">
      <div className="flex flex-col justify-between gap-space-md bg-surface-container-lowest p-space-lg lg:flex-row lg:items-center">
        <div>
          <h2 id="preview-title" className="font-headline-md text-headline-md text-on-surface">
            Before / After Preview
          </h2>
          <p className="mt-0.5 font-body-sm text-body-sm text-on-surface-variant">
            Rules are applied to the full sheet with the same engine the ETL worker uses; the first {data?.rows.length ?? '…'} rows are shown. Changed cells are highlighted.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-space-sm">
          <div role="radiogroup" aria-label="Rules included in preview" className="inline-flex rounded-lg bg-surface-container p-0.5">
            {(
              [
                ['accepted', 'Accepted rules'],
                ['accepted_and_suggested', 'Accepted + suggested'],
              ] as const
            ).map(([v, l]) => (
              <button
                key={v}
                type="button"
                role="radio"
                aria-checked={mode === v}
                onClick={() => setMode(v)}
                className={cx('rounded-md px-space-md py-1.5 font-body-sm text-body-sm font-semibold transition-colors', mode === v ? 'bg-surface-container-lowest text-primary shadow-sm' : 'text-on-surface-variant hover:text-on-surface')}
              >
                {l}
              </button>
            ))}
          </div>
          <label className="flex cursor-pointer items-center gap-1.5 font-body-sm text-body-sm text-on-surface-variant">
            <input type="checkbox" className="accent-primary" checked={onlyChanged} onChange={(e) => setOnlyChanged(e.target.checked)} />
            Only changed rows
          </label>
          {preview.isFetching && <Icon name="progress_activity" className="animate-spin text-[18px] text-primary" label="Refreshing preview" />}
        </div>
      </div>

      {preview.isError ? (
        <div className="p-space-lg">
          <ErrorState error={preview.error} onRetry={() => preview.refetch()} title="Preview failed" />
        </div>
      ) : !data ? (
        <div className="flex flex-col gap-space-sm p-space-lg">
          <Skeleton className="h-16" />
          <Skeleton className="h-48" />
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-space-sm px-space-lg md:grid-cols-4">
            {[
              { label: 'Input rows', value: data.totals.input, cls: 'text-on-surface', icon: 'table_rows' },
              { label: 'Output rows', value: data.totals.output, cls: 'text-secondary', icon: 'output' },
              { label: 'Quarantined', value: data.totals.rejected, cls: data.totals.rejected ? 'text-error' : 'text-on-surface', icon: 'block' },
              { label: 'Flagged', value: data.totals.flagged, cls: data.totals.flagged ? 'text-amber-700' : 'text-on-surface', icon: 'flag' },
            ].map((t) => (
              <div key={t.label} className="flex items-center justify-between rounded-lg bg-surface-container-low px-space-md py-space-sm">
                <div className="flex flex-col">
                  <span className="font-label-sm text-label-sm uppercase tracking-wider text-outline">{t.label}</span>
                  <span className={cx('font-headline-md text-headline-md', t.cls)}>{fmtInt(t.value)}</span>
                </div>
                <Icon name={t.icon} className="text-outline" />
              </div>
            ))}
          </div>
          {data.totals.sampled && <p className="px-space-lg pt-space-sm text-label-sm text-on-surface-variant">Large sheet: preview statistics are computed over the first 200,000 rows.</p>}

          {Object.keys(data.ruleStats).length > 0 && (
            <div className="px-space-lg pt-space-md">
              <h3 className="mb-space-xs font-label-sm text-label-sm uppercase tracking-wider text-outline">Per-rule impact ({mode === 'accepted' ? 'accepted only' : 'accepted + suggested'})</h3>
              <div className="flex flex-wrap gap-space-xs">
                {Object.entries(data.ruleStats).map(([id, s]) => {
                  const r = ruleById.get(id);
                  return (
                    <span key={id} className="inline-flex items-center gap-1.5 rounded-full bg-surface-container px-space-sm py-0.5 font-code-mono text-label-sm text-on-surface-variant">
                      <span className="font-semibold text-on-surface">{r ? RULE_LABELS[r.ruleType] ?? r.ruleType : id.slice(0, 8)}</span>
                      {r?.columnName && <span className="text-primary">{r.columnName}</span>}
                      <span>· {fmtInt(s.affected)} affected</span>
                      {s.rejected > 0 && <span className="text-error">· {fmtInt(s.rejected)} quarantined</span>}
                    </span>
                  );
                })}
              </div>
            </div>
          )}

          {Object.keys(data.ruleStats).length === 0 && (
            <p className="px-space-lg pt-space-md font-body-sm text-body-sm text-on-surface-variant">
              No rules are {mode === 'accepted' ? 'accepted' : 'accepted or suggested'} yet — the output equals the input. {mode === 'accepted' && 'Switch to “Accepted + suggested” to preview the recommendations.'}
            </p>
          )}

          <div className="mt-space-md w-full overflow-x-auto">
            {rows.length === 0 ? (
              <EmptyState icon="filter_alt_off" title="No changed rows in this sample" description="None of the previewed rows are modified or quarantined by the selected rules." />
            ) : (
              <table className="w-full text-left">
                <caption className="sr-only">Before and after values per row</caption>
                <thead>
                  <tr className="bg-surface-container-low font-label-sm text-label-sm uppercase tracking-wider text-outline">
                    <th scope="col" className="sticky left-0 bg-surface-container-low px-space-md py-space-md">
                      Row
                    </th>
                    {data.columns.map((c) => {
                      const out = outCols.find((o) => o.from === c.name);
                      return (
                        <th key={c.name} scope="col" className="whitespace-nowrap px-space-md py-space-md">
                          <span className="block">{c.sourceName}</span>
                          {out && out.name !== c.name && <span className="block font-code-mono normal-case text-primary">→ {out.name}</span>}
                        </th>
                      );
                    })}
                    {derived.map((c) => (
                      <th key={c.name} scope="col" className="whitespace-nowrap px-space-md py-space-md text-secondary">
                        <span className="block">{c.name}</span>
                        <span className="block font-code-mono normal-case">derived</span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="font-code-mono text-code-mono text-on-surface">
                  {rows.map((r) => {
                    const rejected = Boolean(r.rejectedReason);
                    return (
                      <tr key={r.rowNumber} className={cx('align-top transition-colors', rejected ? 'bg-error-container/30' : 'hover:bg-surface-container-low/60')}>
                        <th scope="row" className={cx('sticky left-0 whitespace-nowrap px-space-md py-2 text-left font-semibold', rejected ? 'bg-error-container/60 text-on-error-container' : 'bg-surface-container-lowest text-on-surface-variant')}>
                          #{r.rowNumber}
                          {rejected && (
                            <span className="mt-1 block max-w-[220px] whitespace-normal font-body-sm text-label-sm font-normal text-error">
                              <Icon name="block" className="mr-0.5 align-middle text-[14px]" />
                              Quarantined: {r.rejectedReason}
                            </span>
                          )}
                        </th>
                        {data.columns.map((c) => {
                          const out = outCols.find((o) => o.from === c.name);
                          const b = r.before[c.name];
                          const a = r.after && out ? r.after[out.name] : undefined;
                          const changed = r.after !== null && out !== undefined && a !== b;
                          return (
                            <td key={c.name} className={cx('whitespace-nowrap px-space-md py-2', changed && 'bg-secondary-fixed/30')}>
                              {changed ? (
                                <span className="flex flex-col">
                                  <span className="text-label-sm text-error line-through" aria-label={`before: ${fmtCell(b)}`}>
                                    {fmtCell(b)}
                                  </span>
                                  <span className="font-semibold text-on-surface" aria-label={`after: ${fmtCell(a)}`}>
                                    {fmtCell(a)}
                                  </span>
                                </span>
                              ) : (
                                <span className={cx(b === null || b === '' ? 'text-outline italic' : '', rejected && 'text-on-surface-variant')}>{fmtCell(b)}</span>
                              )}
                            </td>
                          );
                        })}
                        {derived.map((c) => (
                          <td key={c.name} className="whitespace-nowrap bg-secondary-fixed/20 px-space-md py-2 font-semibold">
                            {r.after ? fmtCell(r.after[c.name]) : '—'}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          {data.rejectedSample.length > 0 && (
            <details className="px-space-lg py-space-md">
              <summary className="cursor-pointer font-body-sm text-body-sm font-semibold text-error">
                {fmtInt(data.totals.rejected)} row(s) would be quarantined — show reasons{data.rejectedSample.length < data.totals.rejected ? ` (first ${data.rejectedSample.length})` : ''}
              </summary>
              <ul className="mt-space-sm flex flex-col gap-1 font-code-mono text-code-mono text-on-surface-variant">
                {data.rejectedSample.map((s) => (
                  <li key={s.rowNumber}>
                    <span className="font-semibold text-on-surface">Row {s.rowNumber}</span> — {s.reason}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </section>
  );
}
