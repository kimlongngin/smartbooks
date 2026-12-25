import { createHash } from 'node:crypto';
import type { ColumnType, SemanticRole, SalesCanonicalField } from '@dataflow/shared';
import { SALES_REQUIRED_FIELDS, SALES_FINANCIAL_FIELDS } from '@dataflow/shared';
import type { Cell, ExtractedRow } from './parse';
import { detectDateFormat, isNullLike, normalizeName, parseBoolean, parseNumber, type DateFormat } from './values';

/** Canonical field synonyms (compared after lowercasing and removing non-alphanumerics). */
export const SALES_SYNONYMS: Record<SalesCanonicalField, string[]> = {
  retailer: ['retailer', 'retailername', 'store', 'storename', 'customer', 'customername'],
  retailer_id: ['retailerid', 'storeid', 'customerid'],
  invoice_date: ['invoicedate', 'date', 'orderdate', 'saledate', 'salesdate', 'transactiondate'],
  region: ['region', 'salesregion'],
  state: ['state', 'province', 'statename'],
  city: ['city', 'cityname'],
  beverage_brand: ['beveragebrand', 'brand', 'product', 'productname', 'brandname'],
  price_per_unit: ['priceperunit', 'unitprice', 'price'],
  units_sold: ['unitssold', 'units', 'quantity', 'qty', 'quantitysold'],
  total_sales: ['totalsales', 'sales', 'revenue', 'totalrevenue', 'salesamount'],
  operating_profit: ['operatingprofit', 'profit', 'netprofit'],
  operating_margin: ['operatingmargin', 'margin', 'profitmargin'],
};

const NUMERIC_FIELDS: SalesCanonicalField[] = ['price_per_unit', 'units_sold', 'total_sales', 'operating_profit', 'operating_margin'];

export function canonicalFor(sourceName: string): SalesCanonicalField | null {
  const key = sourceName.toLowerCase().replace(/[^a-z0-9]/g, '');
  for (const [field, syns] of Object.entries(SALES_SYNONYMS) as [SalesCanonicalField, string[]][]) {
    if (syns.includes(key)) return field;
  }
  return null;
}

export interface ColumnProfile {
  position: number;
  sourceName: string;
  normalizedName: string;
  inferredType: ColumnType;
  semanticRole: SemanticRole;
  canonicalField: SalesCanonicalField | null;
  isSensitive: boolean;
  nullCount: number;
  nonNullCount: number;
  distinctCount: number;
  invalidCount: number;
  whitespaceCount: number;
  numericTextCount: number; // numbers stored as formatted text ($1,234 / 45%)
  caseVariantGroups: number;
  dateFormats: Partial<Record<DateFormat, number>>;
  stats: Record<string, unknown>;
  sampleValues: Cell[];
}

export interface QualityFinding {
  checkType: string;
  severity: 'INFO' | 'WARNING' | 'ERROR';
  columnName: string | null;
  affectedRows: number;
  message: string;
  details: Record<string, unknown>;
}

export interface QualityMetrics {
  completeness: number;
  validity: number;
  uniqueness: number;
  consistency: number;
  score: number;
  formula: string;
}

export interface DatasetProfile {
  rowCount: number;
  columnCount: number;
  columns: ColumnProfile[];
  duplicateRowCount: number;
  duplicateRowSamples: number[];
  potentialKeys: string[];
  classification: { type: 'beverage_sales' | 'generic'; confidence: number; evidence: Record<string, unknown> };
  crossField: { totalMismatch: number; marginMismatch: number; negativeValues: number; checkedRows: number };
  metrics: QualityMetrics;
  findings: QualityFinding[];
  /** Set by the streaming profiler when a limit was reached and a figure is an estimate. */
  approximate?: { distinctColumns: string[]; duplicates: boolean };
}

const SENSITIVE_NAME = /(price|sales|revenue|profit|margin|cost|amount|salary|income|wage|tax|email|phone|ssn|passport|address|dob|birth)/i;
const ID_NAME = /(^|_)(id|code|key|zip|postal|phone|sku)$|^id_|_id_/i;

export const QUALITY_FORMULA =
  'score = 100 × (0.35·completeness + 0.35·validity + 0.15·uniqueness + 0.15·consistency); ' +
  'completeness = 1 − null cells / total cells; validity = 1 − invalid cells / non-null cells; ' +
  'uniqueness = 1 − duplicate rows / rows; consistency = 1 − rows failing cross-field checks / rows checked';

function round4(n: number) {
  return Math.round(n * 10000) / 10000;
}

export function profileDataset(headers: string[], rows: ExtractedRow[]): DatasetProfile {
  const rowCount = rows.length;
  const usedNames = new Set<string>();
  const columns: ColumnProfile[] = headers.map((h, idx) => {
    let nn = normalizeName(h);
    let i = 2;
    while (usedNames.has(nn)) nn = `${normalizeName(h)}_${i++}`;
    usedNames.add(nn);
    return profileColumn(h, nn, idx, rows.map((r) => r.values[idx] ?? null), rowCount);
  });

  // Duplicate rows (exact match across all extracted cells)
  const seen = new Map<string, number>();
  let duplicateRowCount = 0;
  const duplicateRowSamples: number[] = [];
  for (const r of rows) {
    const key = JSON.stringify(r.values);
    if (seen.has(key)) {
      duplicateRowCount++;
      if (duplicateRowSamples.length < 20) duplicateRowSamples.push(r.rowNumber);
    } else seen.set(key, r.rowNumber);
  }

  const potentialKeys = columns
    .filter((c) => rowCount > 0 && c.nullCount === 0 && c.distinctCount === rowCount)
    .map((c) => c.sourceName);

  // Classification: recognized beverage-sales domain needs every required canonical field with a compatible type
  const mapped = new Map<SalesCanonicalField, ColumnProfile>();
  for (const c of columns) {
    if (c.canonicalField && !mapped.has(c.canonicalField)) mapped.set(c.canonicalField, c);
  }
  const typeOk = (f: SalesCanonicalField, c: ColumnProfile) =>
    NUMERIC_FIELDS.includes(f) ? c.inferredType === 'integer' || c.inferredType === 'decimal' : f === 'invoice_date' ? c.inferredType === 'date' : true;
  const matchedRequired = SALES_REQUIRED_FIELDS.filter((f) => mapped.has(f) && typeOk(f, mapped.get(f)!));
  const missingRequired = SALES_REQUIRED_FIELDS.filter((f) => !matchedRequired.includes(f));
  const confidence = round4(matchedRequired.length / SALES_REQUIRED_FIELDS.length);
  const classification = {
    type: (missingRequired.length === 0 ? 'beverage_sales' : 'generic') as 'beverage_sales' | 'generic',
    confidence,
    evidence: {
      method: 'deterministic header-synonym + type matching (no AI service configured)',
      matched: Object.fromEntries([...mapped.entries()].map(([f, c]) => [f, c.sourceName])),
      matchedRequired,
      missingRequired,
    },
  };
  if (classification.type !== 'beverage_sales') {
    for (const c of columns) c.canonicalField = null;
  }

  // Cross-field consistency (only meaningful for the recognized sales domain)
  const crossField = { totalMismatch: 0, marginMismatch: 0, negativeValues: 0, checkedRows: 0 };
  const failing = new Set<number>();
  if (classification.type === 'beverage_sales') {
    const ix = (f: SalesCanonicalField) => (mapped.get(f) ? mapped.get(f)!.position : -1);
    const [pi, ui, ti, oi, mi] = [ix('price_per_unit'), ix('units_sold'), ix('total_sales'), ix('operating_profit'), ix('operating_margin')];
    rows.forEach((r, k) => {
      const p = parseNumber(r.values[pi])?.value;
      const u = parseNumber(r.values[ui])?.value;
      const t = parseNumber(r.values[ti])?.value;
      const o = parseNumber(r.values[oi])?.value;
      if (p === undefined || u === undefined || t === undefined) return;
      crossField.checkedRows++;
      if (Math.abs(t - p * u) > 0.02) {
        crossField.totalMismatch++;
        failing.add(k);
      }
      if (p < 0 || u < 0 || t < 0) {
        crossField.negativeValues++;
        failing.add(k);
      }
      if (mi >= 0 && o !== undefined && t !== 0) {
        const m = parseNumber(r.values[mi])?.value;
        if (m !== undefined && Math.abs(m - o / t) > 0.005) crossField.marginMismatch++;
      }
    });
  }

  // Metrics
  const totalCells = rowCount * columns.length;
  const nullCells = columns.reduce((a, c) => a + c.nullCount, 0);
  const nonNullCells = totalCells - nullCells;
  const invalidCells = columns.reduce((a, c) => a + c.invalidCount, 0);
  const completeness = totalCells ? 1 - nullCells / totalCells : 1;
  const validity = nonNullCells ? 1 - invalidCells / nonNullCells : 1;
  const uniqueness = rowCount ? 1 - duplicateRowCount / rowCount : 1;
  const consistency = crossField.checkedRows ? 1 - failing.size / crossField.checkedRows : 1;
  const score = 100 * (0.35 * completeness + 0.35 * validity + 0.15 * uniqueness + 0.15 * consistency);
  const metrics: QualityMetrics = {
    completeness: round4(completeness),
    validity: round4(validity),
    uniqueness: round4(uniqueness),
    consistency: round4(consistency),
    score: Math.round(score * 10) / 10,
    formula: QUALITY_FORMULA,
  };

  const profile: DatasetProfile = {
    rowCount,
    columnCount: columns.length,
    columns,
    duplicateRowCount,
    duplicateRowSamples,
    potentialKeys,
    classification,
    crossField,
    metrics,
    findings: [],
  };
  profile.findings = buildFindings(profile);
  return profile;
}

function profileColumn(sourceName: string, normalizedName: string, position: number, values: Cell[], rowCount: number): ColumnProfile {
  const canonicalField = canonicalFor(sourceName);
  const nonNull: Cell[] = [];
  let nullCount = 0;
  let whitespaceCount = 0;
  for (const v of values) {
    if (isNullLike(v)) nullCount++;
    else {
      nonNull.push(v);
      if (typeof v === 'string' && v !== v.trim()) whitespaceCount++;
    }
  }
  const nonNullCount = nonNull.length;

  // Type inference: a type wins when ≥95% of non-null values parse as that type
  const dateNamed = /date|day|time|period/i.test(sourceName) || canonicalField === 'invoice_date';
  let numOk = 0;
  let intOk = 0;
  let numericTextCount = 0;
  let dateOk = 0;
  let boolOk = 0;
  const dateFormats: Partial<Record<DateFormat, number>> = {};
  for (const v of nonNull) {
    const n = parseNumber(v);
    if (n) {
      numOk++;
      if (Number.isInteger(n.value)) intOk++;
      if (n.formatted) numericTextCount++;
    }
    const df = detectDateFormat(v, dateNamed);
    if (df) {
      dateOk++;
      dateFormats[df] = (dateFormats[df] ?? 0) + 1;
    }
    if (parseBoolean(v) !== null && typeof v !== 'number') boolOk++;
  }
  const th = Math.max(1, Math.ceil(nonNullCount * 0.95));
  let inferredType: ColumnType;
  let validCount: number;
  if (nonNullCount === 0) {
    inferredType = 'empty';
    validCount = 0;
  } else if (dateOk >= th && (dateNamed || !dateFormats.excel_serial)) {
    inferredType = 'date';
    validCount = dateOk;
  } else if (numOk >= th) {
    inferredType = intOk === numOk ? 'integer' : 'decimal';
    validCount = numOk;
  } else if (boolOk >= th) {
    inferredType = 'boolean';
    validCount = boolOk;
  } else {
    inferredType = 'string';
    validCount = nonNullCount;
  }
  const invalidCount = nonNullCount - validCount;

  // Distinct values & case variants
  const distinct = new Map<string, number>();
  const lowerGroups = new Map<string, Set<string>>();
  for (const v of nonNull) {
    const k = String(v);
    distinct.set(k, (distinct.get(k) ?? 0) + 1);
    if (typeof v === 'string') {
      const lk = v.trim().toLowerCase();
      if (!lowerGroups.has(lk)) lowerGroups.set(lk, new Set());
      lowerGroups.get(lk)!.add(v.trim());
    }
  }
  const caseVariantGroups = [...lowerGroups.values()].filter((s) => s.size > 1).length;
  const distinctCount = distinct.size;

  // Semantic role
  let semanticRole: SemanticRole;
  if (inferredType === 'date') semanticRole = 'date';
  else if (ID_NAME.test(normalizedName) || canonicalField === 'retailer_id') semanticRole = 'identifier';
  else if (inferredType === 'integer' || inferredType === 'decimal') semanticRole = 'measure';
  else if (distinctCount <= Math.max(50, rowCount * 0.2)) semanticRole = 'dimension';
  else semanticRole = 'text';

  const isSensitive = SENSITIVE_NAME.test(sourceName) || (canonicalField !== null && SALES_FINANCIAL_FIELDS.includes(canonicalField));

  // Stats
  const stats: Record<string, unknown> = {};
  if (inferredType === 'integer' || inferredType === 'decimal') {
    let sum = 0;
    let min = Infinity;
    let max = -Infinity;
    let neg = 0;
    let zero = 0;
    let n = 0;
    let sq = 0;
    for (const v of nonNull) {
      const p = parseNumber(v);
      if (!p) continue;
      n++;
      sum += p.value;
      sq += p.value * p.value;
      if (p.value < min) min = p.value;
      if (p.value > max) max = p.value;
      if (p.value < 0) neg++;
      if (p.value === 0) zero++;
    }
    const mean = n ? sum / n : 0;
    stats.min = n ? min : null;
    stats.max = n ? max : null;
    stats.sum = round4(sum);
    stats.mean = round4(mean);
    stats.stddev = n > 1 ? round4(Math.sqrt(Math.max(0, sq / n - mean * mean))) : 0;
    stats.negativeCount = neg;
    stats.zeroCount = zero;
  } else if (inferredType === 'date') {
    const iso = nonNull
      .map((v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v.trim()) ? v.trim().slice(0, 10) : null))
      .filter((x): x is string => !!x)
      .sort();
    stats.min = iso[0] ?? null;
    stats.max = iso[iso.length - 1] ?? null;
    stats.formats = dateFormats;
  }
  if (semanticRole === 'dimension' || inferredType === 'string' || inferredType === 'boolean') {
    stats.topValues = [...distinct.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([value, count]) => ({ value, count }));
  }

  const sampleValues = [...new Set(nonNull.slice(0, 200).map((v) => v))].slice(0, 5);
  return {
    position,
    sourceName,
    normalizedName,
    inferredType,
    semanticRole,
    canonicalField,
    isSensitive,
    nullCount,
    nonNullCount,
    distinctCount,
    invalidCount,
    whitespaceCount,
    numericTextCount,
    caseVariantGroups,
    dateFormats,
    stats,
    sampleValues,
  };
}

function pct(n: number, d: number) {
  return d ? `${((n / d) * 100).toFixed(1)}%` : '0%';
}

function buildFindings(p: DatasetProfile): QualityFinding[] {
  const f: QualityFinding[] = [];
  const isSales = p.classification.type === 'beverage_sales';
  for (const c of p.columns) {
    const required = isSales && c.canonicalField !== null && SALES_REQUIRED_FIELDS.includes(c.canonicalField);
    if (c.nullCount > 0) {
      f.push({
        checkType: 'missing_values',
        severity: required ? 'ERROR' : c.nullCount / Math.max(1, p.rowCount) > 0.05 ? 'WARNING' : 'INFO',
        columnName: c.sourceName,
        affectedRows: c.nullCount,
        message: `${c.nullCount} missing value(s) in "${c.sourceName}" (${pct(c.nullCount, p.rowCount)})${required ? ' — required field; rows will be quarantined' : ''}`,
        details: { required },
      });
    }
    if (c.invalidCount > 0) {
      f.push({
        checkType: c.inferredType === 'date' ? 'invalid_dates' : 'invalid_values',
        severity: required ? 'ERROR' : 'WARNING',
        columnName: c.sourceName,
        affectedRows: c.invalidCount,
        message: `${c.invalidCount} value(s) in "${c.sourceName}" do not match inferred type ${c.inferredType}`,
        details: { inferredType: c.inferredType },
      });
    }
    if (c.numericTextCount > 0) {
      f.push({
        checkType: 'numeric_inconsistency',
        severity: 'WARNING',
        columnName: c.sourceName,
        affectedRows: c.numericTextCount,
        message: `${c.numericTextCount} numeric value(s) in "${c.sourceName}" are stored as formatted text (currency, separators or %)`,
        details: {},
      });
    }
    const nonIso = Object.entries(c.dateFormats).filter(([k]) => k !== 'iso');
    if (c.inferredType === 'date' && nonIso.length) {
      const ambiguous = c.dateFormats.ambiguous_slash ?? 0;
      f.push({
        checkType: 'date_format',
        severity: ambiguous ? 'WARNING' : 'INFO',
        columnName: c.sourceName,
        affectedRows: nonIso.reduce((a, [, n]) => a + (n ?? 0), 0),
        message: `"${c.sourceName}" uses non-ISO date formats (${nonIso.map(([k, n]) => `${k}: ${n}`).join(', ')})${ambiguous ? ' — day/month order is ambiguous' : ''}`,
        details: { formats: c.dateFormats },
      });
    }
    if (c.whitespaceCount > 0) {
      f.push({
        checkType: 'whitespace',
        severity: 'INFO',
        columnName: c.sourceName,
        affectedRows: c.whitespaceCount,
        message: `${c.whitespaceCount} value(s) in "${c.sourceName}" have leading/trailing whitespace`,
        details: {},
      });
    }
    if (c.caseVariantGroups > 0) {
      f.push({
        checkType: 'case_variants',
        severity: 'WARNING',
        columnName: c.sourceName,
        affectedRows: c.caseVariantGroups,
        message: `${c.caseVariantGroups} category value(s) in "${c.sourceName}" appear with inconsistent capitalization`,
        details: {},
      });
    }
    const neg = (c.stats.negativeCount as number) ?? 0;
    if (isSales && neg > 0 && c.canonicalField && ['price_per_unit', 'units_sold', 'total_sales'].includes(c.canonicalField)) {
      f.push({
        checkType: 'negative_values',
        severity: 'ERROR',
        columnName: c.sourceName,
        affectedRows: neg,
        message: `${neg} negative value(s) in "${c.sourceName}" violate the non-negative constraint`,
        details: {},
      });
    }
  }
  if (p.duplicateRowCount > 0) {
    f.push({
      checkType: 'duplicates',
      severity: 'WARNING',
      columnName: null,
      affectedRows: p.duplicateRowCount,
      message: `${p.duplicateRowCount} row(s) are exact duplicates of an earlier row. Duplicates are kept unless a DEDUPLICATE rule is explicitly accepted.`,
      details: { sampleRowNumbers: p.duplicateRowSamples },
    });
  }
  if (p.crossField.totalMismatch > 0) {
    f.push({
      checkType: 'cross_field_total',
      severity: 'ERROR',
      columnName: null,
      affectedRows: p.crossField.totalMismatch,
      message: `${p.crossField.totalMismatch} row(s) where Total Sales ≠ Price per Unit × Units Sold (tolerance 0.02). These rows cannot be loaded and will be quarantined.`,
      details: {},
    });
  }
  if (p.crossField.marginMismatch > 0) {
    f.push({
      checkType: 'cross_field_margin',
      severity: 'WARNING',
      columnName: null,
      affectedRows: p.crossField.marginMismatch,
      message: `${p.crossField.marginMismatch} row(s) where the source Operating Margin differs from Operating Profit ÷ Total Sales by more than 0.5 pp. Reports use the recomputed margin.`,
      details: {},
    });
  }
  if (p.potentialKeys.length) {
    f.push({
      checkType: 'potential_keys',
      severity: 'INFO',
      columnName: null,
      affectedRows: 0,
      message: `Potential unique key column(s): ${p.potentialKeys.join(', ')}`,
      details: { columns: p.potentialKeys },
    });
  }
  f.push({
    checkType: 'classification',
    severity: 'INFO',
    columnName: null,
    affectedRows: 0,
    message:
      p.classification.type === 'beverage_sales'
        ? `Recognized as Beverage Sales dataset (${(p.classification.confidence * 100).toFixed(0)}% of required fields matched). It will be loaded into the normalized 3NF sales model.`
        : `Not a recognized domain (${(p.classification.confidence * 100).toFixed(0)}% of sales fields matched). It will be stored in generic dataset storage with a generic dashboard.`,
    details: p.classification.evidence,
  });
  return f;
}

// ───────────────────────── Streaming profiler ─────────────────────────
//
// Same results as profileDataset, computed one chunk of rows at a time so large files never need
// all rows in memory. Memory is bounded by two limits; up to them every figure is exact:
//   PROFILE_DISTINCT_LIMIT  distinct values tracked per column (default 200,000). Past it the
//                           distinct count is a HyperLogLog estimate (~1% error) and top values /
//                           case variants come from the tracked values.
//   PROFILE_DUPLICATE_LIMIT rows remembered for duplicate detection (default 2,000,000), as 128-bit
//                           hashes. Past it, later rows are only compared with the remembered ones.

const envLimit = (v: string | undefined, d: number) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
export const PROFILE_DISTINCT_LIMIT = envLimit(process.env.PROFILE_DISTINCT_LIMIT, 200_000);
export const PROFILE_DUPLICATE_LIMIT = envLimit(process.env.PROFILE_DUPLICATE_LIMIT, 2_000_000);

// 128-bit hash kept as a 16-character one-byte string (smallest V8 string form for a Set/Map key).
const rowHash = (s: string) => createHash('md5').update(s).digest().toString('latin1');

/** HyperLogLog (2^14 registers, 16 KB) over a 32-bit FNV-1a hash with a murmur finalizer. */
class DistinctEstimator {
  private reg = new Uint8Array(16384);
  add(s: string) {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
    h ^= h >>> 16;
    h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
    const idx = h >>> 18;
    const rho = Math.min(19, Math.clz32((h << 14) | 0x2000) + 1);
    if (rho > this.reg[idx]) this.reg[idx] = rho;
  }
  estimate(): number {
    const m = 16384;
    let sum = 0;
    let zeros = 0;
    for (let i = 0; i < m; i++) {
      sum += 2 ** -this.reg[i];
      if (this.reg[i] === 0) zeros++;
    }
    const e = ((0.7213 / (1 + 1.079 / m)) * m * m) / sum;
    return e <= 2.5 * m && zeros ? m * Math.log(m / zeros) : e;
  }
}

class ColumnAccumulator {
  readonly canonicalField: SalesCanonicalField | null;
  private readonly dateNamed: boolean;
  nullCount = 0;
  nonNullCount = 0;
  whitespaceCount = 0;
  numOk = 0;
  intOk = 0;
  numericTextCount = 0;
  dateOk = 0;
  boolOk = 0;
  dateFormats: Partial<Record<DateFormat, number>> = {};
  distinct = new Map<string, number>();
  distinctCapped = false;
  /** lower-cased value → its first spelling, or null once a second spelling was seen (a case-variant group). */
  lowerGroups = new Map<string, string | null>();
  hll = new DistinctEstimator();
  n = 0;
  sum = 0;
  sq = 0;
  min = Infinity;
  max = -Infinity;
  neg = 0;
  zero = 0;
  isoMin: string | null = null;
  isoMax: string | null = null;
  samples: Cell[] = [];

  constructor(
    readonly sourceName: string,
    readonly position: number,
  ) {
    this.canonicalField = canonicalFor(sourceName);
    this.dateNamed = /date|day|time|period/i.test(sourceName) || this.canonicalField === 'invoice_date';
  }

  add(v: Cell) {
    if (isNullLike(v)) {
      this.nullCount++;
      return;
    }
    this.nonNullCount++;
    if (typeof v === 'string' && v !== v.trim()) this.whitespaceCount++;
    if (this.samples.length < 200) this.samples.push(v);
    const p = parseNumber(v);
    if (p) {
      this.numOk++;
      if (Number.isInteger(p.value)) this.intOk++;
      if (p.formatted) this.numericTextCount++;
      this.n++;
      this.sum += p.value;
      this.sq += p.value * p.value;
      if (p.value < this.min) this.min = p.value;
      if (p.value > this.max) this.max = p.value;
      if (p.value < 0) this.neg++;
      if (p.value === 0) this.zero++;
    }
    const df = detectDateFormat(v, this.dateNamed);
    if (df) {
      this.dateOk++;
      this.dateFormats[df] = (this.dateFormats[df] ?? 0) + 1;
    }
    if (parseBoolean(v) !== null && typeof v !== 'number') this.boolOk++;
    const k = String(v);
    this.hll.add(k);
    const c = this.distinct.get(k);
    if (c !== undefined) this.distinct.set(k, c + 1);
    else if (this.distinct.size < PROFILE_DISTINCT_LIMIT) this.distinct.set(k, 1);
    else this.distinctCapped = true;
    if (typeof v === 'string') {
      const t = v.trim();
      const lk = t.toLowerCase();
      const g = this.lowerGroups.get(lk);
      if (g === undefined) {
        if (this.lowerGroups.size < PROFILE_DISTINCT_LIMIT) this.lowerGroups.set(lk, t);
      } else if (g !== null && g !== t) this.lowerGroups.set(lk, null);
      if (/^\d{4}-\d{2}-\d{2}/.test(t)) {
        const d = t.slice(0, 10);
        if (this.isoMin === null || d < this.isoMin) this.isoMin = d;
        if (this.isoMax === null || d > this.isoMax) this.isoMax = d;
      }
    }
  }

  get distinctCount(): number {
    return this.distinctCapped ? Math.max(this.distinct.size, Math.round(this.hll.estimate())) : this.distinct.size;
  }

  /** Mirrors profileColumn() decision for decision. */
  finish(normalizedName: string, rowCount: number): ColumnProfile {
    const { nonNullCount, numOk, intOk, dateOk, boolOk, dateFormats, canonicalField, sourceName } = this;
    const th = Math.max(1, Math.ceil(nonNullCount * 0.95));
    let inferredType: ColumnType;
    let validCount: number;
    if (nonNullCount === 0) {
      inferredType = 'empty';
      validCount = 0;
    } else if (dateOk >= th && (this.dateNamed || !dateFormats.excel_serial)) {
      inferredType = 'date';
      validCount = dateOk;
    } else if (numOk >= th) {
      inferredType = intOk === numOk ? 'integer' : 'decimal';
      validCount = numOk;
    } else if (boolOk >= th) {
      inferredType = 'boolean';
      validCount = boolOk;
    } else {
      inferredType = 'string';
      validCount = nonNullCount;
    }
    const distinctCount = this.distinctCount;
    let caseVariantGroups = 0;
    for (const g of this.lowerGroups.values()) if (g === null) caseVariantGroups++;
    let semanticRole: SemanticRole;
    if (inferredType === 'date') semanticRole = 'date';
    else if (ID_NAME.test(normalizedName) || canonicalField === 'retailer_id') semanticRole = 'identifier';
    else if (inferredType === 'integer' || inferredType === 'decimal') semanticRole = 'measure';
    else if (distinctCount <= Math.max(50, rowCount * 0.2)) semanticRole = 'dimension';
    else semanticRole = 'text';
    const isSensitive = SENSITIVE_NAME.test(sourceName) || (canonicalField !== null && SALES_FINANCIAL_FIELDS.includes(canonicalField));
    const stats: Record<string, unknown> = {};
    if (inferredType === 'integer' || inferredType === 'decimal') {
      const mean = this.n ? this.sum / this.n : 0;
      stats.min = this.n ? this.min : null;
      stats.max = this.n ? this.max : null;
      stats.sum = round4(this.sum);
      stats.mean = round4(mean);
      stats.stddev = this.n > 1 ? round4(Math.sqrt(Math.max(0, this.sq / this.n - mean * mean))) : 0;
      stats.negativeCount = this.neg;
      stats.zeroCount = this.zero;
    } else if (inferredType === 'date') {
      stats.min = this.isoMin;
      stats.max = this.isoMax;
      stats.formats = dateFormats;
    }
    if (semanticRole === 'dimension' || inferredType === 'string' || inferredType === 'boolean') {
      stats.topValues = [...this.distinct.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([value, count]) => ({ value, count }));
    }
    if (this.distinctCapped) stats.distinctApproximate = true;
    return {
      position: this.position,
      sourceName,
      normalizedName,
      inferredType,
      semanticRole,
      canonicalField,
      isSensitive,
      nullCount: this.nullCount,
      nonNullCount,
      distinctCount,
      invalidCount: nonNullCount - validCount,
      whitespaceCount: this.whitespaceCount,
      numericTextCount: this.numericTextCount,
      caseVariantGroups,
      dateFormats,
      stats,
      sampleValues: [...new Set(this.samples)].slice(0, 5),
    };
  }

  /** For a column past the distinct limit: no repeat among tracked values and the estimate ≈ row count. */
  looksUnique(rowCount: number): boolean {
    if (!this.distinctCapped) return this.distinct.size === rowCount;
    for (const c of this.distinct.values()) if (c > 1) return false;
    return Math.abs(this.hll.estimate() - rowCount) <= rowCount * 0.02;
  }
}

export class StreamingProfiler {
  private cols: ColumnAccumulator[];
  private rowCount = 0;
  private seen = new Set<string>();
  private duplicatesCapped = false;
  private duplicateRowCount = 0;
  private duplicateRowSamples: number[] = [];
  private cross = { totalMismatch: 0, marginMismatch: 0, negativeValues: 0, checkedRows: 0 };
  private failing = 0;
  private ix: (f: SalesCanonicalField) => number;

  constructor(private readonly headers: string[]) {
    this.cols = headers.map((h, i) => new ColumnAccumulator(h, i));
    const firstPos = new Map<SalesCanonicalField, number>();
    for (const c of this.cols) if (c.canonicalField && !firstPos.has(c.canonicalField)) firstPos.set(c.canonicalField, c.position);
    this.ix = (f) => firstPos.get(f) ?? -1;
  }

  add(rows: ExtractedRow[]) {
    const [pi, ui, ti, oi, mi] = (['price_per_unit', 'units_sold', 'total_sales', 'operating_profit', 'operating_margin'] as SalesCanonicalField[]).map(this.ix);
    for (const r of rows) {
      this.rowCount++;
      for (let i = 0; i < this.cols.length; i++) this.cols[i].add(r.values[i] ?? null);
      const key = rowHash(JSON.stringify(r.values));
      if (this.seen.has(key)) {
        this.duplicateRowCount++;
        if (this.duplicateRowSamples.length < 20) this.duplicateRowSamples.push(r.rowNumber);
      } else if (this.seen.size < PROFILE_DUPLICATE_LIMIT) this.seen.add(key);
      else this.duplicatesCapped = true;
      // Cross-field checks (used only if the dataset is classified as sales, as in profileDataset)
      const p = parseNumber(r.values[pi] ?? null)?.value;
      const u = parseNumber(r.values[ui] ?? null)?.value;
      const t = parseNumber(r.values[ti] ?? null)?.value;
      const o = parseNumber(r.values[oi] ?? null)?.value;
      if (pi < 0 || ui < 0 || ti < 0 || p === undefined || u === undefined || t === undefined) continue;
      this.cross.checkedRows++;
      let fails = false;
      if (Math.abs(t - p * u) > 0.02) {
        this.cross.totalMismatch++;
        fails = true;
      }
      if (p < 0 || u < 0 || t < 0) {
        this.cross.negativeValues++;
        fails = true;
      }
      if (fails) this.failing++;
      if (mi >= 0 && o !== undefined && t !== 0) {
        const m = parseNumber(r.values[mi] ?? null)?.value;
        if (m !== undefined && Math.abs(m - o / t) > 0.005) this.cross.marginMismatch++;
      }
    }
  }

  finish(): DatasetProfile {
    const rowCount = this.rowCount;
    const usedNames = new Set<string>();
    const columns = this.cols.map((acc, idx) => {
      const h = this.headers[idx];
      let nn = normalizeName(h);
      let i = 2;
      while (usedNames.has(nn)) nn = `${normalizeName(h)}_${i++}`;
      usedNames.add(nn);
      return acc.finish(nn, rowCount);
    });
    const potentialKeys = columns.filter((c, i) => rowCount > 0 && c.nullCount === 0 && this.cols[i].looksUnique(rowCount)).map((c) => c.sourceName);

    const mapped = new Map<SalesCanonicalField, ColumnProfile>();
    for (const c of columns) if (c.canonicalField && !mapped.has(c.canonicalField)) mapped.set(c.canonicalField, c);
    const typeOk = (f: SalesCanonicalField, c: ColumnProfile) =>
      NUMERIC_FIELDS.includes(f) ? c.inferredType === 'integer' || c.inferredType === 'decimal' : f === 'invoice_date' ? c.inferredType === 'date' : true;
    const matchedRequired = SALES_REQUIRED_FIELDS.filter((f) => mapped.has(f) && typeOk(f, mapped.get(f)!));
    const missingRequired = SALES_REQUIRED_FIELDS.filter((f) => !matchedRequired.includes(f));
    const classification = {
      type: (missingRequired.length === 0 ? 'beverage_sales' : 'generic') as 'beverage_sales' | 'generic',
      confidence: round4(matchedRequired.length / SALES_REQUIRED_FIELDS.length),
      evidence: {
        method: 'deterministic header-synonym + type matching (no AI service configured)',
        matched: Object.fromEntries([...mapped.entries()].map(([f, c]) => [f, c.sourceName])),
        matchedRequired,
        missingRequired,
      } as Record<string, unknown>,
    };
    if (classification.type !== 'beverage_sales') for (const c of columns) c.canonicalField = null;
    const isSales = classification.type === 'beverage_sales';
    const crossField = isSales ? { ...this.cross } : { totalMismatch: 0, marginMismatch: 0, negativeValues: 0, checkedRows: 0 };
    const failing = isSales ? this.failing : 0;

    const totalCells = rowCount * columns.length;
    const nullCells = columns.reduce((a, c) => a + c.nullCount, 0);
    const nonNullCells = totalCells - nullCells;
    const invalidCells = columns.reduce((a, c) => a + c.invalidCount, 0);
    const completeness = totalCells ? 1 - nullCells / totalCells : 1;
    const validity = nonNullCells ? 1 - invalidCells / nonNullCells : 1;
    const uniqueness = rowCount ? 1 - this.duplicateRowCount / rowCount : 1;
    const consistency = crossField.checkedRows ? 1 - failing / crossField.checkedRows : 1;
    const score = 100 * (0.35 * completeness + 0.35 * validity + 0.15 * uniqueness + 0.15 * consistency);
    const distinctColumns = columns.filter((_c, i) => this.cols[i].distinctCapped).map((c) => c.sourceName);
    const profile: DatasetProfile = {
      rowCount,
      columnCount: columns.length,
      columns,
      duplicateRowCount: this.duplicateRowCount,
      duplicateRowSamples: this.duplicateRowSamples,
      potentialKeys,
      classification,
      crossField,
      metrics: {
        completeness: round4(completeness),
        validity: round4(validity),
        uniqueness: round4(uniqueness),
        consistency: round4(consistency),
        score: Math.round(score * 10) / 10,
        formula: QUALITY_FORMULA,
      },
      findings: [],
      ...(distinctColumns.length || this.duplicatesCapped ? { approximate: { distinctColumns, duplicates: this.duplicatesCapped } } : {}),
    };
    profile.findings = buildFindings(profile);
    return profile;
  }
}
