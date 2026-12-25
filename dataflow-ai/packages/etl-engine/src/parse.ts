import * as XLSX from 'xlsx';
import { assertSafeArchive, readZipDirectory } from './zip';
import { readFileSync } from 'node:fs';

export type Cell = string | number | boolean | null;

export interface SheetSummary {
  name: string;
  /** 1-based sheet row index of the detected header row */
  headerRow: number;
  headers: string[];
  dataRowCount: number;
  columnCount: number;
  /** used range, e.g. "B1:M9651" */
  range: string | null;
}

export interface ExtractedRow {
  /** 1-based row number in the original sheet (for quarantine/lineage) */
  rowNumber: number;
  values: Cell[];
}

export interface ExtractedSheet {
  sheetName: string;
  headerRow: number;
  headers: string[];
  rows: ExtractedRow[];
}

export const SUPPORTED_EXTENSIONS = ['xlsx', 'xls', 'csv'] as const;
export type SupportedExtension = (typeof SUPPORTED_EXTENSIONS)[number];

/**
 * Verifies file signature ("magic bytes") matches the declared extension. Prevents e.g. an
 * executable or HTML file renamed to .xlsx from reaching the parser.
 */
export function verifyFileSignature(buf: Buffer, ext: SupportedExtension): { ok: boolean; reason?: string } {
  if (buf.length === 0) return { ok: false, reason: 'File is empty' };
  if (ext === 'xlsx') {
    // OOXML = ZIP container: "PK\x03\x04"
    const ok = buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
    return ok ? { ok } : { ok, reason: 'File is not a valid XLSX (ZIP) container' };
  }
  if (ext === 'xls') {
    // OLE2 Compound File: D0 CF 11 E0 A1 B1 1A E1
    const sig = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
    const ok = sig.every((b, i) => buf[i] === b);
    return ok ? { ok } : { ok, reason: 'File is not a valid legacy XLS (OLE2) document' };
  }
  // CSV: must be text — reject NUL bytes in the first 64KB
  const head = buf.subarray(0, 65536);
  if (head.includes(0x00)) return { ok: false, reason: 'CSV contains binary data' };
  return { ok: true };
}

export interface ReadOptions {
  maxRows?: number;
}

/**
 * Reads a workbook with safe options: formulas are NOT evaluated (cached values only),
 * no VBA/macros, no HTML/rich text, no styles.
 */
export function readWorkbook(path: string, ext: SupportedExtension, opts: ReadOptions = {}): XLSX.WorkBook {
  if (ext === 'xlsx') {
    // Decompression-bomb guard (XLSX_MAX_UNCOMPRESSED_MB / XLSX_MAX_COMPRESSION_RATIO) before inflating anything.
    let entries: ReturnType<typeof readZipDirectory> | null = null;
    try {
      entries = readZipDirectory(path);
    } catch {
      entries = null; // not a readable zip directory: SheetJS reports the problem below
    }
    if (entries) assertSafeArchive(entries);
  }
  const buf = readFileSync(path);
  const common: XLSX.ParsingOptions = {
    type: 'buffer',
    dense: true,
    cellFormula: false,
    cellHTML: false,
    cellText: false,
    cellStyles: false,
    bookVBA: false,
    WTF: false,
    ...(opts.maxRows ? { sheetRows: opts.maxRows + 100 } : {}),
  };
  if (ext === 'csv') {
    // raw: keep every CSV value as the literal string (no implicit number/date coercion)
    return XLSX.read(buf.toString('utf8').replace(/^\uFEFF/, ''), { ...common, type: 'string', raw: true });
  }
  return XLSX.read(buf, { ...common, cellDates: false, cellNF: true });
}

function pad(n: number, w = 2) {
  return String(n).padStart(w, '0');
}

/** Excel serial date -> ISO date (or datetime when a time component exists). */
export function excelSerialToIso(serial: number): string | null {
  if (!Number.isFinite(serial) || serial < 1 || serial > 2958465) return null;
  const d = XLSX.SSF.parse_date_code(serial);
  if (!d) return null;
  const date = `${d.y}-${pad(d.m)}-${pad(d.d)}`;
  if (d.H || d.M || d.S) return `${date}T${pad(d.H)}:${pad(d.M)}:${pad(Math.floor(d.S))}`;
  return date;
}

function cellValue(cell: XLSX.CellObject | undefined): Cell {
  if (!cell) return null;
  switch (cell.t) {
    case 'n': {
      const v = cell.v as number;
      if (cell.z && typeof cell.z === 'string' && XLSX.SSF.is_date(cell.z)) return excelSerialToIso(v) ?? v;
      return v;
    }
    case 'd': {
      const d = cell.v as Date;
      return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
    }
    case 'b':
      return cell.v as boolean;
    case 'e':
      return (cell.w as string) ?? '#ERROR';
    case 's':
      return cell.v as string;
    case 'z':
    default:
      return null;
  }
}

function isBlank(v: Cell) {
  return v === null || (typeof v === 'string' && v.trim() === '');
}

interface Matrix {
  rows: Cell[][];
  startRow: number; // 0-based sheet row of rows[0]
  startCol: number;
  width: number;
}

function sheetMatrix(ws: XLSX.WorkSheet): Matrix {
  const ref = ws['!ref'];
  if (!ref) return { rows: [], startRow: 0, startCol: 0, width: 0 };
  const range = XLSX.utils.decode_range(ref);
  const data = (ws['!data'] ?? []) as (XLSX.CellObject | undefined)[][];
  const width = range.e.c - range.s.c + 1;
  const rows: Cell[][] = [];
  for (let r = range.s.r; r <= range.e.r; r++) {
    const src = data[r] ?? [];
    const row: Cell[] = new Array(width);
    for (let c = range.s.c; c <= range.e.c; c++) row[c - range.s.c] = cellValue(src[c]);
    rows.push(row);
  }
  return { rows, startRow: range.s.r, startCol: range.s.c, width };
}

const NUMERICISH = /^[-+(]?[$€£¥]?\s?[\d,.]+%?\)?$/;

/**
 * Header detection: the first row (within the first 30) whose non-empty cells are mostly
 * non-numeric text, spanning at least half of the widest row. Handles report-style workbooks
 * with a title row and blank spacer rows above the table.
 */
export function detectHeaderIndex(rows: Cell[][]): number {
  const scan = rows.slice(0, 30);
  const widths = scan.map((r) => r.filter((v) => !isBlank(v)).length);
  const maxWidth = Math.max(0, ...widths);
  for (let i = 0; i < scan.length; i++) {
    const nonEmpty = widths[i];
    if (nonEmpty < Math.max(2, Math.ceil(maxWidth * 0.5))) continue;
    const textCells = scan[i].filter((v) => typeof v === 'string' && v.trim() !== '' && !NUMERICISH.test(v.trim())).length;
    if (textCells >= 2 && textCells >= nonEmpty * 0.6) {
      const next = rows.slice(i + 1, i + 6).some((r) => r.some((v) => !isBlank(v)));
      if (next) return i;
    }
  }
  return widths.findIndex((w) => w > 0) === -1 ? 0 : widths.findIndex((w) => w > 0);
}

function buildHeaders(headerCells: Cell[]): { headers: string[]; first: number; last: number } {
  let first = headerCells.findIndex((v) => !isBlank(v));
  let last = headerCells.length - 1;
  while (last >= 0 && isBlank(headerCells[last])) last--;
  if (first === -1) {
    first = 0;
    last = headerCells.length - 1;
  }
  const seen = new Map<string, number>();
  const headers: string[] = [];
  for (let c = first; c <= last; c++) {
    let h = isBlank(headerCells[c]) ? `Column ${c + 1}` : String(headerCells[c]).replace(/\s+/g, ' ').trim();
    const key = h.toLowerCase();
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    if (n > 0) h = `${h} (${n + 1})`;
    headers.push(h);
  }
  return { headers, first, last };
}

export function summarizeWorkbook(wb: XLSX.WorkBook): SheetSummary[] {
  return wb.SheetNames.map((name) => {
    const ws = wb.Sheets[name];
    const m = sheetMatrix(ws);
    if (m.rows.length === 0) return { name, headerRow: 1, headers: [], dataRowCount: 0, columnCount: 0, range: null };
    const hi = detectHeaderIndex(m.rows);
    const { headers, first, last } = buildHeaders(m.rows[hi]);
    let dataRowCount = 0;
    for (let r = hi + 1; r < m.rows.length; r++) {
      if (m.rows[r].slice(first, last + 1).some((v) => !isBlank(v))) dataRowCount++;
    }
    return { name, headerRow: m.startRow + hi + 1, headers, dataRowCount, columnCount: headers.length, range: ws['!ref'] ?? null };
  });
}

/**
 * Extracts a sheet as header + data rows. `headerRow` is the 1-based sheet row; when omitted the
 * header is auto-detected. Fully blank rows are skipped; original row numbers are preserved.
 */
export function extractSheet(wb: XLSX.WorkBook, sheetName: string, headerRow?: number, limit?: number): ExtractedSheet {
  const ws = wb.Sheets[sheetName];
  if (!ws) throw new Error(`Sheet "${sheetName}" not found`);
  const m = sheetMatrix(ws);
  if (m.rows.length === 0) return { sheetName, headerRow: headerRow ?? 1, headers: [], rows: [] };
  const hi = headerRow ? headerRow - 1 - m.startRow : detectHeaderIndex(m.rows);
  if (hi < 0 || hi >= m.rows.length) throw new Error(`Header row ${headerRow} is outside the sheet range`);
  const { headers, first, last } = buildHeaders(m.rows[hi]);
  const rows: ExtractedRow[] = [];
  for (let r = hi + 1; r < m.rows.length; r++) {
    const values = m.rows[r].slice(first, last + 1);
    if (!values.some((v) => !isBlank(v))) continue;
    rows.push({ rowNumber: m.startRow + r + 1, values });
    if (limit && rows.length >= limit) break;
  }
  return { sheetName, headerRow: m.startRow + hi + 1, headers, rows };
}
