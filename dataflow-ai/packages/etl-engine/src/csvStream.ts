import { createReadStream, openSync, readSync, closeSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import type { Cell } from './parse';
import type { RawRow } from './xlsxStream';

/**
 * Streaming CSV/DSV reader that reproduces SheetJS's parser (dsv_to_sheet_str with raw: true,
 * as readWorkbook() uses it) character for character, so a file gives the same rows whether it is
 * read whole or streamed:
 *   - separator from a "sep=" first line, else guessed from the first 1024 characters
 *     (most frequent of , TAB ; | outside quotes; ties go , > TAB > ; > |);
 *   - a quote only opens/closes quoting when the cell starts with a quote;
 *   - a cell wrapped in quotes loses them and "" becomes "; an empty cell is null;
 *   - CR, LF and CRLF end a record; values stay strings (no number/date coercion).
 * Rows without any value are not emitted (callers treat missing row numbers as blank rows).
 */

const GUESS: Record<number, number> = { 0x2c: 3, 0x09: 2, 0x3b: 1, 0x7c: 0 }; // separator → tie weight

function guessSeparator(head: string): string {
  const cnt = new Map<number, number>();
  let instr = false;
  for (let i = 0; i < head.length; i++) {
    const cc = head.charCodeAt(i);
    if (cc === 0x22) instr = !instr;
    else if (!instr && cc in GUESS) cnt.set(cc, (cnt.get(cc) ?? 0) + 1);
  }
  const cand = cnt.size ? [...cnt.entries()] : Object.entries(GUESS).map(([k, w]) => [Number(k), w] as [number, number]);
  cand.sort((a, b) => a[1] - b[1] || GUESS[a[0]] - GUESS[b[0]]);
  return String.fromCharCode(cand[cand.length - 1][0]);
}

/** Whether SheetJS would read this text as plain CSV (not HTML/XML, SYLK, DIF…). Other files use the whole-file path. */
export function isPlainCsv(path: string): boolean {
  const fd = openSync(path, 'r');
  try {
    const b = Buffer.alloc(8);
    const n = readSync(fd, b, 0, 8, 0);
    let s = b.subarray(0, n).toString('latin1');
    if (s.startsWith('\xef\xbb\xbf')) s = s.slice(3);
    if (!s.length) return false;
    const c = s.charCodeAt(0);
    if (c === 0x3c || c === 0x0a || c === 0x0d || c === 0x20 || c === 0x09) return false; // '<', leading whitespace
    if (s.startsWith('ID') || s.startsWith('TABL') || s.startsWith('{\\rt') || s.startsWith('PK') || s.startsWith('socialcalc')) return false;
    return true;
  } finally {
    closeSync(fd);
  }
}

/** Used range as SheetJS computes it for delimited text: every field position, blank rows included (0-based). */
export interface CsvExtent {
  maxC: number;
  maxR: number;
}

export async function* streamCsvRows(path: string, extent?: CsvExtent): AsyncGenerator<RawRow> {
  const dec = new StringDecoder('utf8');
  const src = createReadStream(path, { highWaterMark: 256 * 1024 });
  let sep = '';
  let sepcc = 0;
  let pending = '';
  let first = true;

  let R = 0;
  let C = 0;
  let row: Cell[] = [];
  let rowHasValue = false;
  let parts: string[] = [];
  let cur = '';
  let cellLen = 0;
  let startcc = -1;
  let instr = false;
  let skipLF = false;
  const out: RawRow[] = [];

  const finishCell = () => {
    let s = parts.length ? parts.join('') + cur : cur;
    parts = [];
    cur = '';
    cellLen = 0;
    if (s.endsWith('\r')) s = s.slice(0, -1);
    if (s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') s = s.slice(1, -1).replace(/""/g, '"');
    if (s.length) {
      row[C] = s;
      rowHasValue = true;
    }
    if (extent) {
      if (C > extent.maxC) extent.maxC = C;
      if (R > extent.maxR) extent.maxR = R;
    }
    startcc = -1;
  };
  const endRow = () => {
    if (rowHasValue) out.push({ rowNumber: R + 1, cells: row });
    row = [];
    rowHasValue = false;
    C = 0;
    R++;
  };

  const feed = (str: string) => {
    let segStart = 0;
    for (let i = 0; i < str.length; i++) {
      const cc = str.charCodeAt(i);
      if (skipLF) {
        skipLF = false;
        if (cc === 0x0a) {
          segStart = i + 1;
          continue;
        }
      }
      if (startcc === -1) startcc = cc;
      if (cc === 0x22) {
        if (startcc === 0x22) instr = !instr;
      } else if (cc === 0x0d) {
        if (instr) continue;
        cur += str.slice(segStart, i);
        finishCell();
        endRow();
        skipLF = true;
        segStart = i + 1;
        continue;
      } else if (cc === sepcc || cc === 0x0a) {
        if (instr) continue;
        cur += str.slice(segStart, i);
        finishCell();
        if (cc === sepcc) C++;
        else endRow();
        segStart = i + 1;
        continue;
      }
      cellLen++;
    }
    cur += str.slice(segStart);
    if (cur.length > 65536) {
      parts.push(cur);
      cur = '';
    }
  };

  for await (const chunk of src) {
    let text = dec.write(chunk as Buffer);
    if (first) {
      pending += text;
      if (pending.length < 1100) continue;
      text = pending;
      pending = '';
      first = false;
      text = prepare(text);
    }
    feed(text);
    if (out.length) yield* out.splice(0, out.length);
  }
  let tail = dec.end();
  if (first) {
    tail = prepare(pending + tail);
    first = false;
  }
  if (tail) feed(tail);
  if (cellLen > 0 || cur.length > 0 || parts.length > 0) {
    finishCell();
    endRow();
  } else if (rowHasValue) endRow();
  if (out.length) yield* out.splice(0, out.length);

  function prepare(text: string): string {
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    if (text.slice(0, 4) === 'sep=') {
      if (text.charCodeAt(5) === 13 && text.charCodeAt(6) === 10) {
        sep = text.charAt(4);
        text = text.slice(7);
      } else if (text.charCodeAt(5) === 13 || text.charCodeAt(5) === 10) {
        sep = text.charAt(4);
        text = text.slice(6);
      } else sep = guessSeparator(text.slice(0, 1024));
    } else sep = guessSeparator(text.slice(0, 1024));
    sepcc = sep.charCodeAt(0);
    return text;
  }
}
