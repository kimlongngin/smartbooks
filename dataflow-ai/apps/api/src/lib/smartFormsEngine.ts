import { createHash } from 'node:crypto';
import type { Prisma } from '@dataflow/database';
import { prisma } from './core';

export type SmartFormFieldType =
  | 'TEXT'
  | 'LONG_TEXT'
  | 'INTEGER'
  | 'DECIMAL'
  | 'CURRENCY_USD'
  | 'CURRENCY_KHR'
  | 'DATE'
  | 'TIME'
  | 'EMAIL'
  | 'PHONE'
  | 'DROPDOWN'
  | 'MULTISELECT'
  | 'RADIO'
  | 'CHECKBOX'
  | 'FILE'
  | 'IMAGE'
  | 'LOOKUP'
  | 'CALCULATED'
  | 'REPEATING_SECTION'
  | 'CONDITIONAL_SECTION';

export interface ConditionRule {
  fieldKey: string;
  operator: 'equals' | 'not_equals' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'is_empty' | 'not_empty' | 'in';
  value?: unknown;
}

export interface FieldValidationConfig {
  min?: number;
  max?: number;
  minLength?: number;
  maxLength?: number;
  regex?: string;
  regexMessage?: string;
  unique?: boolean;
  dateMin?: string;
  dateMax?: string;
  allowedMimeTypes?: string[];
  maxFileMb?: number;
}

export interface FormFieldDef {
  fieldKey: string;
  label: string;
  labelKm?: string;
  description?: string;
  fieldType: SmartFormFieldType;
  position: number;
  required?: boolean;
  defaultValue?: unknown;
  options?: { value: string; label: string; labelKm?: string }[];
  subFields?: FormFieldDef[]; // for REPEATING_SECTION
  validation?: FieldValidationConfig;
  conditionalLogic?: {
    showIf?: ConditionRule[];
    requiredIf?: ConditionRule[];
  };
  calculationFormula?: string;
  lookupDatasetId?: string;
  lookupField?: string;
  isDimension?: boolean;
  isMeasure?: boolean;
  sectionKey?: string;
}

export interface CrossFieldRule {
  id: string;
  name: string;
  leftField: string;
  operator: 'gt' | 'gte' | 'lt' | 'lte' | 'equals' | 'not_equals';
  rightField?: string;
  rightValue?: number | string;
  message: string;
}

export interface ReportingSpec {
  dateFieldKey: string | null;
  dimensions: { key: string; label: string; fieldType: string }[];
  measures: { key: string; label: string; fieldType: string; agg: 'sum' | 'avg' | 'count' }[];
  kpis: { key: string; label: string; measureKey: string; agg: 'sum' | 'avg' | 'count'; format: 'currency_usd' | 'currency_khr' | 'number' | 'integer' }[];
  charts: { id: string; type: 'BAR' | 'LINE' | 'DONUT'; title: string; dimensionKey: string; measureKey: string; agg: 'sum' | 'avg' | 'count' }[];
}

// ───────────────────────────── 1. Safe Arithmetic Formula Parser (No eval / No JS) ─────────────────────────────

type Token = { type: 'num'; v: number } | { type: 'op'; v: string } | { type: 'id'; v: string };

function tokenizeFormula(expr: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let s = '';
      while (i < expr.length && /[0-9.]/.test(expr[i])) s += expr[i++];
      const n = Number(s);
      if (!Number.isFinite(n)) throw new Error(`Invalid number "${s}"`);
      tokens.push({ type: 'num', v: n });
      continue;
    }
    if ('+-*/()'.includes(ch)) {
      tokens.push({ type: 'op', v: ch });
      i++;
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      let s = '';
      while (i < expr.length && /[a-zA-Z0-9_.]/.test(expr[i])) s += expr[i++];
      tokens.push({ type: 'id', v: s });
      continue;
    }
    throw new Error(`Unsupported character "${ch}" in formula`);
  }
  return tokens;
}

/**
 * Evaluates a safe arithmetic formula (e.g. "quantity * unit_price - discount" or "SUM(items.line_total)")
 * using a strict recursive-descent parser without eval or Function.
 */
export function evaluateSafeFormula(formula: string, values: Record<string, unknown>): number | null {
  if (!formula || !formula.trim()) return null;
  try {
    // Pre-resolve aggregate functions SUM(section.field) and COUNT(section)
    const resolved = formula.replace(/\b(SUM|COUNT)\(\s*([a-zA-Z_][a-zA-Z0-9_.]*)\s*\)/gi, (_m, fn: string, target: string) => {
      const upper = fn.toUpperCase();
      if (upper === 'COUNT') {
        const arr = values[target];
        return String(Array.isArray(arr) ? arr.length : 0);
      }
      const [sectionKey, subKey] = target.split('.');
      const arr = values[sectionKey];
      if (!Array.isArray(arr) || !subKey) return '0';
      const total = arr.reduce((acc, row) => {
        const num = Number((row as Record<string, unknown>)?.[subKey] ?? 0);
        return acc + (Number.isFinite(num) ? num : 0);
      }, 0);
      return String(total);
    });

    const tokens = tokenizeFormula(resolved);
    let pos = 0;

    const parsePrimary = (): number => {
      const t = tokens[pos];
      if (!t) return 0;
      if (t.type === 'op' && t.v === '(') {
        pos++;
        const v = parseExpr();
        if (tokens[pos]?.type === 'op' && tokens[pos].v === ')') pos++;
        return v;
      }
      if (t.type === 'op' && t.v === '-') {
        pos++;
        return -parsePrimary();
      }
      if (t.type === 'num') {
        pos++;
        return t.v;
      }
      if (t.type === 'id') {
        pos++;
        const raw = values[t.v];
        const num = Number(raw ?? 0);
        return Number.isFinite(num) ? num : 0;
      }
      return 0;
    };

    const parseTerm = (): number => {
      let left = parsePrimary();
      while (tokens[pos]?.type === 'op' && (tokens[pos].v === '*' || tokens[pos].v === '/')) {
        const op = tokens[pos++].v;
        const right = parsePrimary();
        left = op === '*' ? left * right : right === 0 ? 0 : left / right;
      }
      return left;
    };

    const parseExpr = (): number => {
      let left = parseTerm();
      while (tokens[pos]?.type === 'op' && (tokens[pos].v === '+' || tokens[pos].v === '-')) {
        const op = tokens[pos++].v;
        const right = parseTerm();
        left = op === '+' ? left + right : left - right;
      }
      return left;
    };

    const result = parseExpr();
    return Number.isFinite(result) ? Math.round(result * 10000) / 10000 : null;
  } catch {
    return null;
  }
}

// ───────────────────────────── 2. Conditional Logic Evaluator ─────────────────────────────

export function evaluateCondition(rule: ConditionRule, values: Record<string, unknown>): boolean {
  const actual = values[rule.fieldKey];
  const empty = actual === undefined || actual === null || actual === '' || (Array.isArray(actual) && actual.length === 0);
  switch (rule.operator) {
    case 'is_empty':
      return empty;
    case 'not_empty':
      return !empty;
    case 'equals':
      return String(actual ?? '') === String(rule.value ?? '');
    case 'not_equals':
      return String(actual ?? '') !== String(rule.value ?? '');
    case 'gt':
      return Number(actual) > Number(rule.value);
    case 'gte':
      return Number(actual) >= Number(rule.value);
    case 'lt':
      return Number(actual) < Number(rule.value);
    case 'lte':
      return Number(actual) <= Number(rule.value);
    case 'contains':
      return String(actual ?? '').toLowerCase().includes(String(rule.value ?? '').toLowerCase());
    case 'in': {
      const list = Array.isArray(rule.value) ? rule.value.map(String) : String(rule.value ?? '').split(',').map((s) => s.trim());
      return list.includes(String(actual ?? ''));
    }
    default:
      return true;
  }
}

export function isFieldVisible(field: FormFieldDef, values: Record<string, unknown>): boolean {
  const rules = field.conditionalLogic?.showIf;
  if (!rules || rules.length === 0) return true;
  return rules.every((r) => evaluateCondition(r, values));
}

export function isFieldRequired(field: FormFieldDef, values: Record<string, unknown>): boolean {
  if (!isFieldVisible(field, values)) return false;
  if (field.required) return true;
  const reqRules = field.conditionalLogic?.requiredIf;
  if (reqRules && reqRules.length > 0) {
    return reqRules.every((r) => evaluateCondition(r, values));
  }
  return false;
}

// ───────────────────────────── 3. Backend Validation Engine ─────────────────────────────

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^[+\d][\d\s\-()]{6,22}$/;

export interface ValidationErrorItem {
  fieldKey: string;
  message: string;
}

export async function validateSubmissionValues(params: {
  fields: FormFieldDef[];
  rules: CrossFieldRule[];
  rawValues: Record<string, unknown>;
  isDraft: boolean;
  checkUnique?: (fieldKey: string, value: unknown) => Promise<boolean>;
}): Promise<{
  valid: boolean;
  errors: ValidationErrorItem[];
  sanitizedValues: Record<string, unknown>;
  computedValues: Record<string, unknown>;
}> {
  const { fields, rules, rawValues, isDraft, checkUnique } = params;
  const errors: ValidationErrorItem[] = [];
  const sanitizedValues: Record<string, unknown> = {};
  const computedValues: Record<string, unknown> = {};

  // Pass 1: sanitize non-calculated values and repeating sections
  for (const field of fields) {
    if (field.fieldType === 'CALCULATED' || field.fieldType === 'CONDITIONAL_SECTION') continue;
    const raw = rawValues[field.fieldKey] ?? field.defaultValue ?? null;

    if (field.fieldType === 'REPEATING_SECTION') {
      const rows = Array.isArray(raw) ? raw : [];
      const cleanedRows = rows.map((row) => {
        const obj: Record<string, unknown> = typeof row === 'object' && row !== null ? { ...(row as Record<string, unknown>) } : {};
        for (const sf of field.subFields ?? []) {
          if (sf.fieldType === 'CALCULATED' && sf.calculationFormula) {
            obj[sf.fieldKey] = evaluateSafeFormula(sf.calculationFormula, obj);
          }
        }
        return obj;
      });
      sanitizedValues[field.fieldKey] = cleanedRows;
      continue;
    }

    if (raw === '' || raw === undefined || raw === null) {
      sanitizedValues[field.fieldKey] = null;
      continue;
    }

    if (field.fieldType === 'INTEGER') {
      const n = Number(raw);
      sanitizedValues[field.fieldKey] = Number.isInteger(n) ? n : raw;
    } else if (field.fieldType === 'DECIMAL' || field.fieldType === 'CURRENCY_USD' || field.fieldType === 'CURRENCY_KHR') {
      const n = Number(raw);
      sanitizedValues[field.fieldKey] = Number.isFinite(n) ? n : raw;
    } else if (field.fieldType === 'CHECKBOX') {
      sanitizedValues[field.fieldKey] = Boolean(raw);
    } else if (field.fieldType === 'MULTISELECT') {
      sanitizedValues[field.fieldKey] = Array.isArray(raw) ? raw.map(String) : [String(raw)];
    } else {
      sanitizedValues[field.fieldKey] = raw;
    }
  }

  // Pass 2: compute calculated fields safely
  const mergedForCalc = { ...sanitizedValues };
  for (const field of fields) {
    if (field.fieldType === 'CALCULATED' && field.calculationFormula) {
      const val = evaluateSafeFormula(field.calculationFormula, mergedForCalc);
      computedValues[field.fieldKey] = val;
      mergedForCalc[field.fieldKey] = val;
    }
  }

  if (isDraft) {
    return { valid: true, errors: [], sanitizedValues, computedValues };
  }

  // Pass 3: full validation against published schema
  for (const field of fields) {
    if (field.fieldType === 'CALCULATED' || field.fieldType === 'CONDITIONAL_SECTION') continue;
    if (!isFieldVisible(field, mergedForCalc)) continue;

    const val = sanitizedValues[field.fieldKey];
    const empty = val === null || val === undefined || val === '' || (Array.isArray(val) && val.length === 0);

    if (isFieldRequired(field, mergedForCalc) && empty) {
      errors.push({ fieldKey: field.fieldKey, message: `${field.label} is required` });
      continue;
    }
    if (empty) continue;

    const v = field.validation ?? {};

    if (field.fieldType === 'INTEGER') {
      if (typeof val !== 'number' || !Number.isInteger(val)) {
        errors.push({ fieldKey: field.fieldKey, message: `${field.label} must be an integer` });
        continue;
      }
      if (v.min !== undefined && val < v.min) errors.push({ fieldKey: field.fieldKey, message: `${field.label} must be at least ${v.min}` });
      if (v.max !== undefined && val > v.max) errors.push({ fieldKey: field.fieldKey, message: `${field.label} must be at most ${v.max}` });
    }

    if (field.fieldType === 'DECIMAL' || field.fieldType === 'CURRENCY_USD' || field.fieldType === 'CURRENCY_KHR') {
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        errors.push({ fieldKey: field.fieldKey, message: `${field.label} must be a valid number` });
        continue;
      }
      if (v.min !== undefined && val < v.min) errors.push({ fieldKey: field.fieldKey, message: `${field.label} must be at least ${v.min}` });
      if (v.max !== undefined && val > v.max) errors.push({ fieldKey: field.fieldKey, message: `${field.label} must be at most ${v.max}` });
    }

    if (field.fieldType === 'TEXT' || field.fieldType === 'LONG_TEXT' || field.fieldType === 'EMAIL' || field.fieldType === 'PHONE') {
      const str = String(val);
      if (v.minLength !== undefined && str.length < v.minLength) {
        errors.push({ fieldKey: field.fieldKey, message: `${field.label} must be at least ${v.minLength} characters` });
      }
      if (v.maxLength !== undefined && str.length > v.maxLength) {
        errors.push({ fieldKey: field.fieldKey, message: `${field.label} must be at most ${v.maxLength} characters` });
      }
      if (field.fieldType === 'EMAIL' && !EMAIL_RE.test(str)) {
        errors.push({ fieldKey: field.fieldKey, message: `${field.label} must be a valid email address` });
      }
      if (field.fieldType === 'PHONE' && !PHONE_RE.test(str)) {
        errors.push({ fieldKey: field.fieldKey, message: `${field.label} must be a valid phone number` });
      }
      if (v.regex) {
        try {
          const re = new RegExp(v.regex);
          if (!re.test(str)) {
            errors.push({ fieldKey: field.fieldKey, message: v.regexMessage || `${field.label} format is invalid` });
          }
        } catch {
          // ignore malformed regex definition
        }
      }
    }

    if (field.fieldType === 'DATE') {
      const str = String(val);
      const d = Date.parse(str);
      if (Number.isNaN(d)) {
        errors.push({ fieldKey: field.fieldKey, message: `${field.label} must be a valid date` });
      } else {
        if (v.dateMin && str < v.dateMin) errors.push({ fieldKey: field.fieldKey, message: `${field.label} must be on or after ${v.dateMin}` });
        if (v.dateMax && str > v.dateMax) errors.push({ fieldKey: field.fieldKey, message: `${field.label} must be on or before ${v.dateMax}` });
      }
    }

    if ((field.fieldType === 'DROPDOWN' || field.fieldType === 'RADIO') && field.options?.length) {
      const allowed = new Set(field.options.map((o) => o.value));
      if (!allowed.has(String(val))) {
        errors.push({ fieldKey: field.fieldKey, message: `${field.label} contains an invalid selection` });
      }
    }

    if (field.fieldType === 'MULTISELECT' && field.options?.length && Array.isArray(val)) {
      const allowed = new Set(field.options.map((o) => o.value));
      if (val.some((item) => !allowed.has(String(item)))) {
        errors.push({ fieldKey: field.fieldKey, message: `${field.label} contains an invalid option` });
      }
    }

    if (v.unique && checkUnique) {
      const isDup = await checkUnique(field.fieldKey, val);
      if (isDup) {
        errors.push({ fieldKey: field.fieldKey, message: `${field.label} must be unique — "${String(val)}" already exists` });
      }
    }
  }

  // Pass 4: declarative cross-field & business rules
  for (const rule of rules) {
    const left = mergedForCalc[rule.leftField];
    const right = rule.rightField ? mergedForCalc[rule.rightField] : rule.rightValue;
    if (left === undefined || left === null || right === undefined || right === null) continue;
    const pass = evaluateCondition({ fieldKey: rule.leftField, operator: rule.operator, value: right }, { [rule.leftField]: left });
    if (!pass) {
      errors.push({ fieldKey: rule.leftField, message: rule.message || `Rule failed: ${rule.name}` });
    }
  }

  return { valid: errors.length === 0, errors, sanitizedValues, computedValues };
}

// ───────────────────────────── 4. Automatic Reporting & Dashboard Recommendation ─────────────────────────────

export function detectReportingSpec(fields: FormFieldDef[]): ReportingSpec {
  const dateField = fields.find((f) => f.fieldType === 'DATE') ?? null;

  const dimensions = fields
    .filter(
      (f) =>
        f.isDimension ||
        ['DROPDOWN', 'RADIO', 'LOOKUP'].includes(f.fieldType) ||
        (f.fieldType === 'TEXT' && /customer|product|employee|staff|branch|department|category|region|payment|channel/i.test(f.fieldKey)),
    )
    .slice(0, 6)
    .map((f) => ({ key: f.fieldKey, label: f.label, fieldType: f.fieldType }));

  const numericTypes = new Set(['INTEGER', 'DECIMAL', 'CURRENCY_USD', 'CURRENCY_KHR', 'CALCULATED']);
  const measures = fields
    .filter((f) => f.isMeasure || numericTypes.has(f.fieldType))
    .slice(0, 6)
    .map((f) => ({
      key: f.fieldKey,
      label: f.label,
      fieldType: f.fieldType,
      agg: (/price|rate|discount/i.test(f.fieldKey) ? 'avg' : 'sum') as 'sum' | 'avg' | 'count',
    }));

  const primaryMeasure =
    measures.find((m) => /total|amount|revenue|sales|net|subtotal/i.test(m.key)) ??
    measures.find((m) => m.fieldType === 'CURRENCY_USD' || m.fieldType === 'CURRENCY_KHR' || m.fieldType === 'CALCULATED') ??
    measures[0] ??
    null;

  const kpis: ReportingSpec['kpis'] = [
    { key: 'total_records', label: 'Total Records', measureKey: '_count', agg: 'count', format: 'integer' },
  ];

  if (primaryMeasure) {
    const fmt =
      primaryMeasure.fieldType === 'CURRENCY_KHR'
        ? 'currency_khr'
        : primaryMeasure.fieldType === 'CURRENCY_USD' || /total|amount|sales|revenue|price/i.test(primaryMeasure.key)
          ? 'currency_usd'
          : 'number';
    kpis.unshift({
      key: `sum_${primaryMeasure.key}`,
      label: `Total ${primaryMeasure.label}`,
      measureKey: primaryMeasure.key,
      agg: 'sum',
      format: fmt,
    });
    kpis.push({
      key: `avg_${primaryMeasure.key}`,
      label: `Avg ${primaryMeasure.label}`,
      measureKey: primaryMeasure.key,
      agg: 'avg',
      format: fmt,
    });
  }

  for (const m of measures.slice(0, 3)) {
    if (primaryMeasure && m.key === primaryMeasure.key) continue;
    kpis.push({
      key: `${m.agg}_${m.key}`,
      label: `${m.agg === 'avg' ? 'Avg' : 'Total'} ${m.label}`,
      measureKey: m.key,
      agg: m.agg,
      format: m.fieldType === 'INTEGER' ? 'integer' : m.fieldType === 'CURRENCY_USD' ? 'currency_usd' : 'number',
    });
  }

  const charts: ReportingSpec['charts'] = [];
  const metricKey = primaryMeasure?.key ?? '_count';
  const metricLabel = primaryMeasure?.label ?? 'Records';

  if (dateField) {
    charts.push({
      id: 'trend_over_time',
      type: 'LINE',
      title: `${metricLabel} Trend`,
      dimensionKey: '_date',
      measureKey: metricKey,
      agg: primaryMeasure ? 'sum' : 'count',
    });
  }

  dimensions.slice(0, 3).forEach((dim, idx) => {
    charts.push({
      id: `by_${dim.key}`,
      type: idx === 1 ? 'DONUT' : 'BAR',
      title: `${metricLabel} by ${dim.label}`,
      dimensionKey: dim.key,
      measureKey: metricKey,
      agg: primaryMeasure ? 'sum' : 'count',
    });
  });

  return {
    dateFieldKey: dateField?.fieldKey ?? null,
    dimensions,
    measures,
    kpis: kpis.slice(0, 4),
    charts: charts.slice(0, 4),
  };
}

// ───────────────────────────── 5. Idempotent ETL Sync & Real PostgreSQL Analytics ─────────────────────────────

export async function syncSubmissionToAnalytics(submissionId: string): Promise<{ synced: boolean; skipped?: boolean }> {
  const sub = await prisma.smartFormSubmission.findUnique({
    where: { id: submissionId },
    include: {
      form: { include: { dashboardMapping: true } },
      version: true,
    },
  });
  if (!sub) return { synced: false };

  const settings = (sub.form.settings ?? {}) as { approvalRequired?: boolean };
  const eligible = settings.approvalRequired ? sub.status === 'APPROVED' : sub.status === 'SUBMITTED' || sub.status === 'APPROVED';
  if (!eligible) return { synced: false, skipped: true };

  const fields = (sub.version.schema ?? []) as unknown as FormFieldDef[];
  const spec = ((sub.version.reportingSpec && typeof sub.version.reportingSpec === 'object' && Object.keys(sub.version.reportingSpec).length)
    ? sub.version.reportingSpec
    : detectReportingSpec(fields)) as ReportingSpec;

  const merged: Record<string, unknown> = {
    ...((sub.values as Record<string, unknown>) ?? {}),
    ...((sub.computedValues as Record<string, unknown>) ?? {}),
  };

  const dimensions: Record<string, string> = {};
  for (const d of spec.dimensions) {
    const v = merged[d.key];
    dimensions[d.key] = v === null || v === undefined || v === '' ? 'Unspecified' : String(v);
  }

  const measures: Record<string, number> = { _count: 1 };
  for (const m of spec.measures) {
    const n = Number(merged[m.key] ?? 0);
    measures[m.key] = Number.isFinite(n) ? n : 0;
  }

  const rawDate = spec.dateFieldKey ? merged[spec.dateFieldKey] : null;
  const parsedDate = rawDate && !Number.isNaN(Date.parse(String(rawDate))) ? new Date(String(rawDate)) : sub.submittedAt ?? sub.createdAt;

  const syncHash = createHash('sha256')
    .update(JSON.stringify({ submissionId: sub.id, recordDate: parsedDate.toISOString(), dimensions, measures }))
    .digest('hex');

  // Idempotent check: if exact hash already synced, do nothing (safe retries, zero double counting)
  if (sub.etlSyncHash === syncHash) {
    return { synced: true, skipped: true };
  }

  const now = new Date();
  await prisma.$transaction(async (tx) => {
    await tx.smartFormAnalyticalRow.upsert({
      where: { submissionId: sub.id },
      create: {
        companyId: sub.companyId,
        formId: sub.formId,
        submissionId: sub.id,
        recordDate: parsedDate,
        dimensions: dimensions as Prisma.InputJsonValue,
        measures: measures as Prisma.InputJsonValue,
        syncHash,
        syncedAt: now,
      },
      update: {
        recordDate: parsedDate,
        dimensions: dimensions as Prisma.InputJsonValue,
        measures: measures as Prisma.InputJsonValue,
        syncHash,
        syncedAt: now,
      },
    });

    await tx.smartFormSubmission.update({
      where: { id: sub.id },
      data: { etlSyncedAt: now, etlSyncHash: syncHash },
    });

    const rowCount = await tx.smartFormAnalyticalRow.count({ where: { formId: sub.formId } });
    await tx.smartFormDashboardMapping.upsert({
      where: { formId: sub.formId },
      create: {
        formId: sub.formId,
        companyId: sub.companyId,
        title: `${sub.form.name} Analytics`,
        dimensions: spec.dimensions as unknown as Prisma.InputJsonValue,
        measures: spec.measures as unknown as Prisma.InputJsonValue,
        dateFieldKey: spec.dateFieldKey,
        kpis: spec.kpis as unknown as Prisma.InputJsonValue,
        charts: spec.charts as unknown as Prisma.InputJsonValue,
        lastSyncedAt: now,
        syncedRowCount: rowCount,
      },
      update: {
        lastSyncedAt: now,
        syncedRowCount: rowCount,
      },
    });
  });

  return { synced: true };
}

export async function queryFormAnalytics(params: {
  companyId: string;
  formId: string;
  dateFrom?: string;
  dateTo?: string;
  dimensionKey?: string;
  dimensionValue?: string;
}) {
  const { companyId, formId, dateFrom, dateTo, dimensionKey, dimensionValue } = params;
  const mapping = await prisma.smartFormDashboardMapping.findFirst({
    where: { formId, companyId },
  });

  const where: Prisma.SmartFormAnalyticalRowWhereInput = { companyId, formId };
  if (dateFrom || dateTo) {
    where.recordDate = {
      ...(dateFrom ? { gte: new Date(dateFrom) } : {}),
      ...(dateTo ? { lte: new Date(`${dateTo}T23:59:59.999Z`) } : {}),
    };
  }

  let rows = await prisma.smartFormAnalyticalRow.findMany({
    where,
    orderBy: { recordDate: 'asc' },
    take: 5000,
  });

  if (dimensionKey && dimensionValue) {
    rows = rows.filter((r) => String((r.dimensions as Record<string, unknown>)[dimensionKey] ?? '') === dimensionValue);
  }

  const kpiDefs = ((mapping?.kpis ?? []) as unknown as ReportingSpec['kpis']);
  const chartDefs = ((mapping?.charts ?? []) as unknown as ReportingSpec['charts']);
  const dimDefs = ((mapping?.dimensions ?? []) as unknown as ReportingSpec['dimensions']);

  const kpis = kpiDefs.map((k) => {
    if (k.measureKey === '_count' || k.agg === 'count') {
      return { ...k, value: rows.length };
    }
    const vals = rows.map((r) => Number((r.measures as Record<string, unknown>)[k.measureKey] ?? 0));
    const sum = vals.reduce((a, b) => a + b, 0);
    const val = k.agg === 'avg' ? (vals.length ? sum / vals.length : 0) : sum;
    return { ...k, value: Math.round(val * 100) / 100 };
  });

  const charts = chartDefs.map((c) => {
    const bucket = new Map<string, { sum: number; count: number }>();
    for (const r of rows) {
      const key =
        c.dimensionKey === '_date'
          ? r.recordDate.toISOString().slice(0, 10)
          : String((r.dimensions as Record<string, unknown>)[c.dimensionKey] ?? 'Unspecified');
      const mVal = c.measureKey === '_count' ? 1 : Number((r.measures as Record<string, unknown>)[c.measureKey] ?? 0);
      const cur = bucket.get(key) ?? { sum: 0, count: 0 };
      cur.sum += Number.isFinite(mVal) ? mVal : 0;
      cur.count += 1;
      bucket.set(key, cur);
    }
    const data = [...bucket.entries()]
      .map(([name, b]) => ({
        name,
        value: Math.round((c.agg === 'avg' ? b.sum / b.count : c.agg === 'count' ? b.count : b.sum) * 100) / 100,
      }))
      .sort((a, b) => (c.dimensionKey === '_date' ? a.name.localeCompare(b.name) : b.value - a.value))
      .slice(0, 20);
    return { ...c, data };
  });

  const filterValues: Record<string, string[]> = {};
  for (const d of dimDefs) {
    const set = new Set<string>();
    for (const r of rows) {
      const v = String((r.dimensions as Record<string, unknown>)[d.key] ?? '');
      if (v) set.add(v);
    }
    filterValues[d.key] = [...set].sort().slice(0, 50);
  }

  return {
    mapping,
    rowCount: rows.length,
    kpis,
    charts,
    filterValues,
    recentRows: rows.slice(-25).reverse().map((r) => ({
      id: r.id,
      submissionId: r.submissionId,
      recordDate: r.recordDate.toISOString().slice(0, 10),
      dimensions: r.dimensions,
      measures: r.measures,
    })),
  };
}

// ───────────────────────────── 6. AI Smart Form Generator (Optional Gemini + Deterministic Fallback) ─────────────────────────────

export interface AiGeneratedFormDraft {
  name: string;
  nameKm: string;
  description: string;
  category: string;
  approvalRequired: boolean;
  approvalSteps: { stepOrder: number; name: string; approverRole: 'REVIEWER' | 'WORKSPACE_ADMIN' }[];
  fields: FormFieldDef[];
  rules: CrossFieldRule[];
  reportingSpec: ReportingSpec;
  provider: 'gemini' | 'deterministic';
}

export async function generateSmartFormFromPrompt(prompt: string): Promise<AiGeneratedFormDraft> {
  const lower = prompt.toLowerCase();

  // Optional Gemini live call when GEMINI_API_KEY is configured
  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  if (geminiKey) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(geminiKey)}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            contents: [
              {
                parts: [
                  {
                    text: `Return ONLY valid JSON for a business form schema based on: "${prompt}". Format: { "name": string, "nameKm": string, "description": string, "category": string, "approvalRequired": boolean, "fields": [{ "fieldKey": string, "label": string, "labelKm": string, "fieldType": "TEXT"|"LONG_TEXT"|"INTEGER"|"DECIMAL"|"CURRENCY_USD"|"CURRENCY_KHR"|"DATE"|"TIME"|"EMAIL"|"PHONE"|"DROPDOWN"|"MULTISELECT"|"RADIO"|"CHECKBOX"|"CALCULATED", "position": number, "required": boolean, "options": [{"value":string,"label":string}], "calculationFormula": string|null, "isDimension": boolean, "isMeasure": boolean }] }`,
                  },
                ],
              },
            ],
            generationConfig: { responseMimeType: 'application/json' },
          }),
        },
      );
      if (res.ok) {
        const json = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
        const text = json.candidates?.[0]?.content?.parts?.[0]?.text;
        if (text) {
          const parsed = JSON.parse(text) as Partial<AiGeneratedFormDraft>;
          if (Array.isArray(parsed.fields) && parsed.fields.length > 0) {
            const fields = parsed.fields.map((f, i) => ({ ...f, position: i })) as FormFieldDef[];
            return {
              name: parsed.name || 'AI Smart Form',
              nameKm: parsed.nameKm || 'ទម្រង់ឆ្លាតវៃ AI',
              description: parsed.description || prompt,
              category: parsed.category || 'Operations',
              approvalRequired: Boolean(parsed.approvalRequired),
              approvalSteps: parsed.approvalRequired ? [{ stepOrder: 1, name: 'Manager Approval', approverRole: 'REVIEWER' }] : [],
              fields,
              rules: [],
              reportingSpec: detectReportingSpec(fields),
              provider: 'gemini',
            };
          }
        }
      }
    } catch {
      // fall through to deterministic generator
    }
  }

  // Deterministic intelligent schema generator (zero external dependency, instant & reliable)
  if (/sale|order|invoice|pos|revenue/i.test(lower)) {
    const fields: FormFieldDef[] = [
      { fieldKey: 'sale_date', label: 'Sale Date', labelKm: 'កាលបរិច្ឆេទលក់', fieldType: 'DATE', position: 0, required: true },
      { fieldKey: 'customer_name', label: 'Customer', labelKm: 'អតិថិជន', fieldType: 'TEXT', position: 1, required: true, isDimension: true },
      { fieldKey: 'employee_name', label: 'Sales Staff', labelKm: 'បុគ្គលិកលក់', fieldType: 'TEXT', position: 2, required: false, isDimension: true },
      {
        fieldKey: 'product',
        label: 'Product',
        labelKm: 'ផលិតផល',
        fieldType: 'DROPDOWN',
        position: 3,
        required: true,
        isDimension: true,
        options: [
          { value: 'Standard Package', label: 'Standard Package' },
          { value: 'Premium Package', label: 'Premium Package' },
          { value: 'Wholesale Bundle', label: 'Wholesale Bundle' },
        ],
      },
      { fieldKey: 'quantity', label: 'Quantity', labelKm: 'បរិមាណ', fieldType: 'INTEGER', position: 4, required: true, isMeasure: true, validation: { min: 1, max: 100000 } },
      { fieldKey: 'unit_price', label: 'Unit Price (USD)', labelKm: 'តម្លៃឯកតា ($)', fieldType: 'CURRENCY_USD', position: 5, required: true, isMeasure: true, validation: { min: 0 } },
      { fieldKey: 'discount', label: 'Discount (USD)', labelKm: 'បញ្ចុះតម្លៃ ($)', fieldType: 'CURRENCY_USD', position: 6, required: false, defaultValue: 0, isMeasure: true, validation: { min: 0 } },
      {
        fieldKey: 'total_sales',
        label: 'Total Sales (USD)',
        labelKm: 'សរុបការលក់ ($)',
        fieldType: 'CALCULATED',
        position: 7,
        calculationFormula: 'quantity * unit_price - discount',
        isMeasure: true,
      },
      {
        fieldKey: 'payment_method',
        label: 'Payment Method',
        labelKm: 'វិធីទូទាត់',
        fieldType: 'RADIO',
        position: 8,
        required: true,
        isDimension: true,
        options: [
          { value: 'Bakong KHQR', label: 'Bakong KHQR' },
          { value: 'Cash', label: 'Cash' },
          { value: 'Bank Transfer', label: 'Bank Transfer' },
        ],
      },
    ];
    const rules: CrossFieldRule[] = [
      { id: 'r_total_non_neg', name: 'Non-negative Total', leftField: 'total_sales', operator: 'gte', rightValue: 0, message: 'Total sales cannot be negative after discount' },
    ];
    return {
      name: 'Daily Sales Record',
      nameKm: 'កំណត់ត្រាលក់ប្រចាំថ្ងៃ',
      description: 'Track daily customer sales, quantities, discounts, and payment methods with automated revenue analytics.',
      category: 'Sales',
      approvalRequired: true,
      approvalSteps: [{ stepOrder: 1, name: 'Supervisor Review', approverRole: 'REVIEWER' }],
      fields,
      rules,
      reportingSpec: detectReportingSpec(fields),
      provider: 'deterministic',
    };
  }

  if (/expense|cost|petty|cash|finance|purchase/i.test(lower)) {
    const fields: FormFieldDef[] = [
      { fieldKey: 'expense_date', label: 'Expense Date', labelKm: 'កាលបរិច្ឆេទចំណាយ', fieldType: 'DATE', position: 0, required: true },
      {
        fieldKey: 'department',
        label: 'Department',
        labelKm: 'ផ្នែក',
        fieldType: 'DROPDOWN',
        position: 1,
        required: true,
        isDimension: true,
        options: [
          { value: 'Operations', label: 'Operations' },
          { value: 'Sales & Marketing', label: 'Sales & Marketing' },
          { value: 'Finance & Admin', label: 'Finance & Admin' },
        ],
      },
      {
        fieldKey: 'category',
        label: 'Category',
        labelKm: 'ប្រភេទចំណាយ',
        fieldType: 'DROPDOWN',
        position: 2,
        required: true,
        isDimension: true,
        options: [
          { value: 'Supplies', label: 'Supplies' },
          { value: 'Utilities', label: 'Utilities' },
          { value: 'Logistics', label: 'Logistics' },
          { value: 'Travel', label: 'Travel' },
        ],
      },
      { fieldKey: 'vendor', label: 'Vendor / Supplier', labelKm: 'អ្នកផ្គត់ផ្គង់', fieldType: 'TEXT', position: 3, required: true },
      { fieldKey: 'amount_usd', label: 'Amount (USD)', labelKm: 'ទឹកប្រាក់ ($)', fieldType: 'CURRENCY_USD', position: 4, required: true, isMeasure: true, validation: { min: 0.01 } },
      { fieldKey: 'receipt', label: 'Receipt Photo', labelKm: 'រូបភាពវិក្កយបត្រ', fieldType: 'IMAGE', position: 5, required: false },
      { fieldKey: 'notes', label: 'Notes', labelKm: 'កំណត់សម្គាល់', fieldType: 'LONG_TEXT', position: 6, required: false },
    ];
    return {
      name: 'SME Expense Claim Form',
      nameKm: 'ទម្រង់ស្នើសុំចំណាយ',
      description: 'Collect department expenses with receipts, approval workflow, and spend analytics.',
      category: 'Finance',
      approvalRequired: true,
      approvalSteps: [{ stepOrder: 1, name: 'Finance Approval', approverRole: 'REVIEWER' }],
      fields,
      rules: [],
      reportingSpec: detectReportingSpec(fields),
      provider: 'deterministic',
    };
  }

  // General business record form
  const fields: FormFieldDef[] = [
    { fieldKey: 'record_date', label: 'Date', labelKm: 'កាលបរិច្ឆេទ', fieldType: 'DATE', position: 0, required: true },
    { fieldKey: 'title', label: 'Record Title', labelKm: 'ចំណងជើង', fieldType: 'TEXT', position: 1, required: true },
    {
      fieldKey: 'department',
      label: 'Department',
      labelKm: 'ផ្នែក',
      fieldType: 'DROPDOWN',
      position: 2,
      required: true,
      isDimension: true,
      options: [
        { value: 'Operations', label: 'Operations' },
        { value: 'Sales', label: 'Sales' },
        { value: 'HR', label: 'HR' },
      ],
    },
    { fieldKey: 'amount', label: 'Value / Amount', labelKm: 'តម្លៃ', fieldType: 'DECIMAL', position: 3, required: false, isMeasure: true, validation: { min: 0 } },
    { fieldKey: 'notes', label: 'Details', labelKm: 'ព័ត៌មានលម្អិត', fieldType: 'LONG_TEXT', position: 4, required: false },
  ];
  return {
    name: prompt.slice(0, 60).trim() || 'Business Operations Form',
    nameKm: 'ទម្រង់ប្រតិបត្តិការអាជីវកម្ម',
    description: prompt,
    category: 'Operations',
    approvalRequired: false,
    approvalSteps: [],
    fields,
    rules: [],
    reportingSpec: detectReportingSpec(fields),
    provider: 'deterministic',
  };
}
