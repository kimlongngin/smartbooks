/**
 * Worker-thread side of lib/workbooks.ts. Parsing a large XLSX/CSV, profiling every row and
 * previewing rules over the whole sheet are seconds of synchronous CPU work; running them here
 * keeps the API event loop (POS, chat, mobile, dashboards) responsive while a big file is read.
 *
 * The parsed-workbook cache lives in this thread, so only small results (summaries, profiles,
 * preview rows) cross back to the main thread unless a caller asks for the extracted rows.
 *
 * Large CSV/XLSX files (STREAM_INGEST_MIN_MB and up) are never parsed as a whole workbook here:
 * every operation reads them row by row (sheetStream.ts) with the same results, so memory stays
 * bounded by the rows an operation returns, not by the file.
 */
import { parentPort } from 'node:worker_threads';
import type { WorkBook } from 'xlsx';
import {
  readWorkbook,
  extractSheet,
  summarizeWorkbook,
  profileDataset,
  suggestRules,
  toWorkingRows,
  applyRules,
  shouldStream,
  openSheet,
  collectRows,
  summarizeStream,
  StreamingProfiler,
  StreamingTransformer,
  sortRules,
  type ExtractedRow,
  type SupportedExtension,
  type RuleSpec,
  type ColumnMeta,
  type Rejection,
} from '@dataflow/etl-engine';

/** Bounded cache of parsed workbooks so repeated previews do not re-parse (3 workbooks, 5 minutes). */
const cache = new Map<string, { wb: WorkBook; at: number }>();
const TTL = 5 * 60 * 1000;
const MAX = 3;

interface FileRef {
  key: string;
  path: string;
  ext: string;
  maxRows: number;
}

function getWorkbook(f: FileRef): WorkBook {
  const now = Date.now();
  for (const [k, v] of cache) if (now - v.at > TTL) cache.delete(k);
  const hit = cache.get(f.key);
  if (hit) {
    hit.at = now;
    return hit.wb;
  }
  const wb = readWorkbook(f.path, f.ext as SupportedExtension, { maxRows: f.maxRows });
  cache.set(f.key, { wb, at: now });
  while (cache.size > MAX) cache.delete(cache.keys().next().value!);
  return wb;
}

/** Whether a file is read by streaming (decided once per file key). */
const streamedKeys = new Map<string, boolean>();
function streamed(f: FileRef): boolean {
  let v = streamedKeys.get(f.key);
  if (v === undefined) {
    v = shouldStream(f.path, f.ext);
    streamedKeys.set(f.key, v);
    while (streamedKeys.size > 200) streamedKeys.delete(streamedKeys.keys().next().value!);
  }
  return v;
}
/** readWorkbook reads sheet rows up to maxRows + 100 (SheetJS sheetRows); streamed reads stop at the same sheet row. */
const rowCap = (f: FileRef) => (f.maxRows ? f.maxRows + 100 : undefined);
const open = (f: FileRef & { sheet: string; headerRow?: number }, limit?: number) =>
  openSheet(f.path, f.ext as SupportedExtension, { sheet: f.sheet, headerRow: f.headerRow, limit, maxSheetRow: rowCap(f) });

const RULE_PREVIEW_ROWS = 200000;

/** Data-row counts of streamed sheets (a preview then reads only its first rows). Keyed by file, sheet and header row. */
const counts = new Map<string, number>();
const countKey = (f: FileRef, sheet: string, headerRow?: number) => `${f.key}\u0000${f.maxRows}\u0000${sheet}\u0000${headerRow ?? 'auto'}`;
function remember(k: string, n: number) {
  counts.set(k, n);
  while (counts.size > 500) counts.delete(counts.keys().next().value!);
}

const ops = {
  async summary(a: FileRef) {
    if (streamed(a)) {
      const out = await summarizeStream(a.path, a.ext as SupportedExtension, a.maxRows);
      for (const s of out) {
        remember(countKey(a, s.name), s.dataRowCount);
        remember(countKey(a, s.name, s.headerRow), s.dataRowCount);
      }
      return out;
    }
    return summarizeWorkbook(getWorkbook(a));
  },

  async extract(a: FileRef & { sheet: string; headerRow?: number; limit?: number }) {
    if (streamed(a)) {
      const r = await open(a, a.limit);
      return { sheetName: r.sheetName, headerRow: r.headerRow, headers: r.headers, rows: await collectRows(r) };
    }
    return extractSheet(getWorkbook(a), a.sheet, a.headerRow, a.limit);
  },

  /** Sheet preview: first `limit` rows plus type inference over the first 1000 rows. */
  async preview(a: FileRef & { sheet: string; headerRow?: number; limit: number }) {
    if (streamed(a)) {
      const ck = countKey(a, a.sheet, a.headerRow);
      const known = counts.get(ck);
      const want = Math.max(1000, a.limit);
      const r = await open(a, known === undefined ? undefined : want);
      const first: ExtractedRow[] = [];
      let totalRows = 0;
      for await (const c of r.chunks) {
        for (const row of c) if (first.length < want) first.push(row);
        totalRows += c.length;
      }
      if (known !== undefined) totalRows = known;
      else remember(ck, totalRows);
      const prof = profileDataset(r.headers, first.slice(0, 1000));
      return {
        sheetName: r.sheetName,
        headerRow: r.headerRow,
        headers: r.headers,
        totalRows,
        rows: first.slice(0, a.limit),
        columns: prof.columns.map((c) => ({ name: c.sourceName, inferredType: c.inferredType, semanticRole: c.semanticRole, nullCount: c.nullCount, canonicalField: c.canonicalField })),
        inferenceSampleSize: Math.min(1000, totalRows),
        classification: prof.classification,
      };
    }
    const ex = extractSheet(getWorkbook(a), a.sheet, a.headerRow);
    const prof = profileDataset(ex.headers, ex.rows.slice(0, 1000));
    return {
      sheetName: ex.sheetName,
      headerRow: ex.headerRow,
      headers: ex.headers,
      totalRows: ex.rows.length,
      rows: ex.rows.slice(0, a.limit),
      columns: prof.columns.map((c) => ({ name: c.sourceName, inferredType: c.inferredType, semanticRole: c.semanticRole, nullCount: c.nullCount, canonicalField: c.canonicalField })),
      inferenceSampleSize: Math.min(1000, ex.rows.length),
      classification: prof.classification,
    };
  },

  /** Full-sheet profile and rule suggestions. Unless `always`, not profiled when the sheet is empty or over the row limit. */
  async analyze(a: FileRef & { sheet: string; headerRow?: number; always?: boolean }) {
    if (streamed(a)) {
      const r = await open(a);
      const profiler = new StreamingProfiler(r.headers);
      let rowCount = 0;
      for await (const c of r.chunks) {
        rowCount += c.length;
        if (a.always || rowCount <= a.maxRows) profiler.add(c);
      }
      remember(countKey(a, a.sheet, a.headerRow), rowCount);
      if (!a.always && (rowCount === 0 || rowCount > a.maxRows)) return { headerRow: r.headerRow, rowCount, profile: null, suggestions: [] };
      const profile = profiler.finish();
      return { headerRow: r.headerRow, rowCount, profile, suggestions: suggestRules(profile) };
    }
    const ex = extractSheet(getWorkbook(a), a.sheet, a.headerRow);
    const rowCount = ex.rows.length;
    if (!a.always && (rowCount === 0 || rowCount > a.maxRows)) return { headerRow: ex.headerRow, rowCount, profile: null, suggestions: [] };
    const profile = profileDataset(ex.headers, ex.rows);
    return { headerRow: ex.headerRow, rowCount, profile, suggestions: suggestRules(profile) };
  },

  /** Before/after rule preview over the full sheet (up to 200k rows); only `limit` rows are returned. */
  async rulePreview(a: FileRef & { sheet: string; headerRow?: number; cols: ColumnMeta[]; specs: RuleSpec[]; limit: number }) {
    if (streamed(a)) return streamedRulePreview(a);
    const ex = extractSheet(getWorkbook(a), a.sheet, a.headerRow);
    const sampled = ex.rows.length > 200000;
    const working = toWorkingRows(a.cols, sampled ? ex.rows.slice(0, 200000) : ex.rows);
    const result = applyRules(a.cols, working, a.specs);
    const before = working.slice(0, a.limit);
    const afterMap = new Map(result.rows.map((r) => [r.rowNumber, r.data]));
    const rejectedMap = new Map(result.rejected.map((r) => [r.rowNumber, r.reason]));
    return {
      outputColumns: result.outputColumns,
      rows: before.map((b) => ({ rowNumber: b.rowNumber, before: b.data, after: afterMap.get(b.rowNumber) ?? null, rejectedReason: rejectedMap.get(b.rowNumber) ?? null })),
      totals: { input: working.length, output: result.rows.length, rejected: result.rejected.length, flagged: result.flagged.length, sampled },
      ruleStats: result.ruleStats,
      rejectedSample: result.rejected.slice(0, 25).map((r) => ({ rowNumber: r.rowNumber, reason: r.reason })),
    };
  },

  evict(a: { key: string }) {
    cache.delete(a.key);
    streamedKeys.delete(a.key);
    for (const k of counts.keys()) if (k.startsWith(`${a.key}\u0000`)) counts.delete(k);
    return null;
  },
};

/**
 * rulePreview for a streamed file: the same first 200k rows and the same results as applyRules over
 * them, computed chunk by chunk; only the returned rows (the first `limit`) are kept.
 */
async function streamedRulePreview(a: FileRef & { sheet: string; headerRow?: number; cols: ColumnMeta[]; specs: RuleSpec[]; limit: number }) {
  // One row past the window tells whether the sheet was sampled.
  const window = async function* () {
    let n = 0;
    for await (const c of (await open(a, RULE_PREVIEW_ROWS + 1)).chunks) {
      const take = c.slice(0, Math.max(0, RULE_PREVIEW_ROWS - n));
      n += c.length;
      if (take.length) yield toWorkingRows(a.cols, take);
    }
    sampled = n > RULE_PREVIEW_ROWS;
  };
  let sampled = false;
  const lastMaps: (Map<string, number> | null)[] = [];
  for (const i of StreamingTransformer.keepLastRules(a.specs)) {
    const pre = new StreamingTransformer(a.cols, a.specs, { lastMaps, collectLastFor: i });
    for await (const w of window()) pre.apply(w);
    lastMaps[i] = pre.lastOccurrence(i);
  }
  const t = new StreamingTransformer(a.cols, a.specs, { lastMaps });
  const before: { rowNumber: number; data: Record<string, unknown> }[] = [];
  const wanted = new Set<number>();
  const afterMap = new Map<number, unknown>();
  const rejectedMap = new Map<number, string>();
  // applyRules lists rejections rule by rule (in rule order), each in row order, except DEDUPLICATE
  // keep 'last', which walks the rows backwards: keep the first 25 per rule, or the last 25 for those.
  const rejectedByRule = new Map<string, Rejection[]>();
  const backwards = new Set(a.specs.filter((s) => s.ruleType === 'DEDUPLICATE' && (s.params as { keep?: string }).keep === 'last').map((s) => s.id));
  let input = 0;
  let output = 0;
  let rejected = 0;
  let flagged = 0;
  for await (const w of window()) {
    for (const r of w) {
      if (before.length >= a.limit) break;
      before.push({ rowNumber: r.rowNumber, data: { ...r.data } });
      wanted.add(r.rowNumber);
    }
    const res = t.apply(w);
    input += w.length;
    output += res.rows.length;
    rejected += res.rejected.length;
    flagged += res.flagged.length;
    for (const r of res.rows) if (wanted.has(r.rowNumber)) afterMap.set(r.rowNumber, r.data);
    for (const r of res.rejected) {
      if (wanted.has(r.rowNumber)) rejectedMap.set(r.rowNumber, r.reason);
      let list = rejectedByRule.get(r.ruleId ?? '');
      if (!list) rejectedByRule.set(r.ruleId ?? '', (list = []));
      if (backwards.has(r.ruleId ?? '')) {
        list.push(r);
        if (list.length > 25) list.shift();
      } else if (list.length < 25) list.push(r);
    }
  }
  const rejectedSample = sortRules(a.specs)
    .flatMap((s) => (backwards.has(s.id) ? [...(rejectedByRule.get(s.id) ?? [])].reverse() : (rejectedByRule.get(s.id) ?? [])))
    .slice(0, 25);
  return {
    outputColumns: t.outputColumns,
    rows: before.map((b) => ({ rowNumber: b.rowNumber, before: b.data, after: afterMap.get(b.rowNumber) ?? null, rejectedReason: rejectedMap.get(b.rowNumber) ?? null })),
    totals: { input, output, rejected, flagged, sampled },
    ruleStats: t.ruleStats,
    rejectedSample: rejectedSample.map((r) => ({ rowNumber: r.rowNumber, reason: r.reason })),
  };
}

export type SheetOps = typeof ops;

parentPort!.on('message', async (msg: { id: number; op: keyof SheetOps; args: never }) => {
  try {
    const result = await (ops[msg.op] as (a: never) => unknown)(msg.args);
    parentPort!.postMessage({ id: msg.id, ok: true, result });
  } catch (e) {
    parentPort!.postMessage({ id: msg.id, ok: false, error: (e as Error).message ?? String(e) });
  }
});
