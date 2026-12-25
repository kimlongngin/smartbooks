import { once } from 'node:events';
import type pg from 'pg';

/**
 * Bulk loading with PostgreSQL COPY ... FROM STDIN, using the pg driver's own copy protocol
 * hooks (no extra dependency). Rows are streamed in chunks with socket backpressure, so memory
 * stays bounded by one chunk however many rows are loaded.
 *
 * Use the text format: build lines with copyLine().
 */
class CopyFromQuery {
  text: string;
  callback?: (err: Error | null, res?: unknown) => void;
  private err: Error | null = null;
  private sourceErr: Error | null = null;
  private rowCount = 0;
  private settled = false;

  constructor(
    sql: string,
    private source: AsyncIterable<string>,
    private done: (err: Error | null, rows: number) => void,
  ) {
    this.text = sql;
  }

  submit(connection: { query: (t: string) => void }) {
    connection.query(this.text);
  }

  async handleCopyInResponse(connection: { sendCopyFromChunk: (b: Buffer) => void; endCopyFrom: () => void; sendCopyFail: (m: string) => void; stream: NodeJS.WritableStream & { writableNeedDrain?: boolean } }) {
    try {
      for await (const chunk of this.source) {
        if (this.err) break; // the server already rejected the COPY
        if (!chunk) continue;
        connection.sendCopyFromChunk(Buffer.from(chunk, 'utf8'));
        if (connection.stream.writableNeedDrain) await once(connection.stream, 'drain');
      }
      connection.endCopyFrom();
    } catch (e) {
      this.sourceErr = e as Error;
      connection.sendCopyFail(String((e as Error).message ?? e).slice(0, 500));
    }
  }

  handleCommandComplete(msg: { text?: string; command?: string; rowCount?: number }) {
    const m = /COPY (\d+)/.exec(msg.text ?? '');
    this.rowCount = m ? Number(m[1]) : (msg.rowCount ?? 0);
  }

  // The driver detaches the query when the server reports an error, so no ReadyForQuery reaches
  // it afterwards: settle here. The pump above still sends CopyDone, which lets the server finish
  // and keeps the connection usable for the next query.
  handleError(err: Error) {
    this.err = err;
    this.settle(this.sourceErr ?? err);
  }

  handleReadyForQuery() {
    this.settle(this.sourceErr ?? this.err);
  }

  private settle(err: Error | null) {
    if (this.settled) return;
    this.settled = true;
    this.done(err, this.rowCount);
  }

  // Not used by COPY FROM, but the driver may call them.
  handleRowDescription() {}
  handleDataRow() {}
  handleEmptyQuery() {}
  handlePortalSuspended() {}
  handleCopyData() {}
}

/** Runs `COPY ... FROM STDIN` and streams `source` (text-format lines) into it. Returns the row count. */
export function copyFrom(client: pg.PoolClient, sql: string, source: AsyncIterable<string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const q = new CopyFromQuery(sql, source, (err, rows) => (err ? reject(err) : resolve(rows)));
    (client as unknown as { query: (q: unknown) => void }).query(q);
  });
}

/** One COPY text-format value: NULL as \N, backslash, tab, newline and carriage return escaped. */
export function copyValue(v: unknown): string {
  if (v === null || v === undefined) return '\\N';
  const s = typeof v === 'string' ? v : typeof v === 'object' ? JSON.stringify(v) : String(v);
  return s.replace(/[\\\t\n\r]/g, (c) => (c === '\\' ? '\\\\' : c === '\t' ? '\\t' : c === '\n' ? '\\n' : '\\r'));
}

export function copyLine(values: unknown[]): string {
  return values.map(copyValue).join('\t') + '\n';
}
