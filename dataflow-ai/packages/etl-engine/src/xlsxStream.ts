import { StringDecoder } from 'node:string_decoder';
import { SaxesParser, type SaxesTagPlain } from 'saxes';
import * as XLSX from 'xlsx';
import { excelSerialToIso, type Cell } from './parse';
import { assertSafeArchive, openZipEntry, readZipDirectory, type ZipEntry } from './zip';

/**
 * Streaming XLSX reader. The worksheet XML is parsed as it is inflated from disk, one row at a
 * time; only the shared-string table and the style table are kept in memory. Cell values follow
 * exactly the rules readWorkbook() + extractSheet() get from SheetJS with the options used there
 * (cached formula results, no formula evaluation, dates by number format, errors as "#ERROR"),
 * so a file reads the same whichever path handles it.
 */

export interface XlsxBook {
  path: string;
  entries: Map<string, ZipEntry>;
  sheets: { name: string; entry: string }[];
  /** cellXfs index → number-format is a date format */
  dateStyle: boolean[];
  sharedStringsEntry: string | null;
}

export interface RawRow {
  /** 1-based sheet row number */
  rowNumber: number;
  /** 0-based absolute column index → value */
  cells: Cell[];
}

const local = (n: string) => (n.includes(':') ? n.slice(n.indexOf(':') + 1) : n);
/** SheetJS unescapexml(…, true): _xHHHH_ escapes, then CRLF → LF. Entities are already decoded by the XML parser. */
const unescapeOoxml = (s: string) => s.replace(/_x([\da-fA-F]{4})_/g, (_m, c) => String.fromCharCode(parseInt(c, 16))).replace(/\r\n/g, '\n');

async function* entryText(book: { path: string }, entry: ZipEntry): AsyncGenerator<string> {
  const dec = new StringDecoder('utf8');
  for await (const chunk of openZipEntry(book.path, entry)) yield dec.write(chunk as Buffer);
  const rest = dec.end();
  if (rest) yield rest;
}

/** Feeds an entry through a SAX parser; `onTag` handlers fire as the XML streams. */
async function parseEntry(book: { path: string }, entry: ZipEntry, setup: (p: SaxesParser) => void) {
  const parser = new SaxesParser();
  setup(parser);
  for await (const text of entryText(book, entry)) parser.write(text);
  parser.close();
}

function resolveTarget(base: string, target: string) {
  if (target.startsWith('/')) return target.slice(1);
  const parts = base.split('/').slice(0, -1);
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}

async function readRels(book: { path: string; entries: Map<string, ZipEntry> }, relsPath: string) {
  const out = new Map<string, { target: string; type: string }>();
  const e = book.entries.get(relsPath);
  if (!e) return out;
  await parseEntry(book, e, (p) =>
    p.on('opentag', (t: SaxesTagPlain) => {
      if (local(t.name) === 'Relationship') out.set(String(t.attributes.Id), { target: String(t.attributes.Target), type: String(t.attributes.Type ?? '') });
    }),
  );
  return out;
}

export async function openXlsx(path: string): Promise<XlsxBook> {
  const list = readZipDirectory(path);
  assertSafeArchive(list);
  const entries = new Map(list.map((e) => [e.name, e]));
  const base = { path, entries };

  const rootRels = await readRels(base, '_rels/.rels');
  const office = [...rootRels.values()].find((r) => r.type.endsWith('/officeDocument'));
  const wbPath = office ? resolveTarget('', office.target) : 'xl/workbook.xml';
  const wbEntry = entries.get(wbPath);
  if (!wbEntry) throw new Error('Workbook part not found');
  const rels = await readRels(base, wbPath.replace(/([^/]+)$/, '_rels/$1.rels'));

  const sheets: { name: string; entry: string }[] = [];
  await parseEntry(base, wbEntry, (p) =>
    p.on('opentag', (t: SaxesTagPlain) => {
      if (local(t.name) !== 'sheet') return;
      const rid = Object.entries(t.attributes).find(([k]) => local(k) === 'id')?.[1];
      const rel = rid ? rels.get(String(rid)) : undefined;
      if (rel && rel.type.endsWith('/worksheet')) sheets.push({ name: String(t.attributes.name), entry: resolveTarget(wbPath, rel.target) });
    }),
  );

  // Styles: cellXfs[i].numFmtId → format string → date?
  const dateStyle: boolean[] = [];
  const stylesRel = [...rels.values()].find((r) => r.type.endsWith('/styles'));
  const stylesEntry = stylesRel ? entries.get(resolveTarget(wbPath, stylesRel.target)) : undefined;
  if (stylesEntry) {
    const custom = new Map<number, string>();
    const xfFmt: number[] = [];
    let inCellXfs = false;
    await parseEntry(base, stylesEntry, (p) => {
      p.on('opentag', (t: SaxesTagPlain) => {
        const n = local(t.name);
        if (n === 'numFmt') custom.set(Number(t.attributes.numFmtId), String(t.attributes.formatCode ?? ''));
        else if (n === 'cellXfs') inCellXfs = true;
        else if (n === 'xf' && inCellXfs) xfFmt.push(Number(t.attributes.numFmtId ?? 0));
      });
      p.on('closetag', (t: SaxesTagPlain) => {
        if (local(t.name) === 'cellXfs') inCellXfs = false;
      });
    });
    const table = XLSX.SSF.get_table() as Record<number, string>;
    for (const id of xfFmt) {
      const fmt = custom.get(id) ?? table[id];
      dateStyle.push(typeof fmt === 'string' && fmt !== '' && XLSX.SSF.is_date(fmt));
    }
  }

  const sstRel = [...rels.values()].find((r) => r.type.endsWith('/sharedStrings'));
  const sstPath = sstRel ? resolveTarget(wbPath, sstRel.target) : null;
  return { path, entries, sheets, dateStyle, sharedStringsEntry: sstPath && entries.has(sstPath) ? sstPath : null };
}

/** Shared strings: text of every <t> in an <si>, phonetic runs (<rPh>) excluded. */
async function loadSharedStrings(book: XlsxBook): Promise<string[]> {
  const out: string[] = [];
  if (!book.sharedStringsEntry) return out;
  let cur: string[] = [];
  let inT = false;
  let rPh = 0;
  await parseEntry(book, book.entries.get(book.sharedStringsEntry)!, (p) => {
    p.on('opentag', (t: SaxesTagPlain) => {
      const n = local(t.name);
      if (n === 'si') cur = [];
      else if (n === 'rPh') rPh++;
      else if (n === 't' && !rPh) inT = true;
    });
    p.on('text', (s: string) => inT && cur.push(s));
    p.on('cdata', (s: string) => inT && cur.push(s));
    p.on('closetag', (t: SaxesTagPlain) => {
      const n = local(t.name);
      if (n === 't') inT = false;
      else if (n === 'rPh') rPh--;
      else if (n === 'si') out.push(unescapeOoxml(cur.join('')));
    });
  });
  return out;
}

function colIndex(ref: string): number {
  let c = 0;
  for (let i = 0; i < ref.length; i++) {
    const k = ref.charCodeAt(i);
    if (k >= 65 && k <= 90) c = c * 26 + (k - 64);
    else if (k >= 97 && k <= 122) c = c * 26 + (k - 96);
    else break;
  }
  return c - 1;
}
const rowOf = (ref: string) => Number(ref.replace(/^[A-Za-z]+/, '')) || 0;

const datenumIso = (s: string) => (Date.parse(s.length === 10 ? `${s}T00:00:00Z` : s) - Date.UTC(1899, 11, 30)) / 86400000;

export interface SheetStream {
  /** 1-based first row of the sheet's declared range (<dimension>), as SheetJS uses it */
  startRow: number;
  rows: AsyncGenerator<RawRow>;
  /** The declared <dimension> and the bounds of the cells read so far (0-based), for the sheet's used range. */
  extent: { dimension: string | null; minR: number; minC: number; maxR: number; maxC: number };
}

/** Streams the rows of one worksheet in order. Rows without any value are not emitted. */
export async function streamXlsxSheet(book: XlsxBook, sheetName: string): Promise<SheetStream> {
  const sheet = book.sheets.find((s) => s.name === sheetName);
  if (!sheet) throw new Error(`Sheet "${sheetName}" not found`);
  const entry = book.entries.get(sheet.entry);
  if (!entry) throw new Error(`Sheet "${sheetName}" part is missing`);
  const sst = await loadSharedStrings(book);

  const parser = new SaxesParser();
  const ready: RawRow[] = [];
  let dimensionStart: number | null = null;
  const extent: SheetStream['extent'] = { dimension: null, minR: Infinity, minC: Infinity, maxR: -1, maxC: -1 };
  let firstRow: number | null = null;
  let rowNum = 0;
  let cells: Cell[] = [];
  let hasValue = false;
  let col = -1;
  let cT: string | undefined;
  let cS = 0;
  let cHasF = false;
  let vText: string[] | null = null;
  let isText: string[] | null = null;
  let inV = false;
  let inIsT = false;
  let rPh = 0;

  parser.on('opentag', (t: SaxesTagPlain) => {
    switch (local(t.name)) {
      case 'dimension': {
        const ref = String(t.attributes.ref ?? '');
        if (ref) {
          dimensionStart = rowOf(ref.split(':')[0]);
          extent.dimension = ref;
        }
        break;
      }
      case 'row':
        rowNum = t.attributes.r ? Number(t.attributes.r) : rowNum + 1;
        cells = [];
        hasValue = false;
        col = -1;
        break;
      case 'c':
        col = t.attributes.r ? colIndex(String(t.attributes.r)) : col + 1;
        cT = t.attributes.t ? String(t.attributes.t) : undefined;
        cS = t.attributes.s ? Number(t.attributes.s) : 0;
        cHasF = false;
        vText = null;
        isText = null;
        break;
      case 'v':
        inV = true;
        vText = [];
        break;
      case 'f':
        cHasF = true;
        break;
      case 'is':
        isText = [];
        break;
      case 'rPh':
        rPh++;
        break;
      case 't':
        if (isText && !rPh) inIsT = true;
        break;
    }
  });
  const onText = (s: string) => {
    if (inV && vText) vText.push(s);
    else if (inIsT && isText) isText.push(s);
  };
  parser.on('text', onText);
  parser.on('cdata', onText);
  parser.on('closetag', (t: SaxesTagPlain) => {
    switch (local(t.name)) {
      case 'v':
        inV = false;
        break;
      case 't':
        inIsT = false;
        break;
      case 'rPh':
        rPh--;
        break;
      case 'c': {
        const v = vText ? vText.join('') : undefined;
        let value: Cell | undefined;
        const type = cT ?? (v === undefined ? undefined : 'n');
        if (type === undefined) value = cHasF ? numberCell(0, cS) : undefined; // formula without cached value → 0, as SheetJS
        else if (type === 'n') value = v === '' || v === undefined ? undefined : numberCell(parseFloat(v), cS);
        else if (type === 's') value = v === undefined ? undefined : (sst[parseInt(v, 10)] ?? null);
        else if (type === 'str') value = v !== undefined ? unescapeOoxml(v) : '';
        else if (type === 'inlineStr') value = isText ? unescapeOoxml(isText.join('')) : '';
        else if (type === 'b') value = v === '1' || v === 'true' || v === 'TRUE';
        else if (type === 'd') value = v === undefined ? undefined : numberCell(datenumIso(v), cS);
        else if (type === 'e') value = '#ERROR';
        if (value !== undefined && col >= 0) {
          cells[col] = value;
          if (value !== null) hasValue = true;
          const r0 = rowNum - 1;
          if (r0 < extent.minR) extent.minR = r0;
          if (r0 > extent.maxR) extent.maxR = r0;
          if (col < extent.minC) extent.minC = col;
          if (col > extent.maxC) extent.maxC = col;
        }
        break;
      }
      case 'row':
        if (hasValue) {
          if (firstRow === null) firstRow = rowNum;
          ready.push({ rowNumber: rowNum, cells });
        }
        break;
    }
  });

  /** Numbers in a date-formatted style become ISO dates (as extractSheet does); others stay numbers. */
  function numberCell(n: number, style: number): Cell {
    return book.dateStyle[style] ? (excelSerialToIso(n) ?? n) : n;
  }

  const text = entryText(book, entry);
  // Read until the first row (or the dimension) is known so startRow is available up front.
  let done = false;
  while (dimensionStart === null && firstRow === null && !done) {
    const n = await text.next();
    if (n.done) {
      parser.close();
      done = true;
    } else parser.write(n.value);
  }
  async function* rows(): AsyncGenerator<RawRow> {
    yield* ready.splice(0, ready.length);
    if (done) return;
    for await (const chunk of text) {
      parser.write(chunk);
      yield* ready.splice(0, ready.length);
    }
    parser.close();
    yield* ready.splice(0, ready.length);
  }
  return { startRow: dimensionStart ?? firstRow ?? 1, rows: rows(), extent };
}
