import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { Button, EmptyState, ErrorState, Icon, Modal, PageLoader, StatusPill } from '@/components/ui';
import { api, ApiError, errorMessage } from '@/lib/api';
import { cx, fmtDuration, fmtInt, fmtPercent } from '@/lib/format';
import { toast } from '@/stores';
import { AddRuleModal } from './AnalysisPage/RuleForm';
import { PreviewPanel, usePreview } from './AnalysisPage/PreviewPanel';
import {
  ACTIVE_JOB,
  CHECK_META,
  fmtCell,
  paramsSummary,
  RULE_ICONS,
  RULE_LABELS,
  SEVERITY_STYLES,
  type DatasetColumn,
  type DatasetDetail,
  type QualityResult,
  type RuleStatus,
  type TransformationRule,
} from './AnalysisPage/types';

function scoreLabel(score: number) {
  if (score >= 90) return { text: 'Excellent', cls: 'bg-secondary-fixed/40 text-on-secondary-fixed-variant', ring: 'text-secondary' };
  if (score >= 75) return { text: 'Good', cls: 'bg-primary-fixed/50 text-on-primary-fixed-variant', ring: 'text-primary' };
  if (score >= 50) return { text: 'Fair — review findings', cls: 'bg-amber-100 text-amber-800', ring: 'text-amber-600' };
  return { text: 'Poor — action required', cls: 'bg-error-container text-on-error-container', ring: 'text-error' };
}

function downloadJson(name: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/* ───────────────────────── Summary cards ───────────────────────── */

function SummaryCards({ ds }: { ds: DatasetDetail }) {
  const ps = ds.profileSummary;
  const score = Math.round(ps?.metrics.score ?? ds.qualityScore ?? 0);
  const sl = scoreLabel(score);
  const errors = ds.qualityResults.filter((q) => q.severity === 'ERROR').length;
  const warnings = ds.qualityResults.filter((q) => q.severity === 'WARNING').length;
  const infos = ds.qualityResults.filter((q) => q.severity === 'INFO').length;
  const key = ps?.potentialKeys?.[0];
  return (
    <div className="grid grid-cols-1 gap-space-lg sm:grid-cols-2 xl:grid-cols-4">
      <div className="group relative flex items-center justify-between overflow-hidden rounded-xl bg-surface-container-lowest p-space-lg shadow-sm">
        <div className="absolute -bottom-4 -right-4 h-24 w-24 rounded-full bg-secondary-container/20 transition-transform duration-500 group-hover:scale-125" />
        <div className="z-10 flex min-w-0 flex-col">
          <span className="font-label-sm text-label-sm uppercase tracking-wider text-outline">Data Quality Score</span>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="font-metric-display text-metric-display text-on-surface">{score}</span>
            <span className="font-body-md text-body-md text-outline">/100</span>
          </div>
          <div className="mt-2 flex items-center gap-1.5">
            <span className={cx('rounded-full px-2 py-0.5 font-label-sm text-label-sm font-bold tracking-tight', sl.cls)}>{sl.text}</span>
          </div>
        </div>
        <div className="relative z-10 h-16 w-16 shrink-0" role="img" aria-label={`Quality score ${score} out of 100`}>
          <svg className="h-full w-full -rotate-90" viewBox="0 0 36 36" aria-hidden>
            <path className="text-surface-container-high" d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831" fill="none" stroke="currentColor" strokeWidth="3.5" />
            <path className={sl.ring} d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831" fill="none" stroke="currentColor" strokeDasharray={`${score}, 100`} strokeLinecap="round" strokeWidth="3.5" />
          </svg>
          <div className="absolute inset-0 flex items-center justify-center">
            <Icon name={score >= 75 ? 'verified' : 'report'} className={cx('text-body-lg', sl.ring)} />
          </div>
        </div>
      </div>

      <div className="group relative flex flex-col justify-between overflow-hidden rounded-xl bg-surface-container-lowest p-space-lg shadow-sm">
        <div className="absolute -bottom-4 -right-4 h-24 w-24 rounded-full bg-primary-fixed/30 transition-transform duration-500 group-hover:scale-125" />
        <div className="z-10 flex items-center justify-between">
          <span className="font-label-sm text-label-sm uppercase tracking-wider text-outline">Total Records Profiled</span>
          <Icon name="table_rows" className="rounded-lg bg-surface-container p-1 text-body-md text-primary" />
        </div>
        <div className="z-10 mt-2">
          <div className="flex items-baseline gap-1.5">
            <span className="font-metric-display text-metric-display text-on-surface">{fmtInt(ds.rowCount)}</span>
            <span className="font-label-sm text-label-sm font-semibold text-secondary">rows</span>
          </div>
          <p className="mt-1 font-body-sm text-body-sm text-on-surface-variant">
            Evaluated across <span className="font-semibold text-on-surface">{ds.columnCount} attributes</span> · sheet <span className="font-code-mono">{ds.sheetName}</span>
          </p>
        </div>
        <div className="z-10 mt-3 h-1.5 w-full overflow-hidden rounded-full bg-surface-container" title={`Completeness ${fmtPercent(ps?.metrics.completeness, 2)}`}>
          <div className="h-full rounded-full bg-primary" style={{ width: `${Math.round((ps?.metrics.completeness ?? 0) * 100)}%` }} />
        </div>
      </div>

      <div className="group relative flex flex-col justify-between overflow-hidden rounded-xl bg-surface-container-lowest p-space-lg shadow-sm">
        <div className="absolute -bottom-4 -right-4 h-24 w-24 rounded-full bg-secondary-fixed/20 transition-transform duration-500 group-hover:scale-125" />
        <div className="z-10 flex items-center justify-between">
          <span className="font-label-sm text-label-sm uppercase tracking-wider text-outline">Issues Identified</span>
          <Icon name="warning" className="rounded-lg bg-surface-container p-1 text-body-md text-secondary" />
        </div>
        <div className="z-10 mt-2">
          <div className="flex items-baseline gap-2">
            <span className="font-metric-display text-metric-display text-on-surface">{errors + warnings}</span>
            <span className="font-label-sm text-label-sm font-medium text-on-surface-variant">
              {fmtInt(warnings)} warning{warnings === 1 ? '' : 's'}
            </span>
          </div>
          <div className="mt-1.5 flex items-center gap-1.5">
            <span className={cx('inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-label-sm text-label-sm font-semibold', errors ? 'bg-error-container text-on-error-container' : 'bg-secondary-fixed/30 text-secondary')}>
              <Icon name={errors ? 'error' : 'check_circle'} className="text-label-sm" /> {errors} Blocking Error{errors === 1 ? '' : 's'}
            </span>
          </div>
        </div>
        <div className="z-10 mt-3 flex items-center gap-1 font-label-sm text-label-sm text-outline">
          <Icon name="info" className="text-label-sm text-primary" />
          <span>{infos} informational note{infos === 1 ? '' : 's'}</span>
        </div>
      </div>

      <div className="group relative flex flex-col justify-between overflow-hidden rounded-xl bg-surface-container-lowest p-space-lg shadow-sm">
        <div className="absolute -bottom-4 -right-4 h-24 w-24 rounded-full bg-primary-fixed/20 transition-transform duration-500 group-hover:scale-125" />
        <div className="z-10 flex items-center justify-between">
          <span className="font-label-sm text-label-sm uppercase tracking-wider text-outline">Potential Unique Key</span>
          <Icon name="vpn_key" className="rounded-lg bg-surface-container p-1 text-body-md text-primary" />
        </div>
        <div className="z-10 mt-2">
          <span className={cx('font-code-mono text-body-lg font-bold', key ? 'text-primary' : 'text-outline')}>{key ?? 'None detected'}</span>
          <p className="mt-1 font-body-sm text-body-sm text-on-surface-variant">
            {key ? `100% unique, 0 null values${(ps?.potentialKeys.length ?? 0) > 1 ? ` (+${(ps?.potentialKeys.length ?? 1) - 1} more)` : ''}` : 'No single column is unique and non-null.'}
          </p>
        </div>
        <div className="z-10 mt-3 flex items-center justify-between rounded-lg bg-surface-container-low px-2 py-1 pt-2">
          <span className="font-label-sm text-label-sm text-outline">Exact duplicate rows</span>
          <span className="font-code-mono text-label-sm font-semibold text-on-surface">{fmtInt(ps?.duplicateRowCount ?? 0)}</span>
        </div>
      </div>
    </div>
  );
}

function ScoreBreakdown({ ds }: { ds: DatasetDetail }) {
  const m = ds.profileSummary?.metrics;
  const cf = ds.profileSummary?.crossField;
  if (!m) return null;
  const items = [
    { key: 'completeness', label: 'Completeness', weight: '35%', value: m.completeness, desc: '1 − null cells / total cells' },
    { key: 'validity', label: 'Validity', weight: '35%', value: m.validity, desc: '1 − invalid cells / non-null cells' },
    { key: 'uniqueness', label: 'Uniqueness', weight: '15%', value: m.uniqueness, desc: '1 − duplicate rows / rows' },
    { key: 'consistency', label: 'Consistency', weight: '15%', value: m.consistency, desc: '1 − rows failing cross-field checks / rows checked' },
  ];
  return (
    <section className="flex flex-col gap-space-md rounded-xl bg-surface-container-lowest p-space-lg shadow-sm lg:col-span-7" aria-labelledby="score-breakdown">
      <div className="flex items-center gap-space-sm">
        <Icon name="calculate" className="text-headline-sm text-primary" />
        <h2 id="score-breakdown" className="font-headline-sm text-headline-sm text-on-surface">
          Quality Score Breakdown
        </h2>
      </div>
      <div className="grid grid-cols-2 gap-space-sm md:grid-cols-4">
        {items.map((it) => (
          <div key={it.key} className="flex flex-col rounded-lg bg-surface-container-low p-space-md" title={it.desc}>
            <span className="font-label-sm text-label-sm uppercase tracking-wider text-outline">
              {it.label} <span className="normal-case">· w {it.weight}</span>
            </span>
            <span className="mt-1 font-headline-md text-headline-md text-on-surface">{fmtPercent(it.value, 2)}</span>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-container-high">
              <div className={cx('h-full rounded-full', it.value >= 0.95 ? 'bg-secondary' : it.value >= 0.8 ? 'bg-primary' : 'bg-error')} style={{ width: `${Math.max(2, it.value * 100)}%` }} />
            </div>
            <span className="mt-1 font-body-sm text-label-sm text-on-surface-variant">{it.desc}</span>
          </div>
        ))}
      </div>
      <details className="rounded-lg bg-surface-container-low px-space-md py-space-sm">
        <summary className="cursor-pointer font-body-sm text-body-sm font-semibold text-primary">How is the score calculated?</summary>
        <p className="mt-space-xs break-words font-code-mono text-code-mono text-on-surface">{m.formula}</p>
        {cf && (
          <p className="mt-space-xs font-body-sm text-body-sm text-on-surface-variant">
            Cross-field checks over {fmtInt(cf.checkedRows)} rows: {fmtInt(cf.totalMismatch)} total mismatches, {fmtInt(cf.marginMismatch)} margin mismatches, {fmtInt(cf.negativeValues)} negative values.
          </p>
        )}
      </details>
    </section>
  );
}

function ClassificationCard({ ds }: { ds: DatasetDetail }) {
  const ev = ds.classificationEvidence ?? {};
  const isSales = ds.classification === 'beverage_sales';
  return (
    <section className="flex flex-col gap-space-md rounded-xl bg-surface-container-lowest p-space-lg shadow-sm lg:col-span-5" aria-labelledby="classification-title">
      <div className="flex items-center justify-between gap-space-sm">
        <div className="flex items-center gap-space-sm">
          <Icon name="category" className="text-headline-sm text-secondary" />
          <h2 id="classification-title" className="font-headline-sm text-headline-sm text-on-surface">
            Dataset Classification
          </h2>
        </div>
        <span className={cx('rounded-full px-2.5 py-0.5 font-label-sm text-label-sm font-semibold', isSales ? 'bg-secondary-fixed/40 text-on-secondary-fixed-variant' : 'bg-surface-container text-on-surface-variant')}>
          {isSales ? 'Beverage sales' : 'Generic dataset'}
        </span>
      </div>
      <div className="flex items-center gap-space-md">
        <div className="flex flex-col">
          <span className="font-label-sm text-label-sm uppercase tracking-wider text-outline">Required fields matched</span>
          <span className="font-headline-md text-headline-md text-on-surface">{fmtPercent(ds.classificationConfidence ?? 0, 0)}</span>
        </div>
        <div className="flex flex-1 flex-col rounded-lg bg-surface-container-low px-space-md py-space-sm">
          <span className="font-label-sm text-label-sm text-outline">Resulting storage</span>
          <span className="font-code-mono text-code-mono font-semibold text-primary">{isSales ? 'sales schema · 3NF fact & dimension tables' : 'generic JSONB row storage'}</span>
        </div>
      </div>
      {(ev.matchedRequired?.length ?? 0) > 0 && (
        <div>
          <span className="font-label-sm text-label-sm uppercase tracking-wider text-outline">Matched ({ev.matchedRequired!.length})</span>
          <div className="mt-1 flex flex-wrap gap-1">
            {ev.matchedRequired!.map((f) => (
              <span key={f} className="inline-flex items-center gap-1 rounded bg-secondary-fixed/30 px-1.5 py-0.5 font-code-mono text-label-sm text-on-secondary-fixed-variant" title={ev.matched?.[f] ? `Source column: ${ev.matched[f]}` : undefined}>
                <Icon name="check" className="text-[12px]" /> {f}
              </span>
            ))}
          </div>
        </div>
      )}
      {(ev.missingRequired?.length ?? 0) > 0 && (
        <div>
          <span className="font-label-sm text-label-sm uppercase tracking-wider text-outline">Missing ({ev.missingRequired!.length})</span>
          <div className="mt-1 flex flex-wrap gap-1">
            {ev.missingRequired!.map((f) => (
              <span key={f} className="inline-flex items-center gap-1 rounded bg-error-container/60 px-1.5 py-0.5 font-code-mono text-label-sm text-on-error-container">
                <Icon name="close" className="text-[12px]" /> {f}
              </span>
            ))}
          </div>
        </div>
      )}
      <p className="font-body-sm text-label-sm text-on-surface-variant">Method: {ev.method ?? 'deterministic header-synonym + type matching'}.</p>
    </section>
  );
}

/* ───────────────────────── Findings ───────────────────────── */

function FindingCard({ f }: { f: QualityResult }) {
  const meta = CHECK_META[f.checkType] ?? { label: f.checkType.replace(/_/g, ' '), icon: 'troubleshoot' };
  const sev = SEVERITY_STYLES[f.severity] ?? SEVERITY_STYLES.INFO;
  return (
    <article className="flex flex-col gap-space-md rounded-xl bg-surface-container-lowest p-space-lg shadow-sm">
      <div className="flex items-start gap-space-md">
        <div className={cx('flex h-10 w-10 shrink-0 items-center justify-center rounded-lg', sev.tile, sev.icon)}>
          <Icon name={meta.icon} className="text-headline-sm" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-space-xs">
            <h3 className="font-headline-sm text-headline-sm text-on-surface">{meta.label}</h3>
            <span className={cx('rounded-full px-2 py-0.5 font-code-mono text-label-sm font-semibold', sev.chip)}>{f.severity}</span>
          </div>
          <p className="mt-1 font-body-sm text-body-sm text-on-surface-variant">{f.message}</p>
          <div className="mt-space-sm flex flex-wrap items-center gap-space-sm rounded-lg bg-surface-container-low p-space-sm font-body-sm text-body-sm">
            {f.columnName ? (
              <span className="flex items-center gap-1">
                <span className="text-outline">Column</span>
                <code className="rounded bg-primary-fixed/20 px-1 py-0.5 font-code-mono text-code-mono text-primary">{f.columnName}</code>
              </span>
            ) : (
              <span className="text-outline">Dataset-level check</span>
            )}
            <span className="ml-auto font-code-mono text-label-sm text-on-surface">{fmtInt(f.affectedRows)} affected row{f.affectedRows === 1 ? '' : 's'}</span>
          </div>
        </div>
      </div>
    </article>
  );
}

/* ───────────────────────── Rules ───────────────────────── */

function RuleCard({
  rule,
  index,
  stats,
  onStatus,
  onDelete,
  pending,
}: {
  rule: TransformationRule;
  index: number;
  stats?: { affected: number; rejected: number };
  onStatus: (s: RuleStatus) => void;
  onDelete: () => void;
  pending: boolean;
}) {
  const accepted = rule.status === 'ACCEPTED';
  const label = RULE_LABELS[rule.ruleType] ?? rule.ruleType;
  return (
    <article className={cx('flex flex-col gap-space-sm rounded-xl bg-surface-container-lowest p-space-lg shadow-sm transition-all hover:shadow-md', rule.status === 'REJECTED' && 'opacity-70')}>
      <div className="flex flex-wrap items-center justify-between gap-space-sm">
        <div className="flex min-w-0 items-center gap-space-sm">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary-fixed/40 font-label-sm text-label-sm font-bold text-primary">{index}</span>
          <Icon name={RULE_ICONS[rule.ruleType] ?? 'transform'} className="text-body-lg text-outline" />
          <h3 className="truncate font-headline-sm text-headline-sm text-on-surface">{label}</h3>
          {rule.columnName && <code className="rounded bg-primary-fixed/20 px-1 py-0.5 font-code-mono text-code-mono text-primary">{rule.columnName}</code>}
        </div>
        <div className="flex items-center gap-space-sm">
          <label className="relative inline-flex cursor-pointer items-center">
            <input
              type="checkbox"
              className="peer sr-only"
              checked={accepted}
              disabled={pending}
              onChange={(e) => onStatus(e.target.checked ? 'ACCEPTED' : 'REJECTED')}
              aria-label={`${accepted ? 'Reject' : 'Accept'} rule ${index}: ${label}${rule.columnName ? ` on ${rule.columnName}` : ''}`}
            />
            <div className="peer h-6 w-11 rounded-full bg-surface-container-highest after:absolute after:left-[2px] after:top-[2px] after:h-5 after:w-5 after:rounded-full after:bg-white after:transition-all after:content-[''] peer-checked:bg-primary peer-checked:after:translate-x-full peer-focus-visible:ring-2 peer-focus-visible:ring-primary peer-focus-visible:ring-offset-2 peer-disabled:opacity-50" />
            <span className={cx('ml-2 font-label-sm text-label-sm font-semibold', accepted ? 'text-secondary' : rule.status === 'REJECTED' ? 'text-error' : 'text-on-surface-variant')}>
              {accepted ? 'Accepted' : rule.status === 'REJECTED' ? 'Rejected' : 'Accept'}
            </span>
          </label>
          {rule.status === 'SUGGESTED' && (
            <button type="button" disabled={pending} onClick={() => onStatus('REJECTED')} className="rounded-lg px-space-sm py-1 font-label-sm text-label-sm font-semibold text-error hover:bg-error-container/40 disabled:opacity-50">
              Reject
            </button>
          )}
          {rule.status === 'REJECTED' && (
            <button type="button" disabled={pending} onClick={() => onStatus('SUGGESTED')} className="rounded-lg px-space-sm py-1 font-label-sm text-label-sm font-semibold text-on-surface-variant hover:bg-surface-container disabled:opacity-50">
              Undo
            </button>
          )}
          {rule.origin === 'USER' && (
            <button type="button" disabled={pending} onClick={onDelete} aria-label={`Delete rule ${index}`} className="rounded-lg p-1 text-on-surface-variant hover:bg-error-container/40 hover:text-error disabled:opacity-50">
              <Icon name="delete" className="text-[18px]" />
            </button>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <StatusPill status={rule.status} />
        <span className="rounded-full bg-surface-container px-2 py-0.5 font-label-sm text-label-sm text-on-surface-variant">{rule.origin === 'USER' ? 'Added by you' : 'Rule-based suggestion'}</span>
        {rule.touchesSensitive && (
          <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 font-label-sm text-label-sm font-semibold text-amber-800" title="Touches financial or sensitive data. Not included in “Accept recommendations”; accept individually after review.">
            <Icon name="shield" className="text-[14px]" /> Sensitive — explicit acceptance required
          </span>
        )}
      </div>
      <div className="mt-space-xs grid grid-cols-1 gap-space-sm sm:grid-cols-2">
        <div className="flex flex-col rounded-lg bg-surface-container-low p-space-md">
          <span className="font-label-sm text-label-sm uppercase tracking-wider text-outline">Parameters</span>
          <span className="mt-1 break-words font-code-mono text-code-mono font-semibold text-on-surface">{paramsSummary(rule)}</span>
          <span className="mt-0.5 font-code-mono text-label-sm text-on-surface-variant">{rule.ruleType}</span>
        </div>
        <div className="flex flex-col rounded-lg bg-secondary-fixed/20 p-space-md">
          <span className="font-label-sm text-label-sm font-semibold uppercase tracking-wider text-secondary">Impact</span>
          <span className="mt-1 font-code-mono text-code-mono font-bold text-on-surface">{rule.affectedRows !== null ? `${fmtInt(rule.affectedRows)} row(s) at profiling` : 'Not estimated'}</span>
          <span className="mt-0.5 font-body-sm text-body-sm font-medium text-secondary">
            {stats ? `Preview: ${fmtInt(stats.affected)} affected${stats.rejected ? `, ${fmtInt(stats.rejected)} quarantined` : ''}` : 'Not in current preview'}
          </span>
        </div>
      </div>
      {rule.rationale && <p className="font-body-sm text-body-sm text-on-surface-variant">{rule.rationale}</p>}
    </article>
  );
}

/* ───────────────────────── Column profile ───────────────────────── */

function ColumnTable({ ds }: { ds: DatasetDetail }) {
  const isSales = ds.classification === 'beverage_sales';
  return (
    <section className="flex flex-col overflow-hidden rounded-xl bg-surface-container-lowest shadow-sm" aria-labelledby="columns-title">
      <div className="flex flex-col justify-between gap-space-md bg-surface-container-lowest p-space-lg sm:flex-row sm:items-center">
        <div>
          <h2 id="columns-title" className="font-headline-md text-headline-md text-on-surface">
            Column Profile &amp; Schema Mapping
          </h2>
          <p className="mt-0.5 font-body-sm text-body-sm text-on-surface-variant">Inferred types, semantic roles and {isSales ? 'canonical sales-model mapping' : 'column statistics'} for each workbook field.</p>
        </div>
        <div className="flex items-center gap-space-sm">
          <span className="font-label-sm text-label-sm text-outline">Target storage:</span>
          <span className="rounded bg-surface-container px-2.5 py-1 font-code-mono text-code-mono font-semibold text-primary">{isSales ? 'sales (3NF model)' : 'generic storage'}</span>
        </div>
      </div>
      <div className="w-full overflow-x-auto">
        <table className="w-full text-left">
          <thead>
            <tr className="bg-surface-container-low font-label-sm text-label-sm uppercase tracking-wider text-outline">
              <th scope="col" className="px-space-lg py-space-md">Source Column</th>
              <th scope="col" className="px-space-lg py-space-md">Detected Type</th>
              <th scope="col" className="px-space-lg py-space-md">Semantic Role</th>
              {isSales && <th scope="col" className="px-space-lg py-space-md">Canonical Field</th>}
              <th scope="col" className="px-space-lg py-space-md text-right">Nulls</th>
              <th scope="col" className="px-space-lg py-space-md text-right">Distinct</th>
              <th scope="col" className="px-space-lg py-space-md text-right">Invalid</th>
              <th scope="col" className="px-space-lg py-space-md">Sensitive</th>
              <th scope="col" className="px-space-lg py-space-md">Sample Values</th>
            </tr>
          </thead>
          <tbody className="font-body-sm text-body-sm text-on-surface">
            {ds.columns.map((c: DatasetColumn, i) => {
              const nullPct = ds.rowCount ? c.nullCount / ds.rowCount : 0;
              return (
                <tr key={c.id} className={cx('transition-colors hover:bg-surface-container-low/60', i % 2 === 1 && 'bg-surface-container-low/20')}>
                  <td className="px-space-lg py-3">
                    <span className="block font-code-mono text-code-mono font-bold text-on-surface">{c.sourceName}</span>
                    {c.normalizedName !== c.sourceName && <span className="block font-code-mono text-label-sm text-primary">{c.normalizedName}</span>}
                  </td>
                  <td className="px-space-lg py-3">
                    <span className="rounded bg-surface-container px-2 py-0.5 font-code-mono text-label-sm text-on-surface-variant">{c.inferredType}</span>
                  </td>
                  <td className="px-space-lg py-3 text-on-surface-variant">{c.semanticRole}</td>
                  {isSales && <td className="px-space-lg py-3 font-code-mono text-code-mono font-bold text-primary">{c.canonicalField ?? <span className="font-normal text-outline">—</span>}</td>}
                  <td className={cx('whitespace-nowrap px-space-lg py-3 text-right font-code-mono text-code-mono', c.nullCount ? 'text-error' : 'text-outline')}>
                    {fmtInt(c.nullCount)} <span className="text-label-sm">({fmtPercent(nullPct, 1)})</span>
                  </td>
                  <td className="px-space-lg py-3 text-right font-code-mono text-code-mono">{fmtInt(c.distinctCount)}</td>
                  <td className={cx('px-space-lg py-3 text-right font-code-mono text-code-mono', c.invalidCount ? 'font-semibold text-error' : 'text-outline')}>{fmtInt(c.invalidCount)}</td>
                  <td className="px-space-lg py-3">
                    {c.isSensitive ? (
                      <span className="inline-flex items-center gap-1 font-medium text-amber-700">
                        <Icon name="shield" className="text-body-sm" /> Yes
                      </span>
                    ) : (
                      <span className="text-outline">No</span>
                    )}
                  </td>
                  <td className="max-w-[280px] px-space-lg py-3">
                    <span className="block truncate font-code-mono text-label-sm text-on-surface-variant" title={(c.sampleValues ?? []).map(fmtCell).join(' · ')}>
                      {(c.sampleValues ?? []).slice(0, 4).map(fmtCell).join(' · ') || '—'}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/* ───────────────────────── Page ───────────────────────── */

export default function AnalysisPage() {
  const { datasetId = '' } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [previewMode, setPreviewMode] = useState<'accepted' | 'accepted_and_suggested'>('accepted_and_suggested');
  const [addOpen, setAddOpen] = useState(false);
  const [sensitiveOpen, setSensitiveOpen] = useState(false);
  const [conflictJobId, setConflictJobId] = useState<string | null>(null);
  const [pendingRule, setPendingRule] = useState<string | null>(null);

  const q = useQuery({
    queryKey: ['dataset', datasetId],
    queryFn: () => api<{ dataset: DatasetDetail }>(`/datasets/${datasetId}`).then((r) => r.dataset),
    enabled: Boolean(datasetId),
    refetchInterval: (query) => (query.state.data?.etlJobs.some((j) => ACTIVE_JOB.includes(j.status)) ? 3000 : false),
  });
  const preview = usePreview(datasetId, previewMode, 25);
  const invalidate = () => qc.invalidateQueries({ queryKey: ['dataset', datasetId] });

  const setStatus = useMutation({
    mutationFn: ({ id, status }: { id: string; status: RuleStatus }) => api(`/datasets/${datasetId}/rules/${id}`, { method: 'PATCH', body: { status } }),
    onMutate: ({ id }) => setPendingRule(id),
    onSettled: () => {
      setPendingRule(null);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const delRule = useMutation({
    mutationFn: (id: string) => api(`/datasets/${datasetId}/rules/${id}`, { method: 'DELETE' }),
    onMutate: (id) => setPendingRule(id),
    onSuccess: () => toast.success('Rule deleted'),
    onSettled: () => {
      setPendingRule(null);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const acceptAll = useMutation({
    mutationFn: (includeSensitive: boolean) => api<{ accepted: number }>(`/datasets/${datasetId}/rules/accept-all`, { body: { includeSensitive } }),
    onSuccess: (r, includeSensitive) => {
      toast.success(`Accepted ${r.accepted} rule${r.accepted === 1 ? '' : 's'}${includeSensitive ? ' (including sensitive)' : ''}`);
      setSensitiveOpen(false);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const restore = useMutation({
    mutationFn: async (rules: TransformationRule[]) => {
      await Promise.all(rules.map((r) => api(`/datasets/${datasetId}/rules/${r.id}`, { method: 'PATCH', body: { status: 'SUGGESTED' } })));
      return rules.length;
    },
    onSuccess: (n) => toast.info(`${n} rule${n === 1 ? '' : 's'} reset to suggested`),
    onSettled: invalidate,
    onError: (e) => toast.error(errorMessage(e)),
  });
  const startEtl = useMutation({
    mutationFn: () => api<{ job: { id: string } }>(`/datasets/${datasetId}/etl`, { body: {} }),
    onSuccess: (r) => {
      toast.success('ETL job queued');
      qc.invalidateQueries({ queryKey: ['dataset', datasetId] });
      nav(`/app/etl/${r.job.id}`);
    },
    onError: (e) => {
      const jobId = e instanceof ApiError && e.status === 409 ? (e.details as { jobId?: string } | undefined)?.jobId : undefined;
      if (jobId) {
        setConflictJobId(jobId);
        toast.info('An ETL job is already active for this dataset');
        invalidate();
      } else toast.error(errorMessage(e));
    },
  });

  const ds = q.data;
  const fileName = ds?.file.originalName;

  if (q.isLoading)
    return (
      <UserShell breadcrumb="Analysis & Validation">
        <PageLoader label="Loading profiling results…" />
      </UserShell>
    );
  if (q.isError || !ds)
    return (
      <UserShell breadcrumb="Analysis & Validation">
        <div className="p-space-xl">
          <ErrorState error={q.error ?? new Error('Dataset not found')} onRetry={() => q.refetch()} title="Could not load the dataset analysis" />
          <div className="mt-space-md flex justify-center">
            <Link to="/app/datasets" className="font-body-sm text-body-sm font-semibold text-primary hover:underline">
              Back to My Datasets
            </Link>
          </div>
        </div>
      </UserShell>
    );

  const rules = ds.transformationRules;
  const suggested = rules.filter((r) => r.status === 'SUGGESTED');
  const suggestedSafe = suggested.filter((r) => !r.touchesSensitive);
  const suggestedSensitive = suggested.filter((r) => r.touchesSensitive);
  const accepted = rules.filter((r) => r.status === 'ACCEPTED');
  const restorable = rules.filter((r) => r.origin !== 'USER' && r.status !== 'SUGGESTED');
  const activeJob = ds.etlJobs.find((j) => ACTIVE_JOB.includes(j.status));
  // A 409 conflict job that is not (yet) in the dataset's recent job list is still treated as active.
  const activeJobId = activeJob?.id ?? (conflictJobId && !ds.etlJobs.some((j) => j.id === conflictJobId) ? conflictJobId : null);
  const lastJob = ds.etlJobs[0];
  const ruleStats = preview.data?.ruleStats ?? {};
  const findings = ds.qualityResults;
  const isSales = ds.classification === 'beverage_sales';

  return (
    <UserShell breadcrumb="Analysis & Validation">
      <div className="flex w-full flex-col">
        {/* Header */}
        <div className="w-full bg-surface-container-low px-space-xl py-space-lg shadow-sm">
          <div className="flex flex-col justify-between gap-space-md md:flex-row md:items-center">
            <div className="flex min-w-0 flex-col gap-1">
              <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-space-xs font-label-sm text-label-sm text-outline">
                <Link to="/app/upload" className="transition-colors hover:text-primary">
                  Upload Data
                </Link>
                <Icon name="chevron_right" className="text-body-sm" />
                <span className="truncate font-code-mono font-medium text-on-surface-variant">{fileName}</span>
                <Icon name="chevron_right" className="text-body-sm" />
                <span className="font-semibold text-primary" aria-current="page">
                  Analysis &amp; Validation
                </span>
              </nav>
              <div className="mt-1 flex items-center gap-space-sm">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary-container text-on-primary shadow-sm">
                  <Icon name="fact_check" filled className="text-headline-sm" />
                </span>
                <div>
                  <h1 className="font-headline-lg text-headline-lg text-on-surface">Automated Data Profiling &amp; Quality Validation</h1>
                  <p className="mt-0.5 font-body-sm text-body-sm text-on-surface-variant">
                    {ds.profileSummary ? (
                      <>
                        Profiling completed in <span className="font-code-mono font-semibold text-primary">{fmtDuration(ds.profileSummary.durationMs)}</span>.{' '}
                      </>
                    ) : null}
                    Review data quality findings and rule-based transformation recommendations before PostgreSQL ingestion.
                  </p>
                </div>
              </div>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-space-sm">
              <div className="flex items-center gap-1.5 rounded-lg bg-surface-container-lowest px-space-md py-1.5 shadow-sm" title={ds.profileSummary?.engine}>
                <span className="h-2 w-2 rounded-full bg-secondary" />
                <span className="font-code-mono text-code-mono font-medium text-on-surface">Engine: {(ds.profileSummary?.engine ?? 'deterministic profiler').split(' (')[0]}</span>
              </div>
              <StatusPill status={ds.status} />
              <Button
                variant="secondary"
                icon="download"
                onClick={() =>
                  downloadJson(`${ds.name.replace(/[^\w.-]+/g, '_')}_profile.json`, {
                    dataset: { id: ds.id, name: ds.name, file: ds.file.originalName, sheet: ds.sheetName, rows: ds.rowCount, columns: ds.columnCount },
                    profileSummary: ds.profileSummary,
                    classification: { type: ds.classification, confidence: ds.classificationConfidence, evidence: ds.classificationEvidence },
                    columns: ds.columns,
                    findings: ds.qualityResults,
                    rules: ds.transformationRules,
                  })
                }
              >
                Export Profile
              </Button>
            </div>
          </div>
        </div>

        <div className="flex flex-col gap-space-xl p-space-xl">
          {activeJobId && (
            <div role="status" className="flex flex-wrap items-center justify-between gap-space-sm rounded-xl bg-primary-fixed/40 px-space-lg py-space-md">
              <span className="flex items-center gap-space-sm font-body-sm text-body-sm text-on-primary-fixed-variant">
                <Icon name="sync" className="animate-spin text-[18px]" /> An ETL job is currently running for this dataset ({activeJob ? `${activeJob.progress}%` : 'active'}). Rule changes will apply to the next run.
              </span>
              <Link to={`/app/etl/${activeJobId}`} className="font-body-sm text-body-sm font-semibold text-primary hover:underline">
                View running job →
              </Link>
            </div>
          )}
          {!activeJobId && lastJob && (
            <div className="flex flex-wrap items-center justify-between gap-space-sm rounded-xl bg-surface-container-low px-space-lg py-space-sm font-body-sm text-body-sm text-on-surface-variant">
              <span className="flex items-center gap-space-sm">
                Last ETL run: <StatusPill status={lastJob.status} /> {lastJob.status === 'SUCCEEDED' && `${fmtInt(lastJob.rowsLoaded)} rows loaded, ${fmtInt(lastJob.rowsRejected)} quarantined`}
              </span>
              <span className="flex items-center gap-space-md">
                <Link to={`/app/etl/${lastJob.id}`} className="font-semibold text-primary hover:underline">
                  View job
                </Link>
                {lastJob.dashboardId && (
                  <Link to={`/app/dashboards/${lastJob.dashboardId}`} className="font-semibold text-primary hover:underline">
                    Open dashboard
                  </Link>
                )}
              </span>
            </div>
          )}

          <SummaryCards ds={ds} />

          <div className="grid grid-cols-1 items-start gap-space-lg lg:grid-cols-12">
            <ScoreBreakdown ds={ds} />
            <ClassificationCard ds={ds} />
          </div>

          <div className="grid grid-cols-1 items-start gap-space-lg lg:grid-cols-12">
            {/* Findings */}
            <div className="flex flex-col gap-space-md lg:col-span-6">
              <div className="flex items-center justify-between px-space-xs">
                <div className="flex items-center gap-space-sm">
                  <Icon name="troubleshoot" className="text-headline-sm text-primary" />
                  <h2 className="font-headline-md text-headline-md text-on-surface">Data Quality Findings</h2>
                </div>
                <span className="rounded-full bg-surface-container px-2.5 py-1 font-label-sm text-label-sm font-medium text-on-surface-variant">
                  {findings.length} finding{findings.length === 1 ? '' : 's'}
                </span>
              </div>
              {findings.length === 0 ? (
                <div className="rounded-xl bg-surface-container-lowest shadow-sm">
                  <EmptyState icon="verified" title="No quality issues found" description="Every automated check passed for this sheet." />
                </div>
              ) : (
                findings.map((f) => <FindingCard key={f.id} f={f} />)
              )}
            </div>

            {/* Recommendations */}
            <div className="flex flex-col gap-space-md lg:col-span-6">
              <div className="flex flex-wrap items-center justify-between gap-space-sm px-space-xs">
                <div className="flex items-center gap-space-sm">
                  <Icon name="transform" className="text-headline-sm text-secondary" />
                  <h2 className="font-headline-md text-headline-md text-on-surface">Rule-based Recommendations</h2>
                </div>
                <div className="flex items-center gap-space-md">
                  <button
                    type="button"
                    className="cursor-pointer font-label-sm text-label-sm font-semibold text-primary hover:underline disabled:cursor-not-allowed disabled:text-outline disabled:no-underline"
                    disabled={suggestedSafe.length === 0 || acceptAll.isPending}
                    onClick={() => acceptAll.mutate(false)}
                    title={suggestedSafe.length === 0 ? 'No non-sensitive suggestions are pending' : 'Accepts all pending suggestions that do not touch sensitive or financial data'}
                  >
                    Accept recommendations{suggestedSafe.length ? ` (${suggestedSafe.length})` : ''}
                  </button>
                  {suggestedSensitive.length > 0 && (
                    <button type="button" className="font-label-sm text-label-sm font-semibold text-amber-700 hover:underline" onClick={() => setSensitiveOpen(true)}>
                      Include sensitive ({suggestedSensitive.length})…
                    </button>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap gap-space-xs px-space-xs font-label-sm text-label-sm">
                <span className="rounded-full bg-secondary-fixed/40 px-2 py-0.5 text-on-secondary-fixed-variant">{accepted.length} accepted</span>
                <span className="rounded-full bg-surface-container-high px-2 py-0.5 text-on-surface-variant">{suggested.length} pending review</span>
                <span className="rounded-full bg-error-container/60 px-2 py-0.5 text-on-error-container">{rules.length - accepted.length - suggested.length} rejected</span>
              </div>
              {rules.length === 0 ? (
                <div className="rounded-xl bg-surface-container-lowest shadow-sm">
                  <EmptyState icon="rule" title="No recommendations" description="The profiler found nothing that needs transforming. You can still add your own rules." />
                </div>
              ) : (
                rules.map((r, i) => (
                  <RuleCard
                    key={r.id}
                    rule={r}
                    index={i + 1}
                    stats={ruleStats[r.id]}
                    pending={pendingRule === r.id || restore.isPending || acceptAll.isPending}
                    onStatus={(status) => setStatus.mutate({ id: r.id, status })}
                    onDelete={() => delRule.mutate(r.id)}
                  />
                ))
              )}
              <button
                type="button"
                onClick={() => setAddOpen(true)}
                className="flex items-center justify-center gap-space-sm rounded-xl border-2 border-dashed border-outline-variant/60 p-space-md font-body-sm text-body-sm font-semibold text-primary transition-colors hover:bg-surface-container-low"
              >
                <Icon name="add" /> Add rule
              </button>
            </div>
          </div>

          <ColumnTable ds={ds} />

          <PreviewPanel rules={rules} mode={previewMode} setMode={setPreviewMode} preview={preview} />

          {/* Sticky action bar */}
          <div className="sticky bottom-4 z-30 flex w-full flex-col items-center justify-between gap-space-md rounded-2xl bg-surface-container-lowest/95 p-space-md shadow-xl backdrop-blur-xl sm:flex-row">
            <div className="flex w-full flex-wrap items-center gap-space-md sm:w-auto">
              <button
                type="button"
                disabled={restorable.length === 0 || restore.isPending}
                onClick={() => restore.mutate(restorable)}
                title={restorable.length === 0 ? 'All system suggestions are already in their original state' : 'Reset accepted/rejected system suggestions back to “suggested”'}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-surface-container px-space-md py-2.5 font-body-md text-body-md font-semibold text-on-surface shadow-sm transition-colors hover:bg-surface-container-high disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
              >
                <Icon name={restore.isPending ? 'progress_activity' : 'restart_alt'} className={cx('text-body-md', restore.isPending && 'animate-spin')} />
                <span>Restore Original Defaults</span>
              </button>
              <button
                type="button"
                onClick={() => setAddOpen(true)}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-surface-container-lowest px-space-md py-2.5 font-body-md text-body-md font-semibold text-on-surface shadow-sm transition-colors hover:bg-surface-container-low sm:w-auto"
              >
                <Icon name="tune" className="text-body-md" />
                <span>Customize Rules</span>
              </button>
            </div>
            <div className="flex w-full items-center justify-end gap-space-md sm:w-auto">
              <div className="hidden flex-col text-right md:flex">
                <span className="font-label-sm text-label-sm text-outline">
                  {accepted.length} accepted rule{accepted.length === 1 ? '' : 's'} will be applied{suggested.length ? ` · ${suggested.length} pending ignored` : ''}
                </span>
                <span className="font-code-mono text-code-mono font-bold text-secondary">PostgreSQL · {isSales ? 'sales 3NF model' : 'generic storage'}</span>
              </div>
              {activeJobId ? (
                <Link
                  to={`/app/etl/${activeJobId}`}
                  className="flex w-full items-center justify-center gap-space-sm rounded-lg bg-primary-container px-space-xl py-3 font-body-md text-body-md font-bold text-on-primary shadow-md sm:w-auto"
                >
                  <Icon name="sync" className="animate-spin text-body-lg" />
                  <span>ETL running — view progress</span>
                </Link>
              ) : (
                <button
                  type="button"
                  disabled={startEtl.isPending || ds.status === 'DRAFT'}
                  onClick={() => startEtl.mutate()}
                  title={ds.status === 'DRAFT' ? 'Dataset must be profiled first' : undefined}
                  className="group flex w-full cursor-pointer items-center justify-center gap-space-sm rounded-lg bg-primary px-space-xl py-3 font-body-md text-body-md font-bold text-on-primary shadow-md transition-all hover:bg-primary-container hover:shadow-lg disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
                >
                  <Icon name={startEtl.isPending ? 'sync' : 'play_circle'} filled className={cx('text-headline-sm', startEtl.isPending && 'animate-spin')} />
                  <span>{startEtl.isPending ? 'Starting ETL pipeline…' : 'Start Automatic ETL'}</span>
                  <Icon name="arrow_forward" className="text-body-lg transition-transform group-hover:translate-x-1" />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      <AddRuleModal open={addOpen} onClose={() => setAddOpen(false)} datasetId={datasetId} columns={ds.columns} />

      <Modal
        open={sensitiveOpen}
        onClose={() => setSensitiveOpen(false)}
        title="Accept sensitive rules?"
        footer={
          <>
            <Button variant="ghost" onClick={() => setSensitiveOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" icon="shield" loading={acceptAll.isPending} onClick={() => acceptAll.mutate(true)}>
              Accept all, including sensitive
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-space-sm font-body-sm text-body-sm text-on-surface-variant">
          <p>
            These {suggestedSensitive.length} pending rule{suggestedSensitive.length === 1 ? '' : 's'} change financial or sensitive fields (or remove rows). They are never applied silently. Confirm only if you have reviewed
            each one — you can also accept them individually with their toggles.
          </p>
          <ul className="flex flex-col gap-1 rounded-lg bg-amber-50 p-space-md">
            {suggestedSensitive.map((r) => (
              <li key={r.id} className="flex flex-col">
                <span className="font-semibold text-on-surface">
                  {RULE_LABELS[r.ruleType] ?? r.ruleType}
                  {r.columnName ? ` · ${r.columnName}` : ''}
                </span>
                <span className="font-code-mono text-label-sm">{paramsSummary(r)}</span>
              </li>
            ))}
          </ul>
          <p>All other pending suggestions will be accepted as well.</p>
        </div>
      </Modal>
    </UserShell>
  );
}
