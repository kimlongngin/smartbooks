import { Fragment, type ReactNode } from 'react';
import { Icon } from '@/components/ui';
import { cx, formatMetric } from '@/lib/format';

export interface WidgetQuery {
  kind: 'kpi' | 'series' | 'quality' | 'records';
  metrics: string[];
  dimension?: string;
  limit?: number;
  sort?: 'metric_desc' | 'dimension_asc';
}
export interface FieldDef {
  key: string;
  label: string;
  format?: string;
}
export interface Fields {
  sourceKind: 'sales_3nf' | 'generic';
  metrics: FieldDef[];
  dimensions: FieldDef[];
  filterFields?: string[];
}
export interface SqlPreview {
  captured: { sql: string; params: unknown[] }[];
  error?: string;
  refs?: string[];
}

/** Stable key order so JSON diffs are meaningful. */
export function normalizeQuery(q: WidgetQuery): WidgetQuery {
  return {
    kind: q.kind,
    metrics: [...(q.metrics ?? [])],
    ...(q.dimension ? { dimension: q.dimension } : {}),
    ...(q.sort ? { sort: q.sort } : {}),
    ...(q.limit !== undefined && q.limit !== null && !Number.isNaN(q.limit) ? { limit: q.limit } : {}),
  };
}
export const querySig = (q: WidgetQuery) => JSON.stringify(normalizeQuery(q));

/** Client-side mirror of findBrokenReferences, using the field catalog returned by the API. */
export function clientBrokenRefs(q: WidgetQuery, f: Fields | undefined): string[] {
  if (!f) return [];
  const m = new Set(f.metrics.map((x) => x.key));
  const d = new Set(f.dimensions.map((x) => x.key));
  return [...q.metrics.filter((k) => !m.has(k)).map((k) => `metric:${k}`), ...(q.dimension && !d.has(q.dimension) ? [`dimension:${q.dimension}`] : [])];
}
const refValue = (r: string) => r.slice(r.indexOf(':') + 1);

// ───────── line diff (LCS) ─────────
export interface DLine {
  type: 'same' | 'add' | 'del';
  text: string;
  a?: number;
  b?: number;
}
export function lineDiff(a: string[], b: string[]): DLine[] {
  const n = a.length;
  const m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out: DLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) out.push({ type: 'same', text: a[i], a: ++i, b: ++j });
    else if (dp[i + 1][j] >= dp[i][j + 1]) out.push({ type: 'del', text: a[i], a: ++i });
    else out.push({ type: 'add', text: b[j], b: ++j });
  }
  while (i < n) out.push({ type: 'del', text: a[i], a: ++i });
  while (j < m) out.push({ type: 'add', text: b[j], b: ++j });
  return out;
}

const lastQuoted = (line: string) => /"([^"]*)",?\s*$/.exec(line)?.[1];

function CodeLine({ no, text, tone, note }: { no: ReactNode; text: string; tone?: 'del' | 'add' | 'broken'; note?: string }) {
  return (
    <div
      className={cx(
        'flex items-start gap-space-sm rounded py-0.5',
        tone === 'del' || tone === 'broken' ? '-mx-space-lg bg-error/25 px-space-lg' : tone === 'add' ? '-mx-space-lg bg-secondary/25 px-space-lg' : undefined,
      )}
    >
      <span className={cx('w-8 shrink-0 select-none text-right', tone === 'del' || tone === 'broken' ? 'font-bold text-error' : tone === 'add' ? 'font-bold text-secondary-fixed' : 'text-outline-variant')}>{no}</span>
      <span className={cx('whitespace-pre', tone === 'del' || tone === 'broken' ? 'font-semibold text-error-container' : tone === 'add' ? 'font-semibold text-secondary-fixed' : 'text-inverse-on-surface')}>{text}</span>
      {note && <span className={cx('ml-auto select-none pl-space-md font-body-sm text-body-sm', tone === 'add' ? 'text-secondary-fixed' : 'text-error')}>{note}</span>}
    </div>
  );
}

function Pane({ title, dot, titleCls, right, children }: { title: string; dot: string; titleCls: string; right?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col bg-inverse-surface font-code-mono text-code-mono text-inverse-on-surface">
      <div className="flex h-10 items-center justify-between bg-inverse-surface/80 px-space-md">
        <div className="flex items-center gap-space-xs">
          <span className={cx('h-2.5 w-2.5 rounded-full', dot)} />
          <span className={cx('font-label-sm text-label-sm font-semibold uppercase tracking-wider', titleCls)}>{title}</span>
        </div>
        {right}
      </div>
      <div className="space-y-1 overflow-x-auto p-space-lg text-[13px] leading-relaxed">{children}</div>
    </div>
  );
}

/** Side-by-side or unified diff of the current vs proposed binding query JSON, with broken refs in red. */
export function QueryDiff({ current, proposed, currentBroken, proposedBroken, mode, proposedStatus }: { current: WidgetQuery; proposed: WidgetQuery; currentBroken: string[]; proposedBroken: string[]; mode: 'side' | 'unified'; proposedStatus: ReactNode }) {
  const a = JSON.stringify(normalizeQuery(current), null, 2).split('\n');
  const b = JSON.stringify(normalizeQuery(proposed), null, 2).split('\n');
  const diff = lineDiff(a, b);
  const badA = new Set(currentBroken.map(refValue));
  const badB = new Set(proposedBroken.map(refValue));
  const isBad = (line: string, set: Set<string>) => {
    const v = lastQuoted(line);
    return v !== undefined && !/^\s*"kind"/.test(line) && !/^\s*"sort"/.test(line) && set.has(v);
  };
  if (mode === 'unified') {
    return (
      <Pane title="Unified query diff" dot="bg-primary-fixed-dim" titleCls="text-primary-fixed-dim" right={proposedStatus}>
        {diff.map((l, i) => (
          <CodeLine
            key={i}
            no={l.type === 'del' ? `- ${l.a}` : l.type === 'add' ? `+ ${l.b}` : l.b}
            text={l.text}
            tone={l.type === 'same' ? (isBad(l.text, badA) ? 'broken' : undefined) : l.type}
            note={l.type === 'del' && isBad(l.text, badA) ? '/* unknown reference */' : l.type === 'add' && isBad(l.text, badB) ? '/* still unknown */' : undefined}
          />
        ))}
      </Pane>
    );
  }
  return (
    <div className="grid grid-cols-1 divide-y divide-surface-container-highest lg:grid-cols-2 lg:divide-x lg:divide-y-0">
      <Pane title={currentBroken.length ? 'Current broken binding' : 'Current binding'} dot={currentBroken.length ? 'bg-error' : 'bg-secondary-fixed'} titleCls={currentBroken.length ? 'text-error-container' : 'text-secondary-fixed'} right={<span className="font-label-sm text-label-sm text-outline-variant">stored widget metadata</span>}>
        {diff
          .filter((l) => l.type !== 'add')
          .map((l, i) => {
            const bad = isBad(l.text, badA);
            return <CodeLine key={i} no={l.type === 'del' ? `- ${l.a}` : l.a} text={l.text} tone={bad ? 'broken' : l.type === 'del' ? 'del' : undefined} note={bad ? '/* unknown reference */' : undefined} />;
          })}
      </Pane>
      <Pane title="Proposed mapping" dot="bg-secondary-fixed" titleCls="text-secondary-fixed" right={proposedStatus}>
        {diff
          .filter((l) => l.type !== 'del')
          .map((l, i) => {
            const bad = isBad(l.text, badB);
            return <CodeLine key={i} no={l.type === 'add' ? `+ ${l.b}` : l.b} text={l.text} tone={bad ? 'broken' : l.type === 'add' ? 'add' : undefined} note={bad ? '/* unknown reference */' : l.type === 'add' ? '/* remapped */' : undefined} />;
          })}
      </Pane>
    </div>
  );
}

// ───────── structure ("AST") tree ─────────
function TreeNode({ label, value, broken, children, icon, hint }: { label: string; value?: ReactNode; broken?: boolean; children?: ReactNode; icon: string; hint?: string }) {
  return (
    <li className="relative">
      <div className={cx('inline-flex flex-wrap items-center gap-1.5 rounded-lg px-2 py-1', broken ? 'bg-error-container text-on-error-container ring-1 ring-error' : 'bg-surface-container-low text-on-surface')}>
        <Icon name={broken ? 'error' : icon} className={cx('text-[15px]', broken ? 'text-error' : 'text-primary')} />
        <span className="font-label-sm text-label-sm font-semibold uppercase tracking-wider text-on-surface-variant">{label}</span>
        {value !== undefined && <span className={cx('font-code-mono text-[12px]', broken ? 'font-bold' : 'text-on-surface')}>{value}</span>}
        {hint && <span className={cx('font-body-sm text-[11px]', broken ? 'text-error' : 'text-on-surface-variant')}>{hint}</span>}
      </div>
      {children && <ul className="ml-4 mt-1 space-y-1 border-l border-outline-variant/60 pl-4">{children}</ul>}
    </li>
  );
}

export function QueryTree({ title, query, broken, fields, sourceKind }: { title: string; query: WidgetQuery; broken: string[]; fields?: Fields; sourceKind: string }) {
  const bad = new Set(broken);
  const mLabel = (k: string) => fields?.metrics.find((m) => m.key === k)?.label;
  const dLabel = (k: string) => fields?.dimensions.find((m) => m.key === k)?.label;
  return (
    <div className="min-w-0 rounded-xl bg-surface-container-lowest p-space-md">
      <div className="mb-space-sm flex items-center justify-between">
        <span className="font-label-sm text-label-sm font-bold uppercase tracking-wider text-on-surface-variant">{title}</span>
        <span className={cx('rounded px-2 py-0.5 font-code-mono text-[11px] font-semibold', broken.length ? 'bg-error-container text-on-error-container' : 'bg-secondary-fixed text-on-secondary-fixed')}>
          {broken.length ? `${broken.length} broken ref${broken.length === 1 ? '' : 's'}` : 'all refs resolve'}
        </span>
      </div>
      <ul className="space-y-1">
        <TreeNode label="WidgetQuery" value={`kind=${query.kind}`} icon="account_tree" hint={`source: ${sourceKind}`}>
          <TreeNode label="metrics" value={`[${query.metrics.length}]`} icon="functions">
            {query.metrics.length ? (
              query.metrics.map((k, i) => (
                <TreeNode key={`${k}-${i}`} label={`MetricRef ${i}`} value={k} icon="calculate" broken={bad.has(`metric:${k}`)} hint={bad.has(`metric:${k}`) ? 'not in field catalog' : mLabel(k)} />
              ))
            ) : (
              <TreeNode label="(empty)" icon="remove" />
            )}
          </TreeNode>
          {query.dimension !== undefined && <TreeNode label="DimensionRef" value={query.dimension} icon="category" broken={bad.has(`dimension:${query.dimension}`)} hint={bad.has(`dimension:${query.dimension}`) ? 'not in field catalog' : dLabel(query.dimension)} />}
          {query.sort && <TreeNode label="Sort" value={query.sort} icon="sort" />}
          {query.limit !== undefined && <TreeNode label="Limit" value={String(query.limit)} icon="vertical_align_bottom" />}
        </TreeNode>
      </ul>
    </div>
  );
}

// ───────── SQL + sample ─────────
export function SqlBlock({ preview, emptyText }: { preview?: SqlPreview | null; emptyText: string }) {
  if (!preview) return <p className="font-body-sm text-body-sm text-on-surface-variant">{emptyText}</p>;
  return (
    <div className="space-y-space-sm">
      {preview.captured.map((c, i) => (
        <div key={i} className="rounded-lg bg-inverse-surface p-space-sm font-code-mono text-[12px] text-inverse-on-surface">
          <div className="flex items-center justify-between pb-1 font-label-sm text-label-sm text-outline-variant">
            <span>STATEMENT {i + 1}</span>
            <span>parameterized</span>
          </div>
          <pre className="overflow-x-auto whitespace-pre-wrap break-words py-1">{c.sql}</pre>
          {c.params.length > 0 && (
            <ol className="mt-1 space-y-0.5 border-t border-outline/40 pt-1 text-[11px] text-tertiary-fixed-dim">
              {c.params.map((p, j) => (
                <li key={j}>
                  <span className="text-primary-fixed-dim">${j + 1}</span> = {JSON.stringify(p)}
                </li>
              ))}
            </ol>
          )}
        </div>
      ))}
      {!preview.captured.length && !preview.error && <p className="font-body-sm text-body-sm text-on-surface-variant">No SQL statement is generated for this widget kind.</p>}
      {preview.error && (
        <div className="flex items-start gap-1.5 rounded-lg bg-error-container px-space-sm py-1.5 font-code-mono text-[12px] text-on-error-container">
          <Icon name="cancel" className="text-[16px]" />
          {preview.error}
        </div>
      )}
    </div>
  );
}

type Sample = { kind?: string; values?: Record<string, number | null>; rows?: Record<string, unknown>[]; dimension?: string; metrics?: string[]; source?: string; columns?: string[]; total?: number } | null;

export function SamplePreview({ sample, fields }: { sample: unknown; fields?: Fields }) {
  const s = sample as Sample;
  if (!s) return null;
  const fmt = (k: string, v: unknown) => (typeof v === 'number' ? formatMetric(v, fields?.metrics.find((m) => m.key === k)?.format) : v === null || v === undefined ? '—' : String(v));
  const label = (k: string) => fields?.metrics.find((m) => m.key === k)?.label ?? fields?.dimensions.find((m) => m.key === k)?.label ?? k;
  if (s.kind === 'kpi' && s.values) {
    return (
      <div className="space-y-1">
        <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {Object.entries(s.values).map(([k, v]) => (
            <div key={k} className="rounded-lg bg-surface-container-low px-3 py-2">
              <dt className="font-label-sm text-[11px] uppercase tracking-wider text-on-surface-variant">{label(k)}</dt>
              <dd className="font-headline-sm text-headline-sm font-bold text-on-surface">{fmt(k, v)}</dd>
            </div>
          ))}
        </dl>
        {s.source && <p className="font-code-mono text-[11px] text-on-surface-variant">source: {s.source}</p>}
      </div>
    );
  }
  const rows = s.rows ?? [];
  if (rows.length || s.kind === 'series') {
    const cols = s.columns ?? (s.dimension ? [s.dimension, ...(s.metrics ?? [])] : Object.keys(rows[0] ?? {}));
    return (
      <div className="space-y-1">
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead>
              <tr className="bg-surface-container-low font-label-sm text-[11px] uppercase tracking-wider text-on-surface-variant">
                {cols.map((c) => (
                  <th key={c} className="px-3 py-2">
                    {label(c)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="font-code-mono text-[12px]">
              {rows.slice(0, 10).map((r, i) => (
                <tr key={i} className="hover:bg-surface-container-low/60">
                  {cols.map((c) => (
                    <td key={c} className="px-3 py-1.5">
                      {fmt(c, r[c])}
                    </td>
                  ))}
                </tr>
              ))}
              {!rows.length && (
                <tr>
                  <td colSpan={cols.length || 1} className="px-3 py-2 text-on-surface-variant">
                    Query returned no rows.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <p className="font-code-mono text-[11px] text-on-surface-variant">
          Showing {Math.min(10, rows.length)} of {s.total ?? rows.length} rows{s.source ? ` • source: ${s.source}` : ''}
        </p>
      </div>
    );
  }
  return <pre className="max-h-56 overflow-auto rounded-lg bg-surface-container-low p-space-sm font-code-mono text-[11px] text-on-surface">{JSON.stringify(s, null, 2).slice(0, 4000)}</pre>;
}

/** Chip list summarising what changes between current and proposed (the "token map"). */
export function ChangeChips({ current, proposed }: { current: WidgetQuery; proposed: WidgetQuery }) {
  const chips: ReactNode[] = [];
  const removed = current.metrics.filter((m) => !proposed.metrics.includes(m));
  const added = proposed.metrics.filter((m) => !current.metrics.includes(m));
  removed.forEach((m) => chips.push(<span key={`r${m}`} className="rounded bg-error-container px-space-sm py-1 font-medium text-on-error-container line-through">metric: {m}</span>));
  added.forEach((m) => chips.push(<span key={`a${m}`} className="rounded bg-secondary-container px-space-sm py-1 font-medium text-on-secondary-container">metric: {m}</span>));
  if ((current.dimension ?? '') !== (proposed.dimension ?? '')) {
    chips.push(
      <Fragment key="dim">
        <span className="rounded bg-error-container px-space-sm py-1 font-medium text-on-error-container line-through">dimension: {current.dimension ?? '∅'}</span>
        <Icon name="arrow_forward" className="text-[16px] text-outline" />
        <span className="rounded bg-secondary-container px-space-sm py-1 font-medium text-on-secondary-container">dimension: {proposed.dimension ?? '∅'}</span>
      </Fragment>,
    );
  }
  if ((current.sort ?? '') !== (proposed.sort ?? '')) chips.push(<span key="sort" className="rounded bg-surface-container px-space-sm py-1 font-medium text-primary">sort: {proposed.sort ?? 'default'}</span>);
  if ((current.limit ?? null) !== (proposed.limit ?? null)) chips.push(<span key="limit" className="rounded bg-surface-container px-space-sm py-1 font-medium text-primary">limit: {proposed.limit ?? 'default'}</span>);
  if (!removed.length && !added.length && current.metrics.join() !== proposed.metrics.join()) chips.push(<span key="order" className="rounded bg-surface-container px-space-sm py-1 font-medium text-primary">metric order changed</span>);
  return chips.length ? <>{chips}</> : <span className="font-body-sm text-body-sm text-on-surface-variant">No changes from the current binding yet.</span>;
}
