export interface WorkerBeat {
  workerId: string;
  host: string;
  pid: number;
  startedAt: string;
  concurrency: number;
  active: number;
  processed: number;
  failed: number;
  lastBeat: string;
  queue: string;
}

export interface HealthInfo {
  db: { ok: boolean; latencyMs: number | null; version?: string; error?: string };
  redis: { ok: boolean; latencyMs: number | null; error?: string };
  workers: WorkerBeat[];
  queue: Record<string, number> | null;
  checkedAt: string;
}

export interface AuditEntry {
  id: number;
  actorId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  details: unknown;
  ip: string | null;
  createdAt: string;
  actor: { name: string; email: string } | null;
}

export interface FailedJob {
  id: string;
  status: string;
  currentStage: string | null;
  errorMessage: string | null;
  attempt: number;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  rowsTotal: number | null;
  dataset: { id: string; name: string; file: { originalName: string } | null } | null;
  owner: { name: string; email: string } | null;
}

export interface ErrorLog {
  id: number | string;
  jobId: string;
  stage: string | null;
  level: string;
  message: string;
  createdAt: string;
  job: { id: string; dataset: { name: string } | null } | null;
}

export interface HourlyRow {
  hour: string;
  jobs: number;
  failed: number;
  rows: number;
  avg_s: number | null;
}

export interface CompanyUsageRow {
  id: string;
  name: string;
  status: 'ACTIVE' | 'SUSPENDED' | 'ARCHIVED';
  industry: string | null;
  country: string | null;
  created_at: string;
  members: number;
  datasets: number;
  dashboards: number;
  etl_jobs: number;
  storage_bytes: number;
}

export interface Overview {
  health: HealthInfo;
  users: { total: number; active: number; inactive: number; admins: number; newLast7d: number };
  companies?: {
    total: number;
    active: number;
    suspended: number;
    archived: number;
    newLast7d: number;
    activeMemberships: number;
    usage: CompanyUsageRow[];
  };
  datasets: Record<string, number>;
  dashboards: Record<string, number>;
  jobs24h: Record<string, number>;
  rowsLoadedTotal: number;
  rowsRejectedTotal: number;
  rejectedRows24h: number;
  hourly: HourlyRow[];
  recentErrors: ErrorLog[];
  failedJobs: FailedJob[];
  recentAudit: AuditEntry[];
  templateUsage: { templateId: string | null; name: string; count: number }[];
}

export const STAGE_LABELS: Record<string, string> = {
  UPLOAD: 'File Upload',
  EXTRACT: 'Extract',
  PROFILE: 'Profile & Validate',
  TRANSFORM: 'Transform',
  LOAD: 'PostgreSQL Load',
  DASHBOARD: 'Dashboard',
};

export const sumValues = (r: Record<string, number> | null | undefined) => Object.values(r ?? {}).reduce((a, b) => a + (Number(b) || 0), 0);

export function downloadText(filename: string, text: string, mime = 'text/plain') {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function toCsv(rows: (string | number | null | undefined)[][]) {
  return rows
    .map((r) =>
      r
        .map((c) => {
          const s = c === null || c === undefined ? '' : String(c);
          return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        })
        .join(','),
    )
    .join('\r\n');
}

export const shortId = (id: string | null | undefined) => (id ? id.slice(0, 8) : '—');
