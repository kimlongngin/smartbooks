/**
 * Builds an interactive native Excel dashboard workbook (.xlsx, zero macros):
 *   Dashboard  — company header, interactive Filter & View Mode dropdowns, clickable navigation buttons,
 *                live SUMIFS/AVERAGEIFS/COUNTIFS KPI cards, and native Excel charts that update live
 *                when the user changes any selector or view mode!
 *   Chart Data — live formula-driven series linked to Records + Dashboard selectors, plus dropdown option lists
 *   Records    — all filtered rows as an Excel Table (autofilter, typed number formats, optional Month helper)
 *   About      — provenance + quick guide on using the interactive Excel controls
 */
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { sanitizeExportCell } from '@dataflow/shared';

export type ValueFormat = 'currency' | 'percent' | 'integer' | 'number' | 'date' | 'text';

export interface ExcelKpi {
  title: string;
  value: number | null;
  previous: number | null;
  delta: number | null;
  format: ValueFormat;
  /** Legacy structured formula fallback */
  formula?: string | null;
  /** Target Records column key for live SUMIFS/AVERAGEIFS/COUNTIFS */
  columnKey?: string | null;
  /** Aggregation mode for this KPI */
  agg?: 'sum' | 'avg' | 'count' | 'ratio' | null;
  /** Optional denominator column key for ratio KPIs like Operating Margin */
  denominatorKey?: string | null;
  periodText?: string;
}

export interface ExcelChart {
  title: string;
  subtitle?: string;
  type: 'LINE' | 'AREA' | 'BAR' | 'HBAR' | 'DONUT';
  wide: boolean;
  dimensionLabel: string;
  dimensionKey?: string | null;
  isMonth?: boolean;
  categories: string[];
  series: {
    name: string;
    values: (number | null)[];
    format: ValueFormat;
    columnKey?: string | null;
    agg?: 'sum' | 'avg' | 'count' | null;
  }[];
}

export interface ExcelRecordColumn {
  key: string;
  header: string;
  format: ValueFormat;
}

export interface ExcelDashboardInput {
  company: string;
  title: string;
  datasetName: string;
  sourceFile?: string | null;
  templateName?: string | null;
  filtersText: string;
  generatedAt: Date;
  kpis: ExcelKpi[];
  charts: ExcelChart[];
  records: { columns: ExcelRecordColumn[]; rows: Record<string, unknown>[]; total: number };
}

const PALETTE = ['4F46E5', '0D9488', '6BD8CB', '3525CD', 'C3C0FF', '86F2E4', 'F59E0B', '64748B', 'A78BFA', '14B8A6'];
const NAVY = '101828';
const SLATE = '64748B';
const BORDER = 'E2E8F0';
const CANVAS = 'F8FAFC';

const NUMFMT: Record<ValueFormat, string> = {
  currency: '"$"#,##0.00',
  percent: '0.00%',
  integer: '#,##0',
  number: '#,##0.00',
  date: 'yyyy-mm-dd',
  text: '@',
};
const AXISFMT: Record<ValueFormat, string> = { currency: '"$"#,##0', percent: '0%', integer: '#,##0', number: '#,##0', date: 'General', text: 'General' };

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const colLetter = (n: number) => {
  let s = '';
  for (let x = n; x > 0; x = Math.floor((x - 1) / 26)) s = String.fromCharCode(65 + ((x - 1) % 26)) + s;
  return s;
};

function fmtDisplay(v: number | null, f: ValueFormat) {
  if (v === null || Number.isNaN(v)) return '—';
  if (f === 'currency') return `$${v.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
  if (f === 'percent') return `${(v * 100).toFixed(2)}%`;
  return v.toLocaleString('en-US', { maximumFractionDigits: f === 'integer' ? 0 : 2 });
}

function toMonthLabel(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  const s = raw instanceof Date ? raw.toISOString().slice(0, 7) : String(raw).slice(0, 7);
  if (/^\d{4}-\d{2}$/.test(s)) {
    const m = Number(s.slice(5, 7));
    if (m >= 1 && m <= 12) return `${MONTHS[m - 1]} ${s.slice(0, 4)}`;
  }
  return String(raw);
}

// ───────────────────────── Chart XML ─────────────────────────

interface ChartRefs {
  catRef: string;
  seriesRefs: { nameRef: string; valRef: string }[];
}

function richTitle(text: string) {
  return `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1200" b="1"/></a:pPr><a:r><a:rPr lang="en-US" sz="1200" b="1"><a:solidFill><a:srgbClr val="${NAVY}"/></a:solidFill><a:latin typeface="Inter"/></a:rPr><a:t>${xml(text)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>`;
}
function strCache(values: string[]) {
  return `<c:strCache><c:ptCount val="${values.length}"/>${values.map((v, i) => `<c:pt idx="${i}"><c:v>${xml(v)}</c:v></c:pt>`).join('')}</c:strCache>`;
}
function numCache(values: (number | null)[], f: ValueFormat) {
  return `<c:numCache><c:formatCode>${xml(NUMFMT[f])}</c:formatCode><c:ptCount val="${values.length}"/>${values
    .map((v, i) => (v === null || Number.isNaN(v) ? '' : `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`))
    .join('')}</c:numCache>`;
}
const txPr = (sz = 900) => `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${sz}"><a:solidFill><a:srgbClr val="${SLATE}"/></a:solidFill></a:defRPr></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr>`;
const lineSp = (color: string) => `<c:spPr><a:ln w="9525"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></a:ln></c:spPr>`;

function axes(c: ExcelChart, horizontal: boolean) {
  const valFmt = AXISFMT[c.series[0]?.format ?? 'number'];
  return (
    `<c:catAx><c:axId val="5001"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="${horizontal ? 'l' : 'b'}"/>` +
    `<c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/>${lineSp(BORDER)}${txPr()}` +
    `<c:crossAx val="5002"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx>` +
    `<c:valAx><c:axId val="5002"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="${horizontal ? 'b' : 'l'}"/>` +
    `<c:majorGridlines>${lineSp('EEF2F7')}</c:majorGridlines><c:numFmt formatCode="${xml(valFmt)}" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/>` +
    `<c:spPr><a:ln><a:noFill/></a:ln></c:spPr>${txPr()}<c:crossAx val="5001"/><c:crosses val="autoZero"/><c:crossBetween val="${c.type === 'AREA' || c.type === 'LINE' ? 'midCat' : 'between'}"/></c:valAx>`
  );
}

function chartXml(c: ExcelChart, refs: ChartRefs): string {
  const cat = `<c:cat><c:strRef><c:f>${xml(refs.catRef)}</c:f>${strCache(c.categories)}</c:strRef></c:cat>`;
  const ser = (i: number, extra: string, body = '') => {
    const s = c.series[i];
    const r = refs.seriesRefs[i];
    return `<c:ser><c:idx val="${i}"/><c:order val="${i}"/><c:tx><c:strRef><c:f>${xml(r.nameRef)}</c:f>${strCache([s.name])}</c:strRef></c:tx>${extra}${body}${cat}<c:val><c:numRef><c:f>${xml(r.valRef)}</c:f>${numCache(s.values, s.format)}</c:numRef></c:val>`;
  };
  let plot = '';
  if (c.type === 'BAR' || c.type === 'HBAR') {
    const sers = c.series.map((_, i) => ser(i, `<c:spPr><a:solidFill><a:srgbClr val="${PALETTE[i % PALETTE.length]}"/></a:solidFill></c:spPr><c:invertIfNegative val="0"/>`) + '</c:ser>').join('');
    plot = `<c:barChart><c:barDir val="${c.type === 'HBAR' ? 'bar' : 'col'}"/><c:grouping val="clustered"/><c:varyColors val="0"/>${sers}<c:gapWidth val="60"/><c:axId val="5001"/><c:axId val="5002"/></c:barChart>${axes(c, c.type === 'HBAR')}`;
  } else if (c.type === 'LINE') {
    const sers = c.series
      .map((_, i) => ser(i, `<c:spPr><a:ln w="28575" cap="rnd"><a:solidFill><a:srgbClr val="${PALETTE[i % PALETTE.length]}"/></a:solidFill><a:round/></a:ln></c:spPr><c:marker><c:symbol val="none"/></c:marker>`) + '<c:smooth val="1"/></c:ser>')
      .join('');
    plot = `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${sers}<c:marker val="1"/><c:axId val="5001"/><c:axId val="5002"/></c:lineChart>${axes(c, false)}`;
  } else if (c.type === 'AREA') {
    const sers = c.series
      .map((_, i) => ser(i, `<c:spPr><a:solidFill><a:srgbClr val="${PALETTE[i % PALETTE.length]}"><a:alpha val="${i === 0 ? 45000 : 70000}"/></a:srgbClr></a:solidFill><a:ln w="19050"><a:solidFill><a:srgbClr val="${PALETTE[i % PALETTE.length]}"/></a:solidFill></a:ln></c:spPr>`) + '</c:ser>')
      .join('');
    plot = `<c:areaChart><c:grouping val="standard"/><c:varyColors val="0"/>${sers}<c:axId val="5001"/><c:axId val="5002"/></c:areaChart>${axes(c, false)}`;
  } else {
    const dpts = c.categories.map((_, j) => `<c:dPt><c:idx val="${j}"/><c:spPr><a:solidFill><a:srgbClr val="${PALETTE[j % PALETTE.length]}"/></a:solidFill><a:ln w="12700"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:ln></c:spPr></c:dPt>`).join('');
    const lbls = `<c:dLbls><c:numFmt formatCode="0.0%" sourceLinked="0"/><c:showLegendKey val="0"/><c:showVal val="0"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="1"/><c:showBubbleSize val="0"/></c:dLbls>`;
    plot = `<c:doughnutChart><c:varyColors val="1"/>${ser(0, '', dpts + lbls)}</c:ser><c:firstSliceAng val="0"/><c:holeSize val="55"/></c:doughnutChart>`;
  }
  const showLegend = c.type === 'DONUT' || c.series.length > 1;
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<c:roundedCorners val="0"/><c:chart>${richTitle(c.title)}<c:autoTitleDeleted val="0"/><c:plotArea><c:layout/>${plot}<c:spPr><a:noFill/></c:spPr></c:plotArea>` +
    (showLegend ? `<c:legend><c:legendPos val="${c.type === 'DONUT' ? 'r' : 'b'}"/><c:overlay val="0"/>${txPr()}</c:legend>` : '') +
    `<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart>` +
    `<c:spPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:ln w="9525"><a:solidFill><a:srgbClr val="${BORDER}"/></a:solidFill></a:ln></c:spPr>` +
    `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr><a:latin typeface="Inter"/></a:defRPr></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr></c:chartSpace>`
  );
}

interface Anchor {
  col: number; // 0-based
  row: number;
  col2: number;
  row2: number;
}

function drawingXml(anchors: Anchor[]) {
  const a = anchors
    .map(
      (an, i) =>
        `<xdr:twoCellAnchor editAs="oneCell"><xdr:from><xdr:col>${an.col}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${an.row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>` +
        `<xdr:to><xdr:col>${an.col2}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${an.row2}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>` +
        `<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${i + 2}" name="Chart ${i + 1}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>` +
        `<xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">` +
        `<c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId${i + 1}"/>` +
        `</a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>`,
    )
    .join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">${a}</xdr:wsDr>`;
}

async function injectCharts(buf: Buffer, sheetName: string, charts: { xml: string; anchor: Anchor }[]): Promise<Buffer> {
  if (!charts.length) return buf;
  const zip = await JSZip.loadAsync(buf);
  const wbXml = await zip.file('xl/workbook.xml')!.async('string');
  const relsXml = await zip.file('xl/_rels/workbook.xml.rels')!.async('string');
  const sheetTag = [...wbXml.matchAll(/<sheet\b[^>]*>/g)].map((m) => m[0]).find((t) => t.includes(`name="${xml(sheetName)}"`));
  const rid = sheetTag?.match(/r:id="([^"]+)"/)?.[1];
  const target = rid ? [...relsXml.matchAll(/<Relationship\b[^>]*>/g)].map((m) => m[0]).find((t) => t.includes(`Id="${rid}"`))?.match(/Target="([^"]+)"/)?.[1] : null;
  if (!target) throw new Error(`Worksheet ${sheetName} not found in package`);
  const sheetPath = `xl/${target.replace(/^\/?xl\//, '')}`;
  const sheetFile = sheetPath.split('/').pop()!;
  const sheetRelsPath = `xl/worksheets/_rels/${sheetFile}.rels`;

  const drawingName = 'drawingDash1.xml';
  zip.file(`xl/drawings/${drawingName}`, drawingXml(charts.map((c) => c.anchor)));
  zip.file(
    `xl/drawings/_rels/${drawingName}.rels`,
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${charts
      .map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chartDash${i + 1}.xml"/>`)
      .join('')}</Relationships>`,
  );
  charts.forEach((c, i) => zip.file(`xl/charts/chartDash${i + 1}.xml`, c.xml));

  const relId = 'rIdDashDrawing1';
  const existing = zip.file(sheetRelsPath) ? await zip.file(sheetRelsPath)!.async('string') : null;
  const rel = `<Relationship Id="${relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/${drawingName}"/>`;
  zip.file(
    sheetRelsPath,
    existing
      ? existing.replace('</Relationships>', `${rel}</Relationships>`)
      : `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rel}</Relationships>`,
  );

  let sheetXml = await zip.file(sheetPath)!.async('string');
  if (!/xmlns:r="/.test(sheetXml.slice(0, 600))) sheetXml = sheetXml.replace('<worksheet ', '<worksheet xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ');
  const tag = `<drawing r:id="${relId}"/>`;
  const before = ['<legacyDrawing', '<legacyDrawingHF', '<picture', '<oleObjects', '<controls', '<webPublishItems', '<tableParts', '<extLst', '</worksheet>'].map((t) => sheetXml.indexOf(t)).filter((i) => i >= 0);
  const at = Math.min(...before);
  sheetXml = sheetXml.slice(0, at) + tag + sheetXml.slice(at);
  zip.file(sheetPath, sheetXml);

  let ct = await zip.file('[Content_Types].xml')!.async('string');
  const overrides =
    `<Override PartName="/xl/drawings/${drawingName}" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>` +
    charts.map((_, i) => `<Override PartName="/xl/charts/chartDash${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`).join('');
  ct = ct.replace('</Types>', `${overrides}</Types>`);
  zip.file('[Content_Types].xml', ct);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

// ───────────────────────── Workbook ─────────────────────────

const GRID_COLS = 24; // dashboard canvas = columns B..Y
const FIRST = 2; // column B (1-based)

interface FilterDef {
  key: string;
  label: string;
  recColLetter: string;
  values: string[]; // ['All', ...unique]
  selectorCellRef: string; // e.g. Dashboard!$C$6
}

export async function buildExcelDashboard(input: ExcelDashboardInput): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = `${input.company} · AutoBooks AutoBooks`;
  wb.company = input.company;
  wb.title = input.title;
  wb.created = input.generatedAt;
  wb.calcProperties.fullCalcOnLoad = true;

  const dash = wb.addWorksheet('Dashboard', { views: [{ showGridLines: false, zoomScale: 90 }], properties: { tabColor: { argb: 'FF4F46E5' } } });
  const data = wb.addWorksheet('Chart Data', { properties: { tabColor: { argb: 'FF0D9488' } } });
  const rec = wb.addWorksheet('Records', { views: [{ state: 'frozen', ySplit: 1 }] });
  const about = wb.addWorksheet('About');

  // ── Records table (add a Month helper column if any date column exists so Monthly Trend charts filter live!) ──
  const baseCols = [...input.records.columns];
  const dateCol = baseCols.find((c) => c.format === 'date');
  const hasMonthCol = Boolean(dateCol);
  const usedHeaders = new Set(baseCols.map((c) => c.header.toLowerCase()));
  const monthHeader = usedHeaders.has('month') ? 'Period Month' : 'Month';
  const cols: ExcelRecordColumn[] = hasMonthCol ? [...baseCols, { key: '__month_label', header: monthHeader, format: 'text' }] : baseCols;

  const colLetterByKey = new Map<string, string>();
  cols.forEach((c, idx) => colLetterByKey.set(c.key, colLetter(idx + 1)));

  rec.columns = cols.map((c) => ({ key: c.key, width: Math.min(40, Math.max(12, c.header.length + 4)) }));
  const rowCount = input.records.rows.length;
  const lastRecRow = Math.max(2, rowCount + 1);
  const recordsComplete = rowCount > 0 && rowCount === input.records.total;

  if (cols.length) {
    rec.addTable({
      name: 'Records',
      ref: 'A1',
      headerRow: true,
      style: { theme: 'TableStyleMedium2', showRowStripes: true },
      columns: cols.map((c) => ({ name: c.header, filterButton: true })),
      rows: rowCount
        ? input.records.rows.map((r) =>
            cols.map((c) => {
              if (c.key === '__month_label' && dateCol) {
                return toMonthLabel(r[dateCol.key]);
              }
              const v = r[c.key];
              if (v === null || v === undefined) return null;
              if (c.format === 'date' && typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return new Date(`${v}T00:00:00Z`);
              if (['currency', 'percent', 'integer', 'number'].includes(c.format) && typeof v !== 'number' && v !== '' && !Number.isNaN(Number(v))) return Number(v);
              return sanitizeExportCell(v) as string | number;
            }),
          )
        : [cols.map(() => null)],
    });
    cols.forEach((c, i) => (rec.getColumn(i + 1).numFmt = NUMFMT[c.format] === '@' ? 'General' : NUMFMT[c.format]));
  }

  // ── Detect up to 3 interactive Dimension Filter dropdowns from Records ──
  const activeFilters: FilterDef[] = [];
  if (recordsComplete) {
    const candidateKeys: string[] = [];
    // Prioritize dimensions used in charts, plus Month if available
    for (const c of input.charts) {
      if (c.isMonth && hasMonthCol && !candidateKeys.includes('__month_label')) candidateKeys.push('__month_label');
      else if (c.dimensionKey && colLetterByKey.has(c.dimensionKey) && !candidateKeys.includes(c.dimensionKey)) candidateKeys.push(c.dimensionKey);
    }
    for (const col of cols) {
      if (col.format === 'text' && !candidateKeys.includes(col.key)) candidateKeys.push(col.key);
    }

    for (const key of candidateKeys) {
      if (activeFilters.length >= 3) break;
      const colMeta = cols.find((c) => c.key === key);
      const letter = colLetterByKey.get(key);
      if (!colMeta || !letter) continue;
      const uniq = new Set<string>();
      for (const r of input.records.rows) {
        const val = key === '__month_label' && dateCol ? toMonthLabel(r[dateCol.key]) : r[key];
        const s = val === null || val === undefined ? '' : String(val).trim();
        if (s) uniq.add(s);
        if (uniq.size > 60) break;
      }
      if (uniq.size >= 2 && uniq.size <= 60) {
        const sorted = key === '__month_label' ? [...uniq] : [...uniq].sort();
        activeFilters.push({
          key,
          label: colMeta.header,
          recColLetter: letter,
          values: ['All', ...sorted],
          selectorCellRef: '', // filled when placing Control Panel
        });
      }
    }
  }

  // ── Helper: build criteria string for SUMIFS / AVERAGEIFS / COUNTIFS ──
  const recRange = (letter: string) => `Records!$${letter}$2:$${letter}$${lastRecRow}`;
  const buildFilterCriteriaArgs = (excludeKey?: string): string[] => {
    const args: string[] = [];
    for (const f of activeFilters) {
      if (excludeKey && f.key === excludeKey) continue;
      args.push(`${recRange(f.recColLetter)},IF(${f.selectorCellRef}="All","*",${f.selectorCellRef})`);
    }
    return args;
  };

  // ── Dashboard Canvas Layout ──
  dash.getColumn(1).width = 2;
  for (let i = 0; i < GRID_COLS; i++) dash.getColumn(FIRST + i).width = 6.2;
  dash.getColumn(FIRST + GRID_COLS).width = 2;
  const fillRange = (r1: number, r2: number, c1: number, c2: number, argb: string) => {
    for (let rr = r1; rr <= r2; rr++) for (let cc = c1; cc <= c2; cc++) dash.getCell(rr, cc).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb } };
  };

  // Header band (rows 1–3)
  fillRange(1, 8, 1, FIRST + GRID_COLS, `FF${CANVAS}`);
  dash.mergeCells(1, FIRST, 1, FIRST + GRID_COLS - 1);
  dash.getCell(1, FIRST).value = input.company.toUpperCase();
  dash.getCell(1, FIRST).font = { bold: true, size: 10, color: { argb: 'FF4F46E5' } };

  dash.mergeCells(2, FIRST, 2, FIRST + GRID_COLS - 1);
  dash.getCell(2, FIRST).value = input.title;
  dash.getCell(2, FIRST).font = { bold: true, size: 20, color: { argb: `FF${NAVY}` } };
  dash.getRow(2).height = 30;

  dash.mergeCells(3, FIRST, 3, FIRST + GRID_COLS - 1);
  dash.getCell(3, FIRST).value = `Dataset: ${input.datasetName}${input.sourceFile ? ` (${input.sourceFile})` : ''}${input.templateName ? `  •  Template: ${input.templateName}` : ''}  •  Generated ${input.generatedAt.toISOString().replace('T', ' ').slice(0, 16)} UTC`;
  dash.getCell(3, FIRST).font = { size: 9, color: { argb: `FF${SLATE}` } };

  // ── Interactive Control Panel (Rows 5–7): Dropdown Selectors + View Mode + Clickable Navigation Buttons ──
  const ctrlRowLabel = 5;
  const ctrlRowInput = 6;
  dash.getRow(ctrlRowLabel).height = 16;
  dash.getRow(ctrlRowInput).height = 24;

  // Style panel container background (white card with subtle indigo top accent)
  const thinBorder = { style: 'thin' as const, color: { argb: `FF${BORDER}` } };
  const indigoBorder = { style: 'thin' as const, color: { argb: 'FF6366F1' } };
  for (let rr = ctrlRowLabel; rr <= ctrlRowInput + 1; rr++) {
    for (let cc = FIRST; cc <= FIRST + GRID_COLS - 1; cc++) {
      const cell = dash.getCell(rr, cc);
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFFFF' } };
      cell.border = {
        top: rr === ctrlRowLabel ? { style: 'medium', color: { argb: 'FF4F46E5' } } : undefined,
        bottom: rr === ctrlRowInput + 1 ? thinBorder : undefined,
        left: cc === FIRST ? thinBorder : undefined,
        right: cc === FIRST + GRID_COLS - 1 ? thinBorder : undefined,
      };
    }
  }
  dash.getRow(ctrlRowInput + 1).height = 6;

  // Store dropdown option lists in hidden columns AA..AD on the SAME Dashboard sheet
  // (Standard OOXML <dataValidations> requires same-sheet ranges; cross-sheet refs trigger Excel repair!)
  const LIST_COL_START = 27; // Column AA
  const viewModeListCol = colLetter(LIST_COL_START);
  dash.getColumn(LIST_COL_START).hidden = true;
  dash.getCell(1, LIST_COL_START).value = 'View Modes';
  ['SUM', 'AVERAGE', 'COUNT'].forEach((v, idx) => {
    dash.getCell(idx + 2, LIST_COL_START).value = v;
  });

  // Place up to 3 Filter Dropdowns (columns B..S, 6 cols each)
  activeFilters.forEach((f, idx) => {
    const c1 = FIRST + idx * 6;
    const c2 = c1 + 5;
    const listColIdx = LIST_COL_START + 1 + idx;
    const listColLet = colLetter(listColIdx);
    dash.getColumn(listColIdx).hidden = true;
    dash.getCell(1, listColIdx).value = `${f.label} Options`;
    f.values.forEach((v, vi) => {
      dash.getCell(vi + 2, listColIdx).value = sanitizeExportCell(v) as string;
    });

    dash.mergeCells(ctrlRowLabel, c1, ctrlRowLabel, c2);
    const lbl = dash.getCell(ctrlRowLabel, c1);
    lbl.value = `FILTER: ${f.label.toUpperCase()}`;
    lbl.font = { bold: true, size: 8, color: { argb: `FF${SLATE}` } };
    lbl.alignment = { indent: 1, vertical: 'bottom' };

    dash.mergeCells(ctrlRowInput, c1, ctrlRowInput, c2);
    const sel = dash.getCell(ctrlRowInput, c1);
    sel.value = 'All';
    sel.font = { bold: true, size: 10, color: { argb: 'FF312E81' } };
    sel.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEEF2FF' } };
    sel.alignment = { indent: 1, vertical: 'middle' };
    sel.border = { top: indigoBorder, bottom: indigoBorder, left: indigoBorder, right: indigoBorder };
    sel.dataValidation = {
      type: 'list',
      allowBlank: false,
      formulae: [`$${listColLet}$2:$${listColLet}$${f.values.length + 1}`],
      showInputMessage: true,
      promptTitle: `Filter by ${f.label}`.slice(0, 32),
      prompt: 'Choose a value or select "All" to view everything.',
    };
    f.selectorCellRef = `Dashboard!$${colLetter(c1)}$${ctrlRowInput}`;
  });

  // View Mode Selector (SUM / AVERAGE / COUNT) — columns T..Y (6 cols)
  const viewModeCol1 = FIRST + 18;
  const viewModeCol2 = FIRST + 23;
  const viewModeRef = `Dashboard!$${colLetter(viewModeCol1)}$${ctrlRowInput}`;
  dash.mergeCells(ctrlRowLabel, viewModeCol1, ctrlRowLabel, viewModeCol2);
  const vmLbl = dash.getCell(ctrlRowLabel, viewModeCol1);
  vmLbl.value = 'VIEW MODE (SUM / AVG / COUNT)';
  vmLbl.font = { bold: true, size: 8, color: { argb: 'FF0F766E' } };
  vmLbl.alignment = { indent: 1, vertical: 'bottom' };

  dash.mergeCells(ctrlRowInput, viewModeCol1, ctrlRowInput, viewModeCol2);
  const vmSel = dash.getCell(ctrlRowInput, viewModeCol1);
  vmSel.value = 'SUM';
  vmSel.font = { bold: true, size: 10, color: { argb: 'FF0F766E' } };
  vmSel.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFCCFBF1' } };
  vmSel.alignment = { horizontal: 'center', vertical: 'middle' };
  const tealBorder = { style: 'thin' as const, color: { argb: 'FF0D9488' } };
  vmSel.border = { top: tealBorder, bottom: tealBorder, left: tealBorder, right: tealBorder };
  vmSel.dataValidation = {
    type: 'list',
    allowBlank: false,
    formulae: [`$${viewModeListCol}$2:$${viewModeListCol}$4`],
    showInputMessage: true,
    promptTitle: 'Change Dashboard View',
    prompt: 'Switch KPIs & Charts live between SUM, AVERAGE, and COUNT.',
  };

  // ── Chart Data blocks (with LIVE SUMIFS / AVERAGEIFS / COUNTIFS formulas!) ──
  data.getColumn(1).width = 28;
  let r = 1;
  const refs: ChartRefs[] = [];
  for (let ci = 0; ci < input.charts.length; ci++) {
    const c = input.charts[ci];
    const cats = c.type === 'HBAR' ? [...c.categories].reverse() : c.categories;
    const series = c.type === 'HBAR' ? c.series.map((s) => ({ ...s, values: [...s.values].reverse() })) : c.series;
    const dimKey = c.isMonth && hasMonthCol ? '__month_label' : c.dimensionKey ?? null;
    const dimColLetter = dimKey ? colLetterByKey.get(dimKey) ?? null : null;

    data.getCell(r, 1).value = c.title;
    data.getCell(r, 1).font = { bold: true, size: 12, color: { argb: `FF${NAVY}` } };
    r++;
    const header = r;
    data.getCell(header, 1).value = c.dimensionLabel;
    series.forEach((s, i) => (data.getCell(header, i + 2).value = s.name));
    data.getRow(header).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    for (let i = 1; i <= series.length + 1; i++) data.getCell(header, i).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4F46E5' } };

    const extraFilterArgs = buildFilterCriteriaArgs(dimKey ?? undefined);

    cats.forEach((cat, j) => {
      const dataRow = header + 1 + j;
      data.getCell(dataRow, 1).value = sanitizeExportCell(cat) as string;
      series.forEach((s, i) => {
        const cell = data.getCell(dataRow, i + 2);
        const valColLetter = s.columnKey ? colLetterByKey.get(s.columnKey) ?? null : null;
        const cached = s.values[j];

        if (recordsComplete && dimColLetter) {
          // Check if this chart's own dimension is also filtered on Dashboard: if so, zero out non-selected categories!
          const matchingFilter = activeFilters.find((af) => af.key === dimKey);
          const allCrit = [`${recRange(dimColLetter)},$A${dataRow}`, ...extraFilterArgs].join(',');

          let innerFormula: string;
          if (!valColLetter || s.agg === 'count') {
            innerFormula = `COUNTIFS(${allCrit})`;
          } else {
            const valRng = recRange(valColLetter);
            innerFormula = `IF(${viewModeRef}="AVERAGE",IFERROR(AVERAGEIFS(${valRng},${allCrit}),0),IF(${viewModeRef}="COUNT",COUNTIFS(${allCrit}),SUMIFS(${valRng},${allCrit})))`;
          }

          const finalFormula = matchingFilter
            ? `IF(OR(${matchingFilter.selectorCellRef}="All",${matchingFilter.selectorCellRef}=$A${dataRow}),${innerFormula},0)`
            : innerFormula;

          cell.value = { formula: finalFormula, result: cached ?? 0 };
        } else {
          cell.value = cached;
        }
        cell.numFmt = NUMFMT[s.format];
      });
    });

    series.forEach((_, i) => (data.getColumn(i + 2).width = Math.max(data.getColumn(i + 2).width ?? 10, 18)));
    const last = header + Math.max(cats.length, 1);
    refs.push({
      catRef: `'Chart Data'!$A$${header + 1}:$A$${last}`,
      seriesRefs: series.map((_, i) => ({ nameRef: `'Chart Data'!$${colLetter(i + 2)}$${header}`, valRef: `'Chart Data'!$${colLetter(i + 2)}$${header + 1}:$${colLetter(i + 2)}$${last}` })),
    });
    input.charts[ci] = { ...c, categories: cats, series };
    r = last + 3;
  }

  // ── KPI cards (starting row 9), up to 4 per row — 100% live & #NAME?-free! ──
  let row = 9;
  const kpis = input.kpis;
  const perRow = Math.min(4, Math.max(1, kpis.length));
  const span = Math.floor(GRID_COLS / perRow);
  const kpiFilterArgs = buildFilterCriteriaArgs();
  const firstColLetter = colLetter(1);

  for (let k = 0; k < kpis.length; k += perRow) {
    fillRange(row - 1, row + 4, 1, FIRST + GRID_COLS, `FF${CANVAS}`);
    kpis.slice(k, k + perRow).forEach((kpi, i) => {
      const c1 = FIRST + i * span;
      const c2 = c1 + span - 2;
      for (let rr = row; rr <= row + 3; rr++)
        for (let cc = c1; cc <= c2; cc++) {
          const cell = dash.getCell(rr, cc);
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFFFF' } };
          cell.border = { top: rr === row ? thinBorder : undefined, bottom: rr === row + 3 ? thinBorder : undefined, left: cc === c1 ? thinBorder : undefined, right: cc === c2 ? thinBorder : undefined };
        }
      dash.mergeCells(row, c1, row, c2);
      const label = dash.getCell(row, c1);
      label.value = kpi.title.toUpperCase();
      label.font = { bold: true, size: 9, color: { argb: `FF${SLATE}` } };
      label.alignment = { indent: 1, vertical: 'bottom' };

      dash.mergeCells(row + 1, c1, row + 2, c2);
      const val = dash.getCell(row + 1, c1);

      let liveFormula: string | null = null;
      if (recordsComplete) {
        const critStr = kpiFilterArgs.join(',');
        if (kpi.agg === 'count' || kpi.formula === 'ROWS(Records)') {
          // Fixes #NAME? permanently using classic COUNTIFS / COUNTA
          liveFormula = critStr
            ? `COUNTIFS(${recRange(firstColLetter)},"<>",${critStr})`
            : `COUNTA(${recRange(firstColLetter)})`;
        } else if (kpi.agg === 'ratio' && kpi.columnKey && kpi.denominatorKey) {
          const numL = colLetterByKey.get(kpi.columnKey);
          const denL = colLetterByKey.get(kpi.denominatorKey);
          if (numL && denL) {
            const numExpr = critStr ? `SUMIFS(${recRange(numL)},${critStr})` : `SUM(${recRange(numL)})`;
            const denExpr = critStr ? `SUMIFS(${recRange(denL)},${critStr})` : `SUM(${recRange(denL)})`;
            liveFormula = `IFERROR(${numExpr}/${denExpr},0)`;
          }
        } else if (kpi.columnKey && colLetterByKey.has(kpi.columnKey)) {
          const l = colLetterByKey.get(kpi.columnKey)!;
          const rng = recRange(l);
          const sumExpr = critStr ? `SUMIFS(${rng},${critStr})` : `SUM(${rng})`;
          const avgExpr = critStr ? `IFERROR(AVERAGEIFS(${rng},${critStr}),0)` : `IFERROR(AVERAGE(${rng}),0)`;
          const cntExpr = critStr ? `COUNTIFS(${rng},"<>",${critStr})` : `COUNT(${rng})`;
          liveFormula = `IF(${viewModeRef}="AVERAGE",${avgExpr},IF(${viewModeRef}="COUNT",${cntExpr},${sumExpr}))`;
        } else if (kpi.formula && !kpi.formula.includes('ROWS(Records)')) {
          liveFormula = kpi.formula;
        }
      }

      val.value = liveFormula ? { formula: liveFormula, result: kpi.value ?? 0 } : kpi.value;
      val.numFmt = NUMFMT[kpi.format];
      val.font = { bold: true, size: 22, color: { argb: `FF${NAVY}` } };
      val.alignment = { indent: 1, vertical: 'middle' };

      dash.mergeCells(row + 3, c1, row + 3, c2);
      const d = dash.getCell(row + 3, c1);
      const up = (kpi.delta ?? 0) >= 0;
      d.value =
        kpi.delta === null
          ? kpi.periodText ?? 'Live formula linked to filters'
          : `${up ? '▲' : '▼'} ${(Math.abs(kpi.delta) * 100).toFixed(1)}% vs previous period (${fmtDisplay(kpi.previous, kpi.format)})`;
      d.font = { size: 9, color: { argb: kpi.delta === null ? `FF${SLATE}` : up ? 'FF0D9488' : 'FFBA1A1A' } };
      d.alignment = { indent: 1 };
    });
    dash.getRow(row).height = 20;
    dash.getRow(row + 1).height = 18;
    dash.getRow(row + 2).height = 18;
    row += 5;
  }

  // Chart grid
  const placed: { xml: string; anchor: Anchor }[] = [];
  const CHART_ROWS = 18;
  let half = 0;
  input.charts.forEach((c, i) => {
    const wide = c.wide;
    if (wide && half === 1) {
      row += CHART_ROWS + 1;
      half = 0;
    }
    const startCol = FIRST - 1 + (wide ? 0 : half * (GRID_COLS / 2));
    const width = wide ? GRID_COLS : GRID_COLS / 2;
    placed.push({ xml: chartXml(c, refs[i]), anchor: { col: startCol, row: row - 1, col2: startCol + width - (wide ? 0 : 1), row2: row - 1 + CHART_ROWS } });
    if (wide) row += CHART_ROWS + 1;
    else if (half === 0) half = 1;
    else {
      half = 0;
      row += CHART_ROWS + 1;
    }
  });
  if (half === 1) row += CHART_ROWS + 1;
  fillRange(13, Math.max(row, 14), 1, FIRST + GRID_COLS, `FF${CANVAS}`);
  dash.getCell(row + 1, FIRST).value =
    'Interactive Excel Dashboard: Use the Filter dropdowns & View Mode selector (SUM / AVERAGE / COUNT) at the top to dynamically update all KPIs and charts. Source: PostgreSQL via AutoBooks.';
  dash.getCell(row + 1, FIRST).font = { italic: true, size: 9, color: { argb: `FF${SLATE}` } };

  dash.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9, margins: { left: 0.3, right: 0.3, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 } };

  // ── About & Interactive Guide ──
  about.columns = [{ width: 28 }, { width: 92 }];
  const aboutRows: [string, string | number][] = [
    ['Company', input.company],
    ['Dashboard', input.title],
    ['Dataset', input.datasetName],
    ['Source file', input.sourceFile ?? ''],
    ['Template', input.templateName ?? ''],
    ['Initial Web Filters', input.filtersText],
    ['Interactive Excel Filters', activeFilters.map((f) => f.label).join(', ') || 'None'],
    ['View Mode Options', 'SUM, AVERAGE, COUNT (switch live on Dashboard row 6)'],
    ['Records exported', input.records.rows.length],
    ['Records matching filters', input.records.total],
    ['Generated (UTC)', input.generatedAt.toISOString()],
    ['How to Reset Filters', 'On the Dashboard sheet, select "All" in any Filter dropdown and "SUM" in View Mode.'],
  ];
  aboutRows.forEach(([k, v]) => about.addRow([k, sanitizeExportCell(v) as string | number]));
  about.getColumn(1).font = { bold: true };

  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  return injectCharts(buf, 'Dashboard', placed);
}
