export interface JobStep {
  id?: string;
  stage: string;
  position?: number;
  status: string;
  rowsIn?: number | null;
  rowsOut?: number | null;
  message?: string | null;
  metrics?: unknown;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface AppliedRule {
  id: string;
  ruleType: string;
  columnName: string | null;
  params: Record<string, unknown> | null;
}

export interface JobCore {
  id: string;
  datasetId: string;
  status: string;
  currentStage: string | null;
  progress: number | null;
  attempt: number;
  retryOfId: string | null;
  cancelRequested: boolean;
  rowsTotal: number | null;
  rowsProcessed: number | null;
  rowsLoaded: number | null;
  rowsRejected: number | null;
  errorMessage: string | null;
  dashboardId: string | null;
  workerId: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  owner: { id: string; name: string; email: string } | null;
}

export interface JobListItem extends JobCore {
  dataset: { id: string; name: string; classification: string | null; storageKind: string | null; file: { originalName: string } | null } | null;
  steps: JobStep[];
}

export interface JobDetail {
  job: JobCore & {
    steps: JobStep[];
    dataset: {
      id: string;
      name: string;
      sheetName: string | null;
      classification: string | null;
      storageKind: string | null;
      rowCount: number | null;
      columnCount: number | null;
      qualityScore: number | null;
      status: string;
      file: { id: string; originalName: string; sizeBytes: number | string; extension: string } | null;
    } | null;
    version: { id: string; version: number; status: string; sourceRowCount: number | null; loadedRowCount: number | null; rejectedRowCount: number | null; appliedRules: AppliedRule[] | null } | null;
    pipeline: { key: string; name: string } | null;
  };
  history: { id: string; status: string; attempt: number; createdAt: string; finishedAt: string | null; rowsLoaded: number | null; rowsRejected: number | null }[];
}

export interface LogItem {
  id: number | string;
  jobId: string;
  stage: string | null;
  level: string;
  message: string;
  context: unknown;
  createdAt: string;
  job?: { id: string; dataset: { name: string } | null } | null;
}

export interface RejectedRow {
  id: number;
  rowNumber: number;
  stage: string;
  reason: string;
  rawData: Record<string, unknown> | null;
  createdAt: string;
}

export interface PipelineStats {
  definition: { key: string; name: string; description: string | null; version: number; stages: { key: string; label: string; position: number }[] } | null;
  stages: { stage: string; label: string; position: number; counts: Record<string, number>; avgMs: number | null; rowsOut: number }[];
  queue: Record<string, number> | null;
  rejectedByStage: { stage: string; _count: number }[];
}

export const STAGES = [
  { key: 'UPLOAD', label: 'Upload', icon: 'cloud_upload', detail: 'File verification' },
  { key: 'EXTRACT', label: 'Extract', icon: 'table_view', detail: 'Parse to staging' },
  { key: 'PROFILE', label: 'Profile & Validate', icon: 'fact_check', detail: 'Automated profiling' },
  { key: 'TRANSFORM', label: 'Transform', icon: 'auto_fix_high', detail: 'Rule-based cleansing' },
  { key: 'LOAD', label: 'PostgreSQL Load', icon: 'database', detail: 'Transactional commit' },
  { key: 'DASHBOARD', label: 'Dashboard', icon: 'dashboard', detail: 'BI generation' },
] as const;

export const stageLabel = (k: string | null | undefined) => STAGES.find((s) => s.key === k)?.label ?? k ?? '—';

export const ACTIVE = ['QUEUED', 'RUNNING'];
