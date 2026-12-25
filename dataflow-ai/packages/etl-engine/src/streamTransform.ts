import { createHash } from 'node:crypto';
import { applyRules, sortRules, type ColumnMeta, type Rejection, type RuleSpec, type TransformResult, type WorkingRow } from './transform';

/**
 * Applies the accepted rules chunk by chunk with the same results as applyRules() over the whole
 * sheet. Every rule except DEDUPLICATE only looks at its own row, so each chunk goes through the
 * existing applyRules() (preview and execution keep one code path). DEDUPLICATE needs the rows
 * seen before: its keys are remembered here as 128-bit hashes across chunks.
 *
 * keep: 'last' cannot be decided in one forward pass. For each such rule run one pre-pass with
 * collectLastFor = rule index over all chunks, then pass lastOccurrence() into the real pass.
 */
type LastMap = Map<string, number>;

// 128-bit key hash as a 16-character one-byte string: ~half the memory of base64 per remembered row.
const keyHash = (s: string) => createHash('md5').update(s).digest().toString('latin1');

export class StreamingTransformer {
  readonly outputColumns: TransformResult['outputColumns'];
  readonly ruleStats: TransformResult['ruleStats'] = {};
  private readonly pre: RuleSpec[];
  private readonly dedupe: RuleSpec[];
  private readonly post: RuleSpec[];
  private readonly postColumns: ColumnMeta[];
  private readonly seen: Map<string, number>[];
  private readonly lastMaps: (LastMap | null)[];

  constructor(
    private readonly columns: ColumnMeta[],
    rules: RuleSpec[],
    private readonly opts: { lastMaps?: (LastMap | null)[]; collectLastFor?: number } = {},
  ) {
    const sorted = sortRules(rules);
    this.pre = sorted.filter((r) => r.ruleType !== 'DEDUPLICATE' && r.ruleType !== 'RENAME');
    this.dedupe = sorted.filter((r) => r.ruleType === 'DEDUPLICATE');
    this.post = sorted.filter((r) => r.ruleType === 'RENAME');
    // Output columns do not depend on the data: compute them once, exactly as applyRules does.
    this.outputColumns = applyRules(columns, [], rules).outputColumns;
    this.postColumns = applyRules(columns, [], this.pre).outputColumns.map((c) => ({ normalizedName: c.name, sourceName: c.name, inferredType: c.type, canonicalField: c.canonicalField }));
    for (const r of sorted) this.ruleStats[r.id] = { affected: 0, rejected: 0 }; // same key order as applyRules
    this.seen = this.dedupe.map(() => new Map());
    this.lastMaps = this.dedupe.map((_r, i) => opts.lastMaps?.[i] ?? (opts.collectLastFor === i ? new Map() : null));
  }

  /** Indexes of DEDUPLICATE rules that keep the last occurrence (each needs a pre-pass). */
  static keepLastRules(rules: RuleSpec[]): number[] {
    return sortRules(rules)
      .filter((r) => r.ruleType === 'DEDUPLICATE')
      .map((r, i) => ((r.params as { keep?: string }).keep === 'last' ? i : -1))
      .filter((i) => i >= 0);
  }

  lastOccurrence(i: number): LastMap | null {
    return this.lastMaps[i];
  }

  private merge(stats: TransformResult['ruleStats']) {
    for (const [id, s] of Object.entries(stats)) {
      const t = this.ruleStats[id];
      t.affected += s.affected;
      t.rejected += s.rejected;
    }
  }

  apply(chunk: WorkingRow[]): { rows: WorkingRow[]; rejected: Rejection[]; flagged: TransformResult['flagged'] } {
    const r1 = applyRules(this.columns, chunk, this.pre);
    this.merge(r1.ruleStats);
    const rejected = r1.rejected;
    let rows = r1.rows;
    for (let i = 0; i < this.dedupe.length; i++) {
      const rule = this.dedupe[i];
      const p = rule.params as { keyColumns?: string[]; keep?: string };
      const keys = p.keyColumns ?? [];
      const stat = this.ruleStats[rule.id];
      const collecting = this.opts.collectLastFor === i;
      const kept: WorkingRow[] = [];
      for (const r of rows) {
        const k = keyHash(JSON.stringify(keys.map((c) => r.data[c] ?? null)));
        if (collecting) {
          this.lastMaps[i]!.set(k, r.rowNumber);
          kept.push(r);
          continue;
        }
        let dupOf: number | undefined;
        if (p.keep === 'last') {
          const last = this.lastMaps[i]?.get(k);
          if (last !== undefined && last !== r.rowNumber) dupOf = last;
        } else {
          dupOf = this.seen[i].get(k);
          if (dupOf === undefined) this.seen[i].set(k, r.rowNumber);
        }
        if (dupOf === undefined) kept.push(r);
        else {
          stat.affected++;
          stat.rejected++;
          rejected.push({ rowNumber: r.rowNumber, reason: `Duplicate of row ${dupOf}`, ruleId: rule.id, data: r.data });
        }
      }
      rows = kept;
      if (collecting) return { rows, rejected, flagged: r1.flagged }; // pre-pass stops at the rule it collects for
    }
    if (this.post.length) {
      const r2 = applyRules(this.postColumns, rows, this.post);
      this.merge(r2.ruleStats);
      rows = r2.rows;
    }
    return { rows, rejected, flagged: r1.flagged };
  }
}
