// Response shapes for GET /api/v1/datasets/:id and /preview (see apps/api/src/routes/datasets.ts).

export type Severity = 'INFO' | 'WARNING' | 'ERROR';
export type RuleStatus = 'SUGGESTED' | 'ACCEPTED' | 'REJECTED';

export interface DatasetColumn {
  id: string;
  position: number;
  sourceName: string;
  normalizedName: string;
  inferredType: string;
  semanticRole: string;
  canonicalField: string | null;
  isSensitive: boolean;
  nullCount: number;
  distinctCount: number;
  invalidCount: number;
  stats: Record<string, unknown>;
  sampleValues: unknown[];
}

export interface QualityResult {
  id: string;
  checkType: string;
  severity: Severity;
  columnName: string | null;
  affectedRows: number;
  message: string;
  details: Record<string, unknown>;
}

export interface TransformationRule {
  id: string;
  ruleType: string;
  columnName: string | null;
  params: Record<string, unknown>;
  origin: 'SYSTEM_SUGGESTED' | 'USER' | string;
  status: RuleStatus;
  orderIndex: number;
  touchesSensitive: boolean;
  rationale: string | null;
  affectedRows: number | null;
}

export interface DatasetJob {
  id: string;
  status: string;
  progress: number;
  currentStage: string | null;
  createdAt: string;
  finishedAt: string | null;
  rowsLoaded: number;
  rowsRejected: number;
  dashboardId: string | null;
}

export interface ProfileSummary {
  engine?: string;
  metrics: { completeness: number; validity: number; uniqueness: number; consistency: number; score: number; formula: string };
  duplicateRowCount: number;
  potentialKeys: string[];
  crossField: { checkedRows: number; totalMismatch: number; marginMismatch: number; negativeValues: number };
  durationMs: number;
}

export interface ClassificationEvidence {
  method?: string;
  matched?: Record<string, string>;
  matchedRequired?: string[];
  missingRequired?: string[];
}

export interface DatasetDetail {
  id: string;
  name: string;
  sheetName: string;
  headerRow: number;
  status: string;
  classification: 'beverage_sales' | 'generic' | string | null;
  classificationConfidence: number | null;
  classificationEvidence: ClassificationEvidence | null;
  storageKind: string | null;
  rowCount: number;
  columnCount: number;
  qualityScore: number | null;
  profileSummary: ProfileSummary | null;
  createdAt: string;
  file: { id: string; originalName: string; extension: string; sizeBytes: number; createdAt: string };
  owner: { id: string; name: string; email: string };
  columns: DatasetColumn[];
  qualityResults: QualityResult[];
  transformationRules: TransformationRule[];
  etlJobs: DatasetJob[];
  dashboards: { id: string; title: string; status: string }[];
}

export type Cell = string | number | boolean | null;

export interface PreviewResponse {
  columns: { name: string; sourceName: string; type: string }[];
  outputColumns: { name: string; from: string | null; type: string; canonicalField: string | null }[];
  rows: { rowNumber: number; before: Record<string, Cell>; after: Record<string, Cell> | null; rejectedReason: string | null }[];
  totals: { input: number; output: number; rejected: number; flagged: number; sampled: boolean };
  ruleStats: Record<string, { affected: number; rejected: number }>;
  rejectedSample: { rowNumber: number; reason: string }[];
}

export const RULE_LABELS: Record<string, string> = {
  TRIM: 'Trim Whitespace',
  RENAME: 'Rename Column',
  CAST: 'Type Cast',
  DATE_STANDARDIZE: 'Date Standardization',
  NULL_HANDLING: 'Missing Value Handling',
  DEDUPLICATE: 'Record Deduplication',
  CATEGORICAL_NORMALIZE: 'Category Normalization',
  VALIDATE: 'Validation Check',
  DERIVED: 'Derived Column',
};

export const RULE_ICONS: Record<string, string> = {
  TRIM: 'format_clear',
  RENAME: 'drive_file_rename_outline',
  CAST: 'swap_horiz',
  DATE_STANDARDIZE: 'calendar_month',
  NULL_HANDLING: 'hourglass_empty',
  DEDUPLICATE: 'content_copy',
  CATEGORICAL_NORMALIZE: 'text_fields',
  VALIDATE: 'rule',
  DERIVED: 'functions',
};

export const CHECK_META: Record<string, { label: string; icon: string }> = {
  missing_values: { label: 'Missing Values Detected', icon: 'hourglass_empty' },
  invalid_values: { label: 'Invalid Values', icon: 'error' },
  invalid_dates: { label: 'Invalid Dates', icon: 'event_busy' },
  numeric_inconsistency: { label: 'Numbers Stored as Text', icon: 'attach_money' },
  date_format: { label: 'Mixed Date Formats', icon: 'calendar_month' },
  whitespace: { label: 'Leading / Trailing Whitespace', icon: 'format_clear' },
  case_variants: { label: 'Inconsistent Capitalization', icon: 'text_fields' },
  negative_values: { label: 'Negative Values', icon: 'trending_down' },
  duplicates: { label: 'Duplicate Row Detection', icon: 'content_copy' },
  cross_field_total: { label: 'Total ≠ Price × Units', icon: 'calculate' },
  cross_field_margin: { label: 'Margin Inconsistency', icon: 'percent' },
  potential_keys: { label: 'Potential Unique Keys', icon: 'vpn_key' },
  classification: { label: 'Dataset Classification', icon: 'category' },
};

export const SEVERITY_STYLES: Record<Severity, { chip: string; icon: string; tile: string }> = {
  ERROR: { chip: 'bg-error-container text-on-error-container', icon: 'text-error', tile: 'bg-error-container/50' },
  WARNING: { chip: 'bg-amber-100 text-amber-800', icon: 'text-amber-700', tile: 'bg-amber-50' },
  INFO: { chip: 'bg-primary-fixed text-on-primary-fixed-variant', icon: 'text-primary', tile: 'bg-surface-container-high' },
};

export function fmtCell(v: unknown): string {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'string') return v === '' ? '""' : v;
  return String(v);
}

/** Human-readable summary of rule params. */
export function paramsSummary(rule: { ruleType: string; params: Record<string, unknown> }): string {
  const p = rule.params ?? {};
  switch (rule.ruleType) {
    case 'TRIM':
      return 'Strip leading/trailing spaces';
    case 'RENAME':
      return `→ ${String(p.to ?? '')}`;
    case 'CAST':
      return `Cast to ${String(p.to ?? '')}`;
    case 'DATE_STANDARDIZE':
      return `ISO-8601 (input: ${String(p.inputFormat ?? 'auto')})`;
    case 'NULL_HANDLING':
      return p.strategy === 'fill_value'
        ? `Fill missing with "${String(p.fillValue ?? '')}"`
        : p.strategy === 'reject_row'
          ? 'Quarantine rows with missing value'
          : 'Set null-like tokens to NULL';
    case 'DEDUPLICATE':
      return `Key (${((p.keyColumns as string[]) ?? []).join(', ')}), keep ${String(p.keep ?? 'first')}`;
    case 'CATEGORICAL_NORMALIZE':
      return p.mode === 'map' ? `Map ${Object.keys((p.mapping as object) ?? {}).length} value(s)` : `Normalize to ${String(p.mode ?? '').replace('_', ' ')}`;
    case 'VALIDATE':
      return `${String(p.check ?? '').replace(/_/g, ' ')} → ${p.action === 'flag' ? 'flag' : 'quarantine'}${p.tolerance !== undefined ? ` (tol ${String(p.tolerance)})` : ''}`;
    case 'DERIVED':
      return `${String(p.name ?? '')} = ${String(p.expression ?? '')}(${String(p.left ?? '')}, ${String(p.right ?? '')})`;
    default:
      return JSON.stringify(p);
  }
}

export const ACTIVE_JOB = ['QUEUED', 'RUNNING'];
