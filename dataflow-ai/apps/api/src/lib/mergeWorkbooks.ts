import type { Cell, ExtractedSheet } from '@dataflow/etl-engine';

export interface MergeSourceInput {
  fileName: string;
  sheetName: string;
  extracted: ExtractedSheet;
}

export interface MergeOptions {
  mode: 'append' | 'join';
  columnStrategy?: 'union' | 'intersection';
  joinType?: 'left' | 'inner';
  joinKey?: string;
  includeSourceColumns?: boolean;
  deduplicate?: boolean;
  maxRows?: number;
}

export interface MergeResult {
  headers: string[];
  rows: Cell[][];
  stats: {
    sourceCount: number;
    inputRows: number;
    outputRows: number;
    columnCount: number;
    duplicatesRemoved: number;
  };
}

function normKey(s: string): string {
  return s.trim().toLowerCase();
}

function cellKey(v: Cell): string {
  if (v === null || v === undefined) return '';
  return String(v).trim().toLowerCase();
}

/**
 * Merges multiple Excel/CSV sheets (from the same workbook or across multiple uploaded files).
 *  - `append`: stacks rows vertically with `union` or `intersection` column alignment, optional source provenance, and optional deduplication.
 *  - `join`: combines columns horizontally on a shared `joinKey` column (`left` or `inner` join).
 */
export function mergeExtractedSheets(sources: MergeSourceInput[], opts: MergeOptions): MergeResult {
  if (sources.length < 2) {
    throw new Error('Select at least 2 sheets or files to merge');
  }
  const maxRows = opts.maxRows ?? 500000;
  const inputRows = sources.reduce((sum, s) => sum + s.extracted.rows.length, 0);

  if (opts.mode === 'append') {
    const strategy = opts.columnStrategy ?? 'union';
    // Build canonical header list (preserving first-seen casing)
    const canonicalByNorm = new Map<string, string>();
    const normOrder: string[] = [];
    for (const s of sources) {
      for (const h of s.extracted.headers) {
        const k = normKey(h);
        if (!k) continue;
        if (!canonicalByNorm.has(k)) {
          canonicalByNorm.set(k, h.trim());
          normOrder.push(k);
        }
      }
    }

    let selectedNorms = normOrder;
    if (strategy === 'intersection') {
      const sets = sources.map((s) => new Set(s.extracted.headers.map(normKey)));
      selectedNorms = normOrder.filter((k) => sets.every((set) => set.has(k)));
      if (selectedNorms.length === 0) {
        throw new Error('Selected sheets have no common columns for intersection merge. Switch to "Union (all columns)".');
      }
    }

    const includeSrc = opts.includeSourceColumns ?? true;
    const headers = [
      ...selectedNorms.map((k) => canonicalByNorm.get(k)!),
      ...(includeSrc ? ['_source_file', '_source_sheet'] : []),
    ];

    const outRows: Cell[][] = [];
    const seen = new Set<string>();
    let duplicatesRemoved = 0;

    for (const s of sources) {
      const idxByNorm = new Map<string, number>();
      s.extracted.headers.forEach((h, i) => {
        const k = normKey(h);
        if (k && !idxByNorm.has(k)) idxByNorm.set(k, i);
      });

      for (const r of s.extracted.rows) {
        const dataCells: Cell[] = selectedNorms.map((k) => {
          const idx = idxByNorm.get(k);
          return idx !== undefined ? (r.values[idx] ?? null) : null;
        });

        if (opts.deduplicate) {
          const sig = JSON.stringify(dataCells);
          if (seen.has(sig)) {
            duplicatesRemoved++;
            continue;
          }
          seen.add(sig);
        }

        const fullRow = includeSrc ? [...dataCells, s.fileName, s.sheetName] : dataCells;
        outRows.push(fullRow);
        if (outRows.length > maxRows) {
          throw new Error(`Merged result exceeds maximum row limit (${maxRows.toLocaleString()})`);
        }
      }
    }

    return {
      headers,
      rows: outRows,
      stats: {
        sourceCount: sources.length,
        inputRows,
        outputRows: outRows.length,
        columnCount: headers.length,
        duplicatesRemoved,
      },
    };
  }

  // ── Horizontal JOIN mode ──
  const rawJoinKey = (opts.joinKey ?? '').trim();
  if (!rawJoinKey) throw new Error('Join key column is required for join mode');
  const joinNorm = normKey(rawJoinKey);
  const joinType = opts.joinType ?? 'left';

  const base = sources[0];
  const baseKeyIdx = base.extracted.headers.findIndex((h) => normKey(h) === joinNorm);
  if (baseKeyIdx === -1) {
    throw new Error(`Join key "${rawJoinKey}" was not found in base sheet "${base.fileName} / ${base.sheetName}"`);
  }

  const headers: string[] = base.extracted.headers.map((h) => h.trim());
  const usedHeaderNorms = new Set(headers.map(normKey));

  // Pre-index each right-hand source by joinKey -> first matching row (or list of rows for 1:N)
  const rightSpecs = sources.slice(1).map((s, sIdx) => {
    const kIdx = s.extracted.headers.findIndex((h) => normKey(h) === joinNorm);
    if (kIdx === -1) {
      throw new Error(`Join key "${rawJoinKey}" was not found in "${s.fileName} / ${s.sheetName}"`);
    }
    const extraCols: { srcIdx: number; outHeader: string }[] = [];
    s.extracted.headers.forEach((h, i) => {
      if (i === kIdx) return;
      let candidate = h.trim() || `col_${i + 1}`;
      if (usedHeaderNorms.has(normKey(candidate))) {
        const prefix = s.sheetName.replace(/[^a-zA-Z0-9]+/g, '_').slice(0, 20) || `s${sIdx + 2}`;
        candidate = `${prefix}_${candidate}`;
        let suffix = 2;
        while (usedHeaderNorms.has(normKey(candidate))) {
          candidate = `${prefix}_${h.trim()}_${suffix++}`;
        }
      }
      usedHeaderNorms.add(normKey(candidate));
      headers.push(candidate);
      extraCols.push({ srcIdx: i, outHeader: candidate });
    });

    const lookup = new Map<string, Cell[]>();
    for (const r of s.extracted.rows) {
      const k = cellKey(r.values[kIdx] ?? null);
      if (!k) continue;
      if (!lookup.has(k)) {
        lookup.set(k, extraCols.map((c) => r.values[c.srcIdx] ?? null));
      }
    }
    return { extraCount: extraCols.length, lookup };
  });

  const outRows: Cell[][] = [];
  const seen = new Set<string>();
  let duplicatesRemoved = 0;

  for (const r of base.extracted.rows) {
    const k = cellKey(r.values[baseKeyIdx] ?? null);
    const merged: Cell[] = base.extracted.headers.map((_, i) => r.values[i] ?? null);
    let matchedAll = true;
    for (const rs of rightSpecs) {
      const hit = k ? rs.lookup.get(k) : undefined;
      if (hit) {
        merged.push(...hit);
      } else {
        matchedAll = false;
        merged.push(...Array<Cell>(rs.extraCount).fill(null));
      }
    }
    if (joinType === 'inner' && !matchedAll) continue;
    if (opts.deduplicate) {
      const sig = JSON.stringify(merged);
      if (seen.has(sig)) {
        duplicatesRemoved++;
        continue;
      }
      seen.add(sig);
    }
    outRows.push(merged);
    if (outRows.length > maxRows) {
      throw new Error(`Merged result exceeds maximum row limit (${maxRows.toLocaleString()})`);
    }
  }

  return {
    headers,
    rows: outRows,
    stats: {
      sourceCount: sources.length,
      inputRows,
      outputRows: outRows.length,
      columnCount: headers.length,
      duplicatesRemoved,
    },
  };
}
