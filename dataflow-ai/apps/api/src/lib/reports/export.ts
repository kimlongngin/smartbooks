/** Report files: Excel (styled), CSV and PDF, one report or a batch. */
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { KHMER_CHAR_RE, KHMER_RUN_SPLIT_RE, resolveKhmerFonts } from '../documentStudioEngine';
import type { ReportColumn, ReportResult, ReportRow } from './core';

export type Lang = 'en' | 'km';
const label = (c: ReportColumn, lang: Lang) => (lang === 'km' && c.labelKm ? c.labelKm : c.label);
const title = (r: ReportResult, lang: Lang) => (lang === 'km' ? r.titleKm || r.title : r.title);

function fmtCell(v: unknown, c: ReportColumn): string {
  if (v == null || v === '') return '';
  if (typeof v === 'number') {
    if (c.type === 'money') return v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    if (c.type === 'percent') return `${v.toFixed(1)}%`;
    return v.toLocaleString('en-US', { maximumFractionDigits: 2 });
  }
  return String(v);
}

// ── CSV ─────────────────────────────────────────────────────────────────────

export function toCsv(r: ReportResult, lang: Lang = 'en'): string {
  const esc = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const lines = [r.columns.map((c) => esc(label(c, lang))).join(',')];
  for (const row of r.rows) {
    lines.push(
      r.columns
        .map((c, i) => {
          const v = row.cells[c.key];
          const s = typeof v === 'number' ? String(v) : v == null ? '' : String(v);
          return esc(i === 0 && row.level ? `${'  '.repeat(row.level)}${s}` : s);
        })
        .join(','),
    );
  }
  return '\ufeff' + lines.join('\n');
}

// ── Excel ───────────────────────────────────────────────────────────────────

const sheetName = (s: string, used: Set<string>) => {
  let base = s.replace(/[\\/?*[\]:]/g, ' ').slice(0, 28).trim() || 'Report';
  let name = base;
  let i = 2;
  while (used.has(name)) name = `${base.slice(0, 25)} ${i++}`;
  used.add(name);
  return name;
};

export function addReportSheet(wb: ExcelJS.Workbook, r: ReportResult, lang: Lang, used = new Set<string>()) {
  const ws = wb.addWorksheet(sheetName(title(r, lang), used), { views: [{ state: 'frozen', ySplit: 5 }] });
  const n = r.columns.length;
  ws.mergeCells(1, 1, 1, Math.max(n, 1));
  ws.getCell(1, 1).value = r.companyName;
  ws.getCell(1, 1).font = { bold: true, size: 14 };
  ws.mergeCells(2, 1, 2, Math.max(n, 1));
  ws.getCell(2, 1).value = title(r, lang);
  ws.getCell(2, 1).font = { bold: true, size: 12 };
  ws.mergeCells(3, 1, 3, Math.max(n, 1));
  ws.getCell(3, 1).value = [r.subtitle, r.basis].filter(Boolean).join(' · ');
  ws.getCell(3, 1).font = { italic: true, color: { argb: 'FF64748B' } };
  for (let i = 1; i <= 3; i++) ws.getCell(i, 1).alignment = { horizontal: 'center' };
  const head = ws.getRow(5);
  r.columns.forEach((c, i) => {
    const cell = head.getCell(i + 1);
    cell.value = label(c, lang);
    cell.font = { bold: true };
    cell.border = { bottom: { style: 'thin' } };
    cell.alignment = { horizontal: c.type === 'money' || c.type === 'number' || c.type === 'percent' ? 'right' : 'left' };
  });
  let rowNo = 6;
  for (const row of r.rows) {
    const x = ws.getRow(rowNo++);
    r.columns.forEach((c, i) => {
      const v = row.cells[c.key];
      const cell = x.getCell(i + 1);
      if (v == null || v === '') return;
      if (typeof v === 'number') {
        cell.value = c.type === 'percent' ? v / 100 : v;
        cell.numFmt = c.type === 'money' ? '#,##0.00;[Red]-#,##0.00' : c.type === 'percent' ? '0.0%' : '#,##0.##';
      } else cell.value = v;
      if (i === 0 && row.level) cell.alignment = { indent: row.level * 2 };
    });
    if (row.kind === 'header') x.font = { bold: true };
    if (row.kind === 'subtotal') {
      x.font = { bold: true };
      r.columns.forEach((c, i) => {
        if (c.type === 'money') x.getCell(i + 1).border = { top: { style: 'thin' } };
      });
    }
    if (row.kind === 'total') {
      x.font = { bold: true };
      r.columns.forEach((c, i) => {
        if (c.type === 'money' || c.type === 'number') x.getCell(i + 1).border = { top: { style: 'thin' }, bottom: { style: 'double' } };
      });
    }
  }
  for (const note of r.notes ?? []) {
    rowNo++;
    ws.getCell(rowNo, 1).value = note;
    ws.getCell(rowNo, 1).font = { italic: true, color: { argb: 'FF64748B' } };
  }
  r.columns.forEach((c, i) => {
    const longest = Math.max(label(c, lang).length, ...r.rows.slice(0, 500).map((row) => fmtCell(row.cells[c.key], c).length + (i === 0 ? (row.level ?? 0) * 2 : 0)));
    ws.getColumn(i + 1).width = Math.min(Math.max(longest + 2, c.type === 'money' ? 14 : 10), i === 0 ? 48 : 36);
  });
  ws.pageSetup = { orientation: n > 6 ? 'landscape' : 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 };
  ws.headerFooter = { oddFooter: `&L${r.companyName}&C${title(r, lang)}&RPage &P of &N` };
  return ws;
}

export async function toXlsx(reports: ReportResult[], lang: Lang = 'en'): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'AutoBooks';
  wb.created = new Date();
  const used = new Set<string>();
  for (const r of reports) addReportSheet(wb, r, lang, used);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ── PDF ─────────────────────────────────────────────────────────────────────

export async function toPdf(reports: ReportResult[], lang: Lang = 'en'): Promise<Buffer> {
  const wide = reports.some((r) => r.columns.length > 6);
  const doc = new PDFDocument({ size: 'A4', layout: wide ? 'landscape' : 'portrait', margin: 32, bufferPages: true, info: { Title: reports.map((r) => r.title).join(', '), Author: reports[0]?.companyName ?? 'AutoBooks' } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  const fonts = resolveKhmerFonts();
  if (fonts.regular) doc.registerFont('km', fonts.regular);
  if (fonts.bold) doc.registerFont('kmb', fonts.bold);

  type Opts = PDFKit.Mixins.TextOptions & { size?: number; bold?: boolean; color?: string };
  const T = (text: string, x: number, y: number, o: Opts = {}) => {
    const { size = 8, bold = false, color = '#0f172a', ...opts } = o;
    doc.fillColor(color).fontSize(size);
    const fontFor = (run: string) => (KHMER_CHAR_RE.test(run) && fonts.regular ? (bold && fonts.bold ? 'kmb' : 'km') : bold ? 'Helvetica-Bold' : 'Helvetica');
    const parts = text.split(KHMER_RUN_SPLIT_RE).filter((r) => r.length);
    if (parts.length <= 1) {
      doc.font(fontFor(text)).text(text, x, y, { lineBreak: false, ellipsis: true, ...opts });
      return;
    }
    parts.forEach((run, i) => {
      const continued = i < parts.length - 1;
      doc.font(fontFor(run));
      if (i === 0) doc.text(run, x, y, { ...opts, lineBreak: false, continued });
      else doc.text(run, { ...opts, lineBreak: false, continued });
    });
  };

  reports.forEach((r, ri) => {
    if (ri > 0) doc.addPage();
    const left = doc.page.margins.left;
    const width = doc.page.width - left - doc.page.margins.right;
    const bottom = doc.page.height - doc.page.margins.bottom - 14;
    // Column widths: first column wider, numbers fixed.
    const cols = r.columns;
    const numW = cols.length > 9 ? 56 : 70;
    const isNumCol = (c: ReportColumn) => c.type === 'money' || c.type === 'number' || c.type === 'percent';
    const fixed = cols.reduce((s, c) => s + (isNumCol(c) ? numW : 0), 0);
    // Text columns share the rest by how long their content usually is.
    const sample = r.rows.filter((x) => x.kind === 'data').slice(0, 300);
    const weight = (c: ReportColumn, i: number) => {
      const lens = sample.map((x) => fmtCell(x.cells[c.key], c).length + (i === 0 ? (x.level ?? 0) * 2 : 0)).filter((l) => l > 0).sort((a, b) => a - b);
      const p80 = lens.length ? lens[Math.floor(lens.length * 0.8)] : 8;
      return Math.min(Math.max(p80, label(c, lang).length, i === 0 ? 14 : 6), i === 0 ? 46 : 40);
    };
    const tw = cols.map((c, i) => (isNumCol(c) ? 0 : weight(c, i)));
    const tSum = tw.reduce((s, w) => s + w, 0) || 1;
    const widths = cols.map((c, i) => (isNumCol(c) ? numW : Math.max(40, ((width - fixed) * tw[i]) / tSum)));
    const scale = Math.min(1, width / widths.reduce((s, w) => s + w, 0));
    const W = widths.map((w) => w * scale);
    const X = W.map((_, i) => left + W.slice(0, i).reduce((s, w) => s + w, 0));
    const isNum = isNumCol;

    const head = () => {
      T(r.companyName, left, 30, { width, size: 13, bold: true, align: 'center' });
      T(title(r, lang), left, 48, { width, size: 11, bold: true, align: 'center' });
      T([r.subtitle, r.basis].filter(Boolean).join(' · '), left, 64, { width, size: 8, color: '#64748b', align: 'center' });
      let y = 84;
      cols.forEach((c, i) => T(label(c, lang), X[i] + 2, y, { width: W[i] - 4, height: 12, size: 7.5, bold: true, align: isNum(c) ? 'right' : 'left' }));
      y += 12;
      doc.moveTo(left, y).lineTo(left + width, y).lineWidth(0.6).strokeColor('#334155').stroke();
      return y + 4;
    };
    let y = head();
    const rowH = 11.5;
    const drawRow = (row: ReportRow) => {
      if (y + rowH > bottom) {
        doc.addPage();
        y = head();
      }
      const bold = row.kind === 'header' || row.kind === 'subtotal' || row.kind === 'total';
      if (row.kind === 'subtotal' || row.kind === 'total') {
        cols.forEach((c, i) => {
          if (isNum(c) && row.cells[c.key] != null && row.cells[c.key] !== '') doc.moveTo(X[i] + 4, y - 1).lineTo(X[i] + W[i] - 2, y - 1).lineWidth(0.4).strokeColor('#475569').stroke();
        });
      }
      cols.forEach((c, i) => {
        const v = row.cells[c.key];
        const s = fmtCell(v, c);
        if (!s) return;
        const indent = i === 0 ? (row.level ?? 0) * 8 : 0;
        // Headings and totals: the label may run over the empty cells to its right.
        let w = W[i];
        if (i === 0 && row.kind !== 'data') {
          let j = 1;
          while (j < cols.length && (row.cells[cols[j].key] == null || row.cells[cols[j].key] === '')) w += W[j++];
        }
        const neg = typeof v === 'number' && v < 0 && c.type === 'money';
        T(s, X[i] + 2 + indent, y, { width: w - 4 - indent, height: rowH, size: 7.5, bold, color: neg ? '#b91c1c' : '#0f172a', align: isNum(c) ? 'right' : 'left' });
      });
      if (row.kind === 'total') {
        cols.forEach((c, i) => {
          if (isNum(c) && row.cells[c.key] != null) {
            doc.moveTo(X[i] + 4, y + rowH - 1).lineTo(X[i] + W[i] - 2, y + rowH - 1).lineWidth(0.4).strokeColor('#475569').stroke();
            doc.moveTo(X[i] + 4, y + rowH + 1).lineTo(X[i] + W[i] - 2, y + rowH + 1).stroke();
          }
        });
      }
      y += rowH;
    };
    for (const row of r.rows) drawRow(row);
    for (const note of r.notes ?? []) {
      y += 6;
      if (y + rowH > bottom) {
        doc.addPage();
        y = head();
      }
      T(note, left, y, { width, size: 7.5, color: '#64748b' });
      y += rowH;
    }
  });

  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const left = doc.page.margins.left;
    const width = doc.page.width - left - doc.page.margins.right;
    const savedBottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.font('Helvetica').fontSize(7).fillColor('#94a3b8').text(`AutoBooks · printed ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC · page ${i + 1} of ${range.count}`, left, doc.page.height - 22, { width, align: 'center', lineBreak: false });
    doc.page.margins.bottom = savedBottom;
  }
  doc.end();
  return done;
}
