import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import {
  readWorkbook,
  summarizeWorkbook,
  extractSheet,
  profileDataset,
  suggestRules,
  applyRules,
  toWorkingRows,
  verifyFileSignature,
  parseNumber,
  toIsoDate,
  prepareSalesRecords,
  type RuleSpec,
} from '@dataflow/etl-engine';
import { sanitizeExportCell, computeProgress } from '@dataflow/shared';

const fx = (f: string) => join(__dirname, '..', 'fixtures', f);
const expected = JSON.parse(readFileSync(fx('beverage_sales_expected.json'), 'utf8'));

describe('file signature validation', () => {
  it('accepts real xlsx and rejects renamed text', () => {
    expect(verifyFileSignature(readFileSync(fx('beverage_sales_sample.xlsx')), 'xlsx').ok).toBe(true);
    expect(verifyFileSignature(Buffer.from('<html>evil</html>'), 'xlsx').ok).toBe(false);
    expect(verifyFileSignature(Buffer.from([0x4d, 0x5a, 0x00, 0x00]), 'csv').ok).toBe(false);
  });
});

describe('value parsing', () => {
  it('parses numbers losslessly and flags formatted text', () => {
    expect(parseNumber('1234.5')).toEqual({ value: 1234.5, formatted: false });
    expect(parseNumber('$1,234.50')).toEqual({ value: 1234.5, formatted: true });
    expect(parseNumber('45%')?.value).toBeCloseTo(0.45);
    expect(parseNumber('(12)')?.value).toBe(-12);
    expect(parseNumber('abc')).toBeNull();
  });
  it('standardizes dates', () => {
    expect(toIsoDate(44562, 'auto')).toBe('2022-01-01');
    expect(toIsoDate('1/31/2022', 'mdy')).toBe('2022-01-31');
    expect(toIsoDate('31/01/2022', 'auto')).toBe('2022-01-31');
    expect(toIsoDate('2022-02-30', 'iso')).toBeNull();
  });
});

describe('workbook parsing (report-style layout)', () => {
  const wb = readWorkbook(fx('beverage_sales_sample.xlsx'), 'xlsx');
  it('discovers sheets and detects the header row below the title', () => {
    const sheets = summarizeWorkbook(wb);
    expect(sheets.map((s) => s.name)).toEqual(['Data', 'Notes']);
    const data = sheets[0];
    expect(data.headerRow).toBe(3);
    expect(data.headers[0]).toBe('Retailer');
    expect(data.headers).toHaveLength(12);
    expect(data.dataRowCount).toBe(expected.sourceRows);
  });
  it('extracts rows with original row numbers and ISO dates', () => {
    const ex = extractSheet(wb, 'Data');
    expect(ex.rows).toHaveLength(expected.sourceRows);
    expect(ex.rows[0].rowNumber).toBe(4);
    expect(String(ex.rows[0].values[2])).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('profiling, classification and transformation', () => {
  const wb = readWorkbook(fx('beverage_sales_sample.xlsx'), 'xlsx');
  const ex = extractSheet(wb, 'Data');
  const profile = profileDataset(ex.headers, ex.rows);

  it('classifies the beverage sales dataset deterministically', () => {
    expect(profile.classification.type).toBe('beverage_sales');
    expect(profile.classification.confidence).toBe(1);
    const byName = Object.fromEntries(profile.columns.map((c) => [c.sourceName, c]));
    expect(byName['Invoice Date'].inferredType).toBe('date');
    expect(byName['Units Sold'].inferredType).toBe('integer');
    expect(byName['Total Sales'].inferredType).toBe('decimal');
    expect(byName['Total Sales'].isSensitive).toBe(true);
    expect(byName['City'].nullCount).toBe(2);
    expect(byName['Retailer'].whitespaceCount).toBe(2);
  });

  it('computes documented quality metrics', () => {
    const m = profile.metrics;
    expect(m.score).toBeGreaterThan(90);
    expect(m.score).toBeLessThanOrEqual(100);
    expect(profile.crossField.totalMismatch).toBe(1);
    expect(profile.findings.some((f) => f.checkType === 'cross_field_total')).toBe(true);
  });

  it('suggests rules and applies them identically to preview and load', () => {
    const suggested = suggestRules(profile);
    expect(suggested.some((r) => r.ruleType === 'TRIM')).toBe(true);
    expect(suggested.some((r) => r.ruleType === 'NULL_HANDLING')).toBe(true);
    const rules: RuleSpec[] = suggested.map((r, i) => ({ id: `r${i}`, ruleType: r.ruleType, columnName: r.columnName, params: r.params, orderIndex: r.orderIndex }));
    const columns = profile.columns.map((c) => ({ normalizedName: c.normalizedName, sourceName: c.sourceName, inferredType: c.inferredType, canonicalField: c.canonicalField }));
    const result = applyRules(columns, toWorkingRows(columns, ex.rows), rules);
    expect(result.rejected).toHaveLength(expected.quarantined);
    expect(result.rows).toHaveLength(expected.loadableRows);
    const stage = new Map(result.rows.map((r, i) => [r.rowNumber, i + 1]));
    const prepared = prepareSalesRecords(result.rows, result.outputColumns, stage);
    expect(prepared.rejected).toHaveLength(0);
    const total = prepared.records.reduce((a, r) => a + r.total, 0);
    expect(Math.round(total * 100) / 100).toBeCloseTo(expected.totalSales, 2);
  });

  it('quarantines formatted financial text unless an explicit CAST is accepted', () => {
    const csvWb = readWorkbook(fx('beverage_sales_sample.csv'), 'csv');
    const cx = extractSheet(csvWb, csvWb.SheetNames[0]);
    const p = profileDataset(cx.headers, cx.rows);
    expect(p.classification.type).toBe('beverage_sales');
    const cols = p.columns.map((c) => ({ normalizedName: c.normalizedName, sourceName: c.sourceName, inferredType: c.inferredType, canonicalField: c.canonicalField }));
    // Without DATE_STANDARDIZE, M/D/YYYY strings are not loadable
    const noRules = applyRules(cols, toWorkingRows(cols, cx.rows), []);
    const prepared = prepareSalesRecords(noRules.rows, noRules.outputColumns, new Map(noRules.rows.map((r, i) => [r.rowNumber, i])));
    expect(prepared.records).toHaveLength(0);
    const dateRule = suggestRules(p).find((r) => r.ruleType === 'DATE_STANDARDIZE')!;
    expect(dateRule).toBeTruthy();
    const withDate = applyRules(cols, toWorkingRows(cols, cx.rows), [{ id: 'd', ruleType: dateRule.ruleType, columnName: dateRule.columnName, params: dateRule.params, orderIndex: 0 }]);
    const prepared2 = prepareSalesRecords(withDate.rows, withDate.outputColumns, new Map(withDate.rows.map((r, i) => [r.rowNumber, i])));
    expect(prepared2.records.length).toBe(expected.loadableRows);
  });

  it('classifies unknown datasets as generic', () => {
    const g = readWorkbook(fx('generic_inventory_sample.xlsx'), 'xlsx');
    const gx = extractSheet(g, 'Inventory');
    const gp = profileDataset(gx.headers, gx.rows);
    expect(gp.classification.type).toBe('generic');
    expect(gp.potentialKeys).toContain('SKU Code');
  });
});

describe('shared helpers', () => {
  it('neutralizes spreadsheet formula injection', () => {
    expect(sanitizeExportCell('=HYPERLINK("x")')).toBe(`'=HYPERLINK("x")`);
    expect(sanitizeExportCell('@SUM(A1)')).toBe(`'@SUM(A1)`);
    expect(sanitizeExportCell(-5)).toBe(-5);
    expect(sanitizeExportCell('Walmart')).toBe('Walmart');
  });
  it('derives progress from stage weights', () => {
    expect(computeProgress('UPLOAD', 0, true)).toBe(5);
    expect(computeProgress('EXTRACT', 0.5, false)).toBe(18);
    expect(computeProgress('DASHBOARD', 0, true)).toBe(100);
  });
});
