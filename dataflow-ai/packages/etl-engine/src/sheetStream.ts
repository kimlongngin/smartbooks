import { statSync } from 'node:fs';
import * as XLSX from 'xlsx';
import { detectHeaderIndex, type Cell, type ExtractedRow, type SheetSummary, type SupportedExtension } from './parse';
import { isPlainCsv, streamCsvRows } from './csvStream';
import { openXlsx, streamXlsxSheet, type RawRow } from './xlsxStream';
import { readZipDirectory } from './zip';

/**
 * Bounded-memory sheet reading for large files. Small files keep the whole-workbook path
 * (readWorkbook + extractSheet, cached in the API's sheet thread); files from
 * STREAM_INGEST_MIN_MB up are read row by row and handed out in chunks of ETL_CHUNK_ROWS rows.
 * Both paths produce the same headers, row numbers and cell values.
 */
const num = (v: string | undefined, d: number) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
export const STREAM_MIN_BYTES = num(process.env.STREAM_INGEST_MIN_MB, 8) * 1024 * 1024;
export const DEFAULT_CHUNK_ROWS = num(process.env.ETL_CHUNK_ROWS, 10000);

/** Whether this file is read by streaming (large CSV/XLSX) rather than as a whole workbook. */
export function shouldStream(path: string, ext: string, sizeBytes?: number): boolean {
  if (ext !== 'csv' && ext !== 'xlsx') return false; // legacy .xls (≤ 65,536 rows) is not streamable
  const size = sizeBytes ?? statSync(path).size;
  if (size < STREAM_MIN_BYTES) return false;
  if (ext === 'csv') return isPlainCsv(path);
  try {
    readZipDirectory(path);
    return true;
  } catch {
    return false; // let the whole-file path report the problem
  }
}

export async function listSheetNames(path: string, ext: SupportedExtension): Promise<string[]> {
  if (ext === 'csv') return ['Sheet1'];
  return (await openXlsx(path)).sheets.map((s) => s.name);
}

async function rawSheet(path: string, ext: SupportedExtension, sheet: string): Promise<{ startRow: number; rows: AsyncGenerator<RawRow>; range: () => string | null }> {
  if (ext === 'csv') {
    if (sheet !== 'Sheet1') throw new Error(`Sheet "${sheet}" not found`);
    const extent = { maxC: 0, maxR: 0 };
    return { startRow: 1, rows: streamCsvRows(path, extent), range: () => XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: extent.maxR, c: extent.maxC } }) };
  }
  const s = await streamXlsxSheet(await openXlsx(path), sheet);
  const range = () => {
    // As SheetJS: the declared <dimension> when it is a valid range, else the bounds of the cells read.
    const e = s.extent;
    if (e.dimension) {
      const d = XLSX.utils.decode_range(e.dimension);
      if (d.e.c >= 0 && d.e.r >= 0 && d.e.c >= d.s.c && d.e.r >= d.s.r) return XLSX.utils.encode_range(d);
    }
    return e.maxR >= 0 ? XLSX.utils.encode_range({ s: { r: e.minR, c: e.minC }, e: { r: e.maxR, c: e.maxC } }) : null;
  };
  return { startRow: s.startRow, rows: s.rows, range };
}

function isBlank(v: Cell) {
  return v === null || v === undefined || (typeof v === 'string' && v.trim() === '');
}

/** Same header construction as parse.ts buildHeaders (kept in step with it). */
function buildHeaders(headerCells: Cell[]) {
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

export interface SheetReader {
  sheetName: string;
  /** 1-based sheet row of the header */
  headerRow: number;
  headers: string[];
  /** Data rows in chunks of `chunkRows`. Blank rows are skipped; original row numbers are kept. */
  chunks: AsyncGenerator<ExtractedRow[]>;
  /** The sheet's used range as SheetJS reports it ('!ref'); complete once `chunks` has been read to the end. */
  range: () => string | null;
}

export interface OpenSheetOptions {
  sheet: string;
  headerRow?: number;
  chunkRows?: number;
  /** Stop with an error past this many data rows. */
  maxRows?: number;
  /** Stop after this many data rows (previews). */
  limit?: number;
  /** Ignore sheet rows past this 1-based row number, like SheetJS `sheetRows` (readWorkbook's maxRows + 100). */
  maxSheetRow?: number;
}

/**
 * Opens a sheet for streaming. The header is found exactly as extractSheet finds it: the given
 * 1-based headerRow, or detectHeaderIndex over the first rows of the sheet's range.
 */
export async function openSheet(path: string, ext: SupportedExtension, opts: OpenSheetOptions): Promise<SheetReader> {
  const { startRow, rows, range } = await rawSheet(path, ext, opts.sheet);
  const chunkRows = opts.chunkRows ?? DEFAULT_CHUNK_ROWS;

  // Matrix rows from the range start, blank rows filled in, until the header is known.
  const matrix: { rowNumber: number; cells: Cell[] }[] = [];
  let next = startRow;
  let exhausted = false;
  const pull = async () => {
    const n = await rows.next();
    if (n.done) {
      exhausted = true;
      return;
    }
    while (next < n.value.rowNumber) matrix.push({ rowNumber: next++, cells: [] });
    matrix.push(n.value);
    next = n.value.rowNumber + 1;
  };
  let hi: number;
  if (opts.headerRow) {
    hi = opts.headerRow - startRow;
    if (hi < 0) throw new Error(`Header row ${opts.headerRow} is outside the sheet range`);
    while (matrix.length <= hi && !exhausted) await pull();
    if (hi >= matrix.length) throw new Error(`Header row ${opts.headerRow} is outside the sheet range`);
  } else {
    while (matrix.length < 36 && !exhausted) await pull();
    if (!matrix.length) return { sheetName: opts.sheet, headerRow: opts.headerRow ?? 1, headers: [], chunks: (async function* () {})(), range };
    hi = detectHeaderIndex(matrix.map((m) => m.cells));
  }
  const { headers, first, last } = buildHeaders(matrix[hi].cells);
  const width = last - first + 1;
  const headerRow = matrix[hi].rowNumber;
  const buffered = matrix.slice(hi + 1);

  async function* chunks(): AsyncGenerator<ExtractedRow[]> {
    let chunk: ExtractedRow[] = [];
    let count = 0;
    const take = (r: { rowNumber: number; cells: Cell[] }): boolean => {
      const values: Cell[] = new Array(width);
      let any = false;
      for (let c = 0; c < width; c++) {
        const v = r.cells[first + c];
        values[c] = v === undefined ? null : v;
        if (!any && !isBlank(values[c])) any = true;
      }
      if (!any) return false;
      count++;
      if (opts.maxRows && count > opts.maxRows) throw new Error(`Sheet has more than ${opts.maxRows} rows; the limit is ${opts.maxRows}`);
      chunk.push({ rowNumber: r.rowNumber, values });
      return true;
    };
    const cap = opts.maxSheetRow ?? Infinity;
    let capped = false;
    for (const r of buffered) {
      if (r.rowNumber > cap) {
        capped = true;
        break;
      }
      take(r);
      if (opts.limit && count >= opts.limit) break;
    }
    if (!capped && !(opts.limit && count >= opts.limit)) {
      for await (const r of rows) {
        if (r.rowNumber > cap) break;
        take(r);
        if (chunk.length >= chunkRows) {
          yield chunk;
          chunk = [];
        }
        if (opts.limit && count >= opts.limit) break;
      }
    }
    if (chunk.length) yield chunk;
  }
  return { sheetName: opts.sheet, headerRow, headers, chunks: chunks(), range };
}

/** Reads every data row of a sheet into memory, but without building a workbook. For limited reads (previews). */
export async function collectRows(reader: SheetReader): Promise<ExtractedRow[]> {
  const out: ExtractedRow[] = [];
  for await (const c of reader.chunks) for (const r of c) out.push(r);
  return out;
}

/** Streaming equivalent of summarizeWorkbook: one pass per sheet, rows counted, never held. */
export async function summarizeStream(path: string, ext: SupportedExtension, maxRows?: number): Promise<SheetSummary[]> {
  const out: SheetSummary[] = [];
  for (const name of await listSheetNames(path, ext)) {
    // Like SheetJS sheetRows (maxRows + 100): counting stops there instead of failing.
    const r = await openSheet(path, ext, { sheet: name, maxSheetRow: maxRows ? maxRows + 100 : undefined });
    let dataRowCount = 0;
    for await (const c of r.chunks) dataRowCount += c.length;
    const range = r.headers.length ? r.range() : null;
    out.push({ name, headerRow: r.headerRow, headers: r.headers, dataRowCount, columnCount: r.headers.length, range });
  }
  return out;
}
