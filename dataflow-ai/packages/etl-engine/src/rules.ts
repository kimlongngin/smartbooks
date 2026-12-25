import type { RuleType } from '@dataflow/shared';
import type { DatasetProfile } from './profile';

export interface SuggestedRule {
  ruleType: RuleType;
  columnName: string | null; // normalizedName
  params: Record<string, unknown>;
  rationale: string;
  affectedRows: number;
  touchesSensitive: boolean;
  orderIndex: number;
}

/** Canonical execution order; rules of the same type keep insertion order. */
export const RULE_ORDER: RuleType[] = [
  'TRIM',
  'NULL_HANDLING',
  'CATEGORICAL_NORMALIZE',
  'CAST',
  'DATE_STANDARDIZE',
  'DERIVED',
  'VALIDATE',
  'DEDUPLICATE',
  'RENAME',
];

/**
 * Deterministic transformation suggestions derived from the profile. Nothing is applied until the
 * user accepts a rule. Rules touching financial/sensitive columns are flagged.
 */
export function suggestRules(p: DatasetProfile): SuggestedRule[] {
  const out: SuggestedRule[] = [];
  const isSales = p.classification.type === 'beverage_sales';
  const byCanon = new Map(p.columns.filter((c) => c.canonicalField).map((c) => [c.canonicalField!, c]));

  for (const c of p.columns) {
    if (c.whitespaceCount > 0) {
      out.push({
        ruleType: 'TRIM',
        columnName: c.normalizedName,
        params: {},
        rationale: `${c.whitespaceCount} value(s) have leading/trailing spaces that would create duplicate categories.`,
        affectedRows: c.whitespaceCount,
        touchesSensitive: c.isSensitive && c.semanticRole === 'measure',
        orderIndex: 0,
      });
    }
    if (c.caseVariantGroups > 0 && (c.semanticRole === 'dimension' || c.inferredType === 'string')) {
      out.push({
        ruleType: 'CATEGORICAL_NORMALIZE',
        columnName: c.normalizedName,
        params: { mode: 'title_case' },
        rationale: `${c.caseVariantGroups} category value(s) differ only by capitalization; normalizing to Title Case merges them.`,
        affectedRows: c.caseVariantGroups,
        touchesSensitive: false,
        orderIndex: 0,
      });
    }
    if ((c.inferredType === 'integer' || c.inferredType === 'decimal') && c.numericTextCount > 0) {
      out.push({
        ruleType: 'CAST',
        columnName: c.normalizedName,
        params: { to: c.inferredType },
        rationale: `${c.numericTextCount} value(s) are numbers stored as formatted text (e.g. "$1,234" or "45%"). Converting them is required for numeric aggregation. Review: this changes the stored representation of a ${c.isSensitive ? 'financial' : 'numeric'} field.`,
        affectedRows: c.numericTextCount,
        touchesSensitive: c.isSensitive,
        orderIndex: 0,
      });
    }
    const nonIso = Object.entries(c.dateFormats).filter(([k]) => k !== 'iso').reduce((a, [, n]) => a + (n ?? 0), 0);
    if (c.inferredType === 'date' && nonIso > 0) {
      const f = c.dateFormats;
      const inputFormat = f.excel_serial && !f.mdy && !f.dmy && !f.ambiguous_slash ? 'excel_serial' : f.dmy && !f.mdy ? 'dmy' : f.mdy || f.ambiguous_slash ? 'mdy' : 'auto';
      out.push({
        ruleType: 'DATE_STANDARDIZE',
        columnName: c.normalizedName,
        params: { inputFormat },
        rationale: `${nonIso} value(s) are not ISO dates; standardizing to YYYY-MM-DD${f.ambiguous_slash ? ' (day/month order ambiguous — assumed month-first; verify before accepting)' : ''}.`,
        affectedRows: nonIso,
        touchesSensitive: false,
        orderIndex: 0,
      });
    }
    if (isSales && c.canonicalField && c.nullCount > 0 && c.canonicalField !== 'retailer_id' && c.canonicalField !== 'operating_margin') {
      out.push({
        ruleType: 'NULL_HANDLING',
        columnName: c.normalizedName,
        params: { strategy: 'reject_row' },
        rationale: `"${c.sourceName}" is required by the sales model; ${c.nullCount} row(s) with missing values will be quarantined (never imputed).`,
        affectedRows: c.nullCount,
        touchesSensitive: c.isSensitive,
        orderIndex: 0,
      });
    }
  }

  if (isSales) {
    for (const f of ['price_per_unit', 'units_sold', 'total_sales'] as const) {
      const c = byCanon.get(f);
      if (!c) continue;
      out.push({
        ruleType: 'VALIDATE',
        columnName: c.normalizedName,
        params: { check: 'non_negative', action: 'reject_row' },
        rationale: `Database constraint: ${c.sourceName} must be ≥ 0. Violating rows are quarantined.`,
        affectedRows: (c.stats.negativeCount as number) ?? 0,
        touchesSensitive: false,
        orderIndex: 0,
      });
    }
    out.push({
      ruleType: 'VALIDATE',
      columnName: null,
      params: { check: 'total_equals_price_x_units', tolerance: 0.02, action: 'reject_row' },
      rationale: 'Database constraint ck_total_sales: |Total Sales − Price × Units| ≤ 0.02. Violating rows are quarantined, never corrected.',
      affectedRows: p.crossField.totalMismatch,
      touchesSensitive: false,
      orderIndex: 0,
    });
    if (byCanon.has('operating_margin')) {
      out.push({
        ruleType: 'VALIDATE',
        columnName: null,
        params: { check: 'margin_consistent', tolerance: 0.005, action: 'flag' },
        rationale: 'Flags rows whose source Operating Margin disagrees with Operating Profit ÷ Total Sales. Reporting always uses the recomputed margin.',
        affectedRows: p.crossField.marginMismatch,
        touchesSensitive: false,
        orderIndex: 0,
      });
    }
  }

  if (p.duplicateRowCount > 0) {
    out.push({
      ruleType: 'DEDUPLICATE',
      columnName: null,
      params: { keyColumns: p.columns.map((c) => c.normalizedName), keep: 'first' },
      rationale: `${p.duplicateRowCount} exact duplicate row(s) found. Only accept if duplicates are data-entry errors — repeated identical sales can be legitimate. Removed rows are recorded in quarantine.`,
      affectedRows: p.duplicateRowCount,
      touchesSensitive: true,
      orderIndex: 0,
    });
  }

  out.sort((a, b) => RULE_ORDER.indexOf(a.ruleType) - RULE_ORDER.indexOf(b.ruleType));
  out.forEach((r, i) => (r.orderIndex = i));
  return out;
}
