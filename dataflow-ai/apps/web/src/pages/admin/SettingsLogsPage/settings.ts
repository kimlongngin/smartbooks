export interface SettingsResponse {
  items: { key: string; value: unknown; description: string | null; updatedAt: string; updatedById?: string | null }[];
  environment: {
    nodeEnv: string;
    maxUploadMbHardLimit: number;
    maxSheetRows: number;
    queueName: string;
    sessionTtlHours: number;
    cookieSecure: boolean;
    allowedOrigins: string[];
    aiProvider: string;
    migrationSandboxConfigured: boolean;
    readerRoleConfigured: boolean;
  };
  note: string;
}

export interface SettingDef {
  key: string;
  label: string;
  kind: 'number' | 'boolean' | 'text';
  unit?: string;
  min?: number;
  max?: number;
  help: string;
}

/** Editable keys — mirrors SETTING_SCHEMAS in apps/api/src/routes/admin/core.ts. */
export const SETTING_DEFS: SettingDef[] = [
  { key: 'company.name', label: 'Company Name', kind: 'text', max: 80, help: 'Shown in the navigation, sign-in page and on exported reports (PDF, Excel, file names).' },
  { key: 'uploads.max_file_mb', label: 'Maximum Upload Size', kind: 'number', unit: 'MB', min: 1, help: 'Maximum upload size in MB (cannot exceed the MAX_UPLOAD_MB hard limit).' },
  { key: 'auth.allow_registration', label: 'Allow Self-Service Registration', kind: 'boolean', help: 'Allow new USER accounts to register themselves.' },
  {
    key: 'privacy.ai_outside_cambodia',
    label: 'Customer chats use an AI provider outside Cambodia',
    kind: 'boolean',
    help: 'Turn on before AI replies use a provider outside Cambodia. Customers must then agree before the AI reads their messages: web chat visitors tick "I agree"; Telegram and Facebook customers get a one-time notice and reply OK. Until then staff answer by hand.',
  },
  { key: 'etl.max_attempts', label: 'Automatic ETL Attempts', kind: 'number', unit: 'tries', min: 1, max: 5, help: 'Automatic BullMQ attempts per ETL job (manual retry is always available).' },
  { key: 'etl.quarantine_retention_days', label: 'Quarantined Rows Retention', kind: 'number', unit: 'days', min: 1, max: 3650, help: 'How long quarantined rows are retained.' },
  { key: 'dashboards.auto_publish', label: 'Auto-Publish Generated Dashboards', kind: 'boolean', help: 'Publish auto-generated dashboards immediately after a successful ETL commit.' },
];

export function validateSetting(def: SettingDef, v: string | boolean, hardLimit: number): string | null {
  if (def.kind === 'boolean') return null;
  if (def.kind === 'text') {
    const t = String(v).trim();
    if (!t) return 'A value is required';
    return t.length > (def.max ?? 80) ? `At most ${def.max ?? 80} characters` : null;
  }
  const s = String(v).trim();
  if (s === '') return 'A value is required';
  if (!/^-?\d+$/.test(s)) return 'Must be a whole number';
  const n = Number(s);
  const max = def.key === 'uploads.max_file_mb' ? hardLimit : def.max ?? Infinity;
  if (def.min !== undefined && n < def.min) return `Must be at least ${def.min}`;
  if (n > max) return def.key === 'uploads.max_file_mb' ? `Cannot exceed the environment hard limit of ${max} MB` : `Must be at most ${max}`;
  return null;
}
