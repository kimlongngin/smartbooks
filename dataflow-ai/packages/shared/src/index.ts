import { z } from 'zod';

// ───────── Roles ─────────
export const ROLES = ['USER', 'ADMIN'] as const;
export type RoleName = (typeof ROLES)[number];

// ───────── Multi-Company Tenancy ─────────
export const COMPANY_ROLES = ['OWNER', 'ADMIN', 'MEMBER', 'VIEWER'] as const;
export type CompanyRole = (typeof COMPANY_ROLES)[number];

export const COMPANY_ROLE_RANK: Record<CompanyRole, number> = {
  OWNER: 4,
  ADMIN: 3,
  MEMBER: 2,
  VIEWER: 1,
};

export function hasCompanyRole(actual: CompanyRole | null | undefined, required: CompanyRole): boolean {
  if (!actual) return false;
  return COMPANY_ROLE_RANK[actual] >= COMPANY_ROLE_RANK[required];
}

export const COMPANY_STATUSES = ['ACTIVE', 'SUSPENDED', 'ARCHIVED'] as const;
export type CompanyStatus = (typeof COMPANY_STATUSES)[number];

export const MEMBERSHIP_STATUSES = ['ACTIVE', 'SUSPENDED', 'REMOVED'] as const;
export type MembershipStatus = (typeof MEMBERSHIP_STATUSES)[number];

export const COMPANY_INDUSTRIES = [
  'Retail & E-Commerce',
  'Trading & Distribution',
  'Food & Beverage',
  'Manufacturing',
  'Education & Academy',
  'Financial Services',
  'Healthcare',
  'Hospitality & Tourism',
  'Logistics & Supply Chain',
  'Technology & SaaS',
  'Professional Services',
  'Real Estate & Construction',
  'Agriculture',
  'Other',
] as const;

export const COMPANY_TYPES = [
  'Sole Proprietorship',
  'Partnership',
  'Private Limited (LLC / Co., Ltd.)',
  'Public Corporation',
  'Non-Profit / NGO',
  'Government / Public Sector',
  'Branch / Subsidiary',
  'Other',
] as const;

export const SUPPORTED_CURRENCIES = [
  { code: 'USD', label: 'USD ($) — US Dollar' },
  { code: 'KHR', label: 'KHR (៛) — Cambodian Riel' },
  { code: 'EUR', label: 'EUR (€) — Euro' },
  { code: 'GBP', label: 'GBP (£) — British Pound' },
  { code: 'SGD', label: 'SGD (S$) — Singapore Dollar' },
  { code: 'THB', label: 'THB (฿) — Thai Baht' },
  { code: 'VND', label: 'VND (₫) — Vietnamese Dong' },
  { code: 'JPY', label: 'JPY (¥) — Japanese Yen' },
  { code: 'AUD', label: 'AUD (A$) — Australian Dollar' },
] as const;

export const SUPPORTED_TIMEZONES = [
  'Asia/Phnom_Penh',
  'Asia/Bangkok',
  'Asia/Singapore',
  'Asia/Ho_Chi_Minh',
  'Asia/Tokyo',
  'UTC',
  'Europe/London',
  'America/New_York',
  'America/Los_Angeles',
  'Australia/Sydney',
] as const;

export const DATE_FORMATS = ['YYYY-MM-DD', 'DD/MM/YYYY', 'MM/DD/YYYY', 'DD-MMM-YYYY'] as const;
export const NUMBER_FORMATS = ['en-US', 'de-DE', 'fr-FR', 'km-KH'] as const;
export const PREFERRED_LANGUAGES = [
  { code: 'en', label: 'English' },
  { code: 'km', label: 'Khmer (ភាសាខ្មែរ)' },
] as const;

const optionalStr = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .nullable()
    .transform((v) => (v === '' ? null : v));

export const createCompanySchema = z.object({
  // General Information
  name: z.string().trim().min(2, 'Company name must be at least 2 characters').max(120),
  displayName: optionalStr(120),
  description: optionalStr(1000),
  industry: optionalStr(80),
  companyType: optionalStr(80),
  registrationNumber: optionalStr(80),
  taxIdentifier: optionalStr(80),
  // Contact Information
  email: z
    .string()
    .trim()
    .email('Invalid email address')
    .max(254)
    .optional()
    .nullable()
    .or(z.literal(''))
    .transform((v) => (v ? v.toLowerCase() : null)),
  phone: optionalStr(40),
  website: z
    .string()
    .trim()
    .max(255)
    .optional()
    .nullable()
    .or(z.literal(''))
    .refine((v) => !v || /^https?:\/\/.+/i.test(v), 'Website must start with http:// or https://')
    .transform((v) => (v === '' ? null : v)),
  address: optionalStr(255),
  city: optionalStr(100),
  province: optionalStr(100),
  postalCode: optionalStr(30),
  country: optionalStr(100),
  // Business Preferences
  baseCurrency: z.string().trim().min(3).max(10).default('USD'),
  timezone: z.string().trim().min(2).max(80).default('Asia/Phnom_Penh'),
  dateFormat: z.enum(DATE_FORMATS).default('YYYY-MM-DD'),
  numberFormat: z.enum(NUMBER_FORMATS).default('en-US'),
  fiscalYearStart: z
    .string()
    .regex(/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'Use MM-DD format (e.g. 01-01)')
    .default('01-01'),
  preferredLanguage: z.enum(['en', 'km']).default('en'),
  // Duplicate-submit guard
  idempotencyKey: z.string().trim().min(8).max(120).optional(),
});

export const updateCompanySchema = createCompanySchema
  .omit({ idempotencyKey: true })
  .partial()
  .extend({
    status: z.enum(COMPANY_STATUSES).optional(),
  });

export const inviteMemberSchema = z.object({
  email: z
    .string()
    .trim()
    .email()
    .max(254)
    .transform((s) => s.toLowerCase()),
  role: z.enum(['ADMIN', 'MEMBER', 'VIEWER']).default('MEMBER'),
});

export const SEAT_CLASSES = ['BUSINESS', 'EMPLOYEE_SELF_SERVICE'] as const;
export type SeatClass = (typeof SEAT_CLASSES)[number];

/** Modules holding salaries / company finances: MEMBER and VIEWER get no access until an admin grants it. */
export const SENSITIVE_MODULE_CODES = ['payroll_hr', 'accounting_finance'] as const;

export const updateMemberSchema = z.object({
  role: z.enum(COMPANY_ROLES).optional(),
  status: z.enum(['ACTIVE', 'SUSPENDED']).optional(),
  /** BUSINESS = uses the workspace (counts against team seats); EMPLOYEE_SELF_SERVICE = Employee Portal only. */
  seatClass: z.enum(SEAT_CLASSES).optional(),
});

// ───────── ETL stages (order matters) ─────────
export const ETL_STAGES = ['UPLOAD', 'EXTRACT', 'PROFILE', 'TRANSFORM', 'LOAD', 'DASHBOARD'] as const;
export type EtlStage = (typeof ETL_STAGES)[number];

/**
 * Progress weights per stage (sum = 100). Overall progress is
 *   sum(weights of completed stages) + weight(current stage) * (rowsDoneInStage / rowsTotal)
 * i.e. it is derived from real row counters, never from timers.
 */
export const STAGE_WEIGHTS: Record<EtlStage, number> = {
  UPLOAD: 5,
  EXTRACT: 25,
  PROFILE: 15,
  TRANSFORM: 20,
  LOAD: 30,
  DASHBOARD: 5,
};

export const STAGE_LABELS: Record<EtlStage, string> = {
  UPLOAD: 'File Upload & Verification',
  EXTRACT: 'Parse / Extract to Staging',
  PROFILE: 'Profile & Validate',
  TRANSFORM: 'Transform',
  LOAD: 'PostgreSQL Load',
  DASHBOARD: 'BI Dashboard Generation',
};

export function computeProgress(stage: EtlStage, fractionOfStage: number, completed: boolean): number {
  let total = 0;
  for (const s of ETL_STAGES) {
    if (s === stage) {
      total += completed ? STAGE_WEIGHTS[s] : STAGE_WEIGHTS[s] * Math.max(0, Math.min(1, fractionOfStage));
      break;
    }
    total += STAGE_WEIGHTS[s];
  }
  return Math.round(total);
}

// ───────── Column types ─────────
export const COLUMN_TYPES = ['string', 'integer', 'decimal', 'date', 'boolean', 'empty'] as const;
export type ColumnType = (typeof COLUMN_TYPES)[number];
export type SemanticRole = 'dimension' | 'measure' | 'date' | 'identifier' | 'text';

// ───────── Transformation rules ─────────
export const RULE_TYPES = [
  'TRIM',
  'RENAME',
  'CAST',
  'DATE_STANDARDIZE',
  'NULL_HANDLING',
  'DEDUPLICATE',
  'CATEGORICAL_NORMALIZE',
  'VALIDATE',
  'DERIVED',
] as const;
export type RuleType = (typeof RULE_TYPES)[number];

export const ruleParamsSchema = {
  TRIM: z.object({}).strict(),
  RENAME: z.object({ to: z.string().min(1).max(63) }),
  CAST: z.object({ to: z.enum(['string', 'integer', 'decimal', 'date', 'boolean']) }),
  DATE_STANDARDIZE: z.object({ inputFormat: z.enum(['auto', 'excel_serial', 'iso', 'mdy', 'dmy']).default('auto') }),
  NULL_HANDLING: z.object({
    strategy: z.enum(['reject_row', 'set_null', 'fill_value']),
    fillValue: z.union([z.string(), z.number()]).optional(),
    nullTokens: z.array(z.string()).optional(),
  }),
  DEDUPLICATE: z.object({ keyColumns: z.array(z.string()).min(1), keep: z.enum(['first', 'last']).default('first') }),
  CATEGORICAL_NORMALIZE: z.object({
    mode: z.enum(['title_case', 'upper', 'lower', 'map']),
    mapping: z.record(z.string()).optional(),
  }),
  VALIDATE: z.object({
    check: z.enum(['non_negative', 'not_null', 'total_equals_price_x_units', 'valid_date', 'margin_consistent']),
    tolerance: z.number().optional(),
    action: z.enum(['reject_row', 'flag']).default('reject_row'),
  }),
  DERIVED: z.object({
    name: z.string().min(1).max(63),
    expression: z.enum(['ratio', 'product', 'difference', 'sum']),
    left: z.string(),
    right: z.string(),
  }),
} as const;

// ───────── Recognized domain: beverage sales ─────────
export const SALES_CANONICAL_FIELDS = [
  'retailer',
  'retailer_id',
  'invoice_date',
  'region',
  'state',
  'city',
  'beverage_brand',
  'price_per_unit',
  'units_sold',
  'total_sales',
  'operating_profit',
  'operating_margin',
] as const;
export type SalesCanonicalField = (typeof SALES_CANONICAL_FIELDS)[number];

/** Fields that must be present for the dataset to be loaded into the 3NF sales model. */
export const SALES_REQUIRED_FIELDS: SalesCanonicalField[] = [
  'retailer',
  'invoice_date',
  'region',
  'state',
  'city',
  'beverage_brand',
  'price_per_unit',
  'units_sold',
  'total_sales',
  'operating_profit',
];

/** Financial fields: never silently modified (only explicit, user-accepted rules apply). */
export const SALES_FINANCIAL_FIELDS: SalesCanonicalField[] = [
  'price_per_unit',
  'units_sold',
  'total_sales',
  'operating_profit',
  'operating_margin',
];

// ───────── API schemas ─────────
export const registerSchema = z.object({
  email: z.string().email().max(254).transform((s) => s.toLowerCase()),
  name: z.string().min(2).max(120),
  password: z
    .string()
    .min(10, 'Password must be at least 10 characters')
    .max(200)
    .regex(/[A-Za-z]/, 'Password must contain a letter')
    .regex(/[0-9]/, 'Password must contain a digit'),
});
export const loginSchema = z.object({
  email: z.string().email().transform((s) => s.toLowerCase()),
  password: z.string().min(1).max(200),
});

export const dashboardFiltersSchema = z.object({
  dateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  dateTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  categories: z.record(z.array(z.string().max(200)).max(200)).optional(),
});
export type DashboardFilters = z.infer<typeof dashboardFiltersSchema>;

export const WIDGET_TYPES = ['KPI', 'LINE', 'AREA', 'BAR', 'HBAR', 'DONUT', 'TABLE', 'QUALITY'] as const;
export type WidgetType = (typeof WIDGET_TYPES)[number];

/** Cells starting with these characters are prefixed with ' on export (CSV/Excel formula injection). */
export function sanitizeExportCell(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}
