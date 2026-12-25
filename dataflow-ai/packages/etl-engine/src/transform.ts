import type { RuleType, SalesCanonicalField } from '@dataflow/shared';
import { ruleParamsSchema } from '@dataflow/shared';
import type { Cell } from './parse';
import { isNullLike, parseBoolean, parseNumber, titleCase, toIsoDate } from './values';
import { RULE_ORDER } from './rules';

export interface WorkingRow {
  rowNumber: number;
  data: Record<string, Cell>;
}

export interface RuleSpec {
  id: string;
  ruleType: RuleType;
  columnName: string | null;
  params: Record<string, unknown>;
  orderIndex: number;
}

export interface ColumnMeta {
  normalizedName: string;
  sourceName: string;
  inferredType: string;
  canonicalField: SalesCanonicalField | null;
}

export interface Rejection {
  rowNumber: number;
  reason: string;
  ruleId?: string;
  data: Record<string, Cell>;
}

export interface TransformResult {
  rows: WorkingRow[];
  rejected: Rejection[];
  flagged: { rowNumber: number; reason: string }[];
  ruleStats: Record<string, { affected: number; rejected: number }>;
  /** final output column names (after RENAME / DERIVED) mapped to their origin */
  outputColumns: { name: string; from: string | null; type: string; canonicalField: SalesCanonicalField | null }[];
}

export function toWorkingRows(columns: ColumnMeta[], rows: { rowNumber: number; values: Cell[] }[]): WorkingRow[] {
  return rows.map((r) => {
    const data: Record<string, Cell> = {};
    columns.forEach((c, i) => (data[c.normalizedName] = r.values[i] ?? null));
    return { rowNumber: r.rowNumber, data };
  });
}

export function sortRules(rules: RuleSpec[]): RuleSpec[] {
  return [...rules].sort((a, b) => {
    const d = RULE_ORDER.indexOf(a.ruleType) - RULE_ORDER.indexOf(b.ruleType);
    return d !== 0 ? d : a.orderIndex - b.orderIndex;
  });
}

/** Validates rule params against the shared zod schemas. Throws on invalid params. */
export function validateRuleParams(ruleType: RuleType, params: unknown) {
  return ruleParamsSchema[ruleType].parse(params ?? {});
}

/**
 * Applies accepted rules in canonical order. Pure function: used both for before/after previews
 * and by the ETL worker, so preview and execution behave identically.
 */
export function applyRules(columns: ColumnMeta[], input: WorkingRow[], rules: RuleSpec[]): TransformResult {
  const ruleStats: TransformResult['ruleStats'] = {};
  const rejected: Rejection[] = [];
  const flagged: TransformResult['flagged'] = [];
  let rows: WorkingRow[] = input.map((r) => ({ rowNumber: r.rowNumber, data: { ...r.data } }));
  const outCols: TransformResult['outputColumns'] = columns.map((c) => ({ name: c.normalizedName, from: c.normalizedName, type: c.inferredType, canonicalField: c.canonicalField }));
  const canon = new Map(columns.filter((c) => c.canonicalField).map((c) => [c.canonicalField!, c.normalizedName]));

  const reject = (row: WorkingRow, reason: string, ruleId: string) => {
    rejected.push({ rowNumber: row.rowNumber, reason, ruleId, data: row.data });
    ruleStats[ruleId].rejected++;
  };

  for (const rule of sortRules(rules)) {
    ruleStats[rule.id] = { affected: 0, rejected: 0 };
    const col = rule.columnName;
    const p = rule.params as Record<string, any>;
    const kept: WorkingRow[] = [];

    switch (rule.ruleType) {
      case 'TRIM':
        for (const r of rows) {
          const v = r.data[col!];
          if (typeof v === 'string' && v !== v.trim()) {
            r.data[col!] = v.trim() === '' ? null : v.trim();
            ruleStats[rule.id].affected++;
          }
        }
        continue;
      case 'NULL_HANDLING': {
        const tokens = new Set(((p.nullTokens as string[]) ?? []).map((t) => t.toLowerCase()));
        for (const r of rows) {
          const v = r.data[col!];
          const isNull = isNullLike(v) || (typeof v === 'string' && tokens.has(v.trim().toLowerCase()));
          if (!isNull) {
            kept.push(r);
            continue;
          }
          ruleStats[rule.id].affected++;
          if (p.strategy === 'reject_row') reject(r, `Missing required value in "${col}"`, rule.id);
          else {
            r.data[col!] = p.strategy === 'fill_value' ? (p.fillValue ?? null) : null;
            kept.push(r);
          }
        }
        rows = kept;
        continue;
      }
      case 'CATEGORICAL_NORMALIZE':
        for (const r of rows) {
          const v = r.data[col!];
          if (typeof v !== 'string') continue;
          let nv = v;
          if (p.mode === 'title_case') nv = titleCase(v);
          else if (p.mode === 'upper') nv = v.toUpperCase();
          else if (p.mode === 'lower') nv = v.toLowerCase();
          else if (p.mode === 'map' && p.mapping && Object.prototype.hasOwnProperty.call(p.mapping, v)) nv = String(p.mapping[v]);
          if (nv !== v) {
            r.data[col!] = nv;
            ruleStats[rule.id].affected++;
          }
        }
        continue;
      case 'CAST':
        for (const r of rows) {
          const v = r.data[col!];
          if (isNullLike(v)) {
            kept.push(r);
            continue;
          }
          let nv: Cell = v;
          let ok = true;
          if (p.to === 'integer' || p.to === 'decimal') {
            const n = parseNumber(v);
            ok = !!n && (p.to === 'decimal' || Number.isInteger(n.value));
            if (ok) nv = n!.value;
          } else if (p.to === 'date') {
            nv = toIsoDate(v, 'auto');
            ok = nv !== null;
          } else if (p.to === 'boolean') {
            nv = parseBoolean(v);
            ok = nv !== null;
          } else nv = String(v);
          if (!ok) {
            reject(r, `Cannot convert "${String(v)}" in "${col}" to ${p.to}`, rule.id);
            continue;
          }
          if (nv !== v) ruleStats[rule.id].affected++;
          r.data[col!] = nv;
          kept.push(r);
        }
        rows = kept;
        outCols.forEach((c) => c.name === col && (c.type = p.to));
        continue;
      case 'DATE_STANDARDIZE':
        for (const r of rows) {
          const v = r.data[col!];
          if (isNullLike(v)) {
            kept.push(r);
            continue;
          }
          const iso = toIsoDate(v, p.inputFormat ?? 'auto');
          if (!iso) {
            reject(r, `Invalid date "${String(v)}" in "${col}"`, rule.id);
            continue;
          }
          if (iso !== v) ruleStats[rule.id].affected++;
          r.data[col!] = iso;
          kept.push(r);
        }
        rows = kept;
        outCols.forEach((c) => c.name === col && (c.type = 'date'));
        continue;
      case 'DERIVED': {
        for (const r of rows) {
          const a = parseNumber(r.data[p.left])?.value;
          const b = parseNumber(r.data[p.right])?.value;
          let v: number | null = null;
          if (a !== undefined && b !== undefined) {
            if (p.expression === 'ratio') v = b === 0 ? null : a / b;
            else if (p.expression === 'product') v = a * b;
            else if (p.expression === 'difference') v = a - b;
            else v = a + b;
          }
          r.data[p.name] = v === null ? null : Math.round(v * 1e6) / 1e6;
          ruleStats[rule.id].affected++;
        }
        if (!outCols.some((c) => c.name === p.name)) outCols.push({ name: p.name, from: null, type: 'decimal', canonicalField: null });
        continue;
      }
      case 'VALIDATE': {
        for (const r of rows) {
          let failure: string | null = null;
          if (p.check === 'non_negative') {
            const n = parseNumber(r.data[col!]);
            if (n && n.value < 0) failure = `Negative value ${n.value} in "${col}"`;
          } else if (p.check === 'not_null') {
            if (isNullLike(r.data[col!])) failure = `Missing value in "${col}"`;
          } else if (p.check === 'valid_date') {
            if (!isNullLike(r.data[col!]) && !toIsoDate(r.data[col!], 'iso')) failure = `Invalid date in "${col}"`;
          } else if (p.check === 'total_equals_price_x_units') {
            const pr = parseNumber(r.data[canon.get('price_per_unit') ?? ''])?.value;
            const u = parseNumber(r.data[canon.get('units_sold') ?? ''])?.value;
            const t = parseNumber(r.data[canon.get('total_sales') ?? ''])?.value;
            const tol = (p.tolerance as number) ?? 0.02;
            if (pr !== undefined && u !== undefined && t !== undefined && Math.abs(t - pr * u) > tol)
              failure = `Total Sales ${t} ≠ Price ${pr} × Units ${u} (tolerance ${tol})`;
          } else if (p.check === 'margin_consistent') {
            const o = parseNumber(r.data[canon.get('operating_profit') ?? ''])?.value;
            const t = parseNumber(r.data[canon.get('total_sales') ?? ''])?.value;
            const m = parseNumber(r.data[canon.get('operating_margin') ?? ''])?.value;
            const tol = (p.tolerance as number) ?? 0.005;
            if (o !== undefined && t !== undefined && m !== undefined && t !== 0 && Math.abs(m - o / t) > tol)
              failure = `Source margin ${m} differs from profit/sales ${(o / t).toFixed(4)}`;
          }
          if (!failure) {
            kept.push(r);
            continue;
          }
          ruleStats[rule.id].affected++;
          if (p.action === 'flag') {
            flagged.push({ rowNumber: r.rowNumber, reason: failure });
            kept.push(r);
          } else reject(r, failure, rule.id);
        }
        rows = kept;
        continue;
      }
      case 'DEDUPLICATE': {
        const keys: string[] = p.keyColumns ?? [];
        const seen = new Map<string, number>();
        const ordered = p.keep === 'last' ? [...rows].reverse() : rows;
        for (const r of ordered) {
          const k = JSON.stringify(keys.map((c) => r.data[c] ?? null));
          if (seen.has(k)) {
            ruleStats[rule.id].affected++;
            reject(r, `Duplicate of row ${seen.get(k)}`, rule.id);
          } else {
            seen.set(k, r.rowNumber);
            kept.push(r);
          }
        }
        rows = p.keep === 'last' ? kept.reverse() : kept;
        continue;
      }
      case 'RENAME': {
        const to = String(p.to);
        for (const r of rows) {
          if (col! in r.data) {
            r.data[to] = r.data[col!];
            delete r.data[col!];
          }
        }
        outCols.forEach((c) => c.name === col && (c.name = to));
        ruleStats[rule.id].affected = rows.length;
        continue;
      }
    }
  }
  return { rows, rejected, flagged, ruleStats, outputColumns: outCols };
}
