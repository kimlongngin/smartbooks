import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import PDFDocument from 'pdfkit';
import { config } from '../config';
import { KHMER_CHAR_RE, KHMER_RUN_SPLIT_RE, resolveKhmerFonts } from './documentStudioEngine';

/** One assistant answer as an A4 PDF: question, answer text, tables and the product list with photos. */

type Block = Record<string, unknown>;

const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const arr = <T = unknown>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : Number(v) || 0);
const money = (n: number, c: string) => (c === 'KHR' ? `${Math.round(n).toLocaleString('en-US')} ៛` : `$${n.toFixed(2)}`);

/** The local file behind a product photo of this company, if it is a JPEG or PNG pdfkit can draw. */
function productPhoto(companyId: string, url: string): string | null {
  const m = url.match(/\/public\/commerce\/media\/([^/?#]+)\/([^/?#]+)$/);
  if (!m || m[1] !== companyId) return null;
  const name = basename(decodeURIComponent(m[2]));
  if (!/\.(jpe?g|png)$/i.test(name)) return null;
  const p = join(config.uploadDir, 'commerce-media', companyId, name);
  return existsSync(p) ? p : null;
}

export async function renderAssistantPdf(params: { companyId: string; companyName: string; userName: string; question: string; reply: string; blocks: Block[] }): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: 'AutoBooks Assistant', Author: params.companyName } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));

  const fonts = resolveKhmerFonts();
  if (fonts.regular) doc.registerFont('body', fonts.regular);
  if (fonts.bold) doc.registerFont('bold', fonts.bold);
  /**
   * Writes text with Khmer runs in the Khmer font and everything else in Helvetica
   * (the Khmer font has no Latin letters).
   */
  type Opts = PDFKit.Mixins.TextOptions & { size?: number; bold?: boolean; color?: string };
  const T = (text: string, x: number, y: number, o: Opts = {}) => {
    const { size = 10, bold: isBold = false, color = '#0f172a', ...opts } = o;
    doc.fillColor(color).fontSize(size);
    const fontFor = (run: string) =>
      KHMER_CHAR_RE.test(run) && fonts.regular ? (isBold && fonts.bold ? 'bold' : 'body') : isBold ? 'Helvetica-Bold' : 'Helvetica';
    const parts = text.split(KHMER_RUN_SPLIT_RE).filter((r) => r.length);
    if (parts.length <= 1) {
      doc.font(fontFor(text)).text(text, x, y, opts);
      return;
    }
    parts.forEach((run, i) => {
      const continued = i < parts.length - 1;
      doc.font(fontFor(run));
      if (i === 0) doc.text(run, x, y, { ...opts, continued });
      else doc.text(run, { ...opts, continued });
    });
  };

  const left = doc.page.margins.left;
  const width = doc.page.width - left - doc.page.margins.right;
  const bottom = () => doc.page.height - doc.page.margins.bottom;
  const ensure = (h: number) => {
    if (doc.y + h > bottom()) doc.addPage();
  };

  // Header
  doc.rect(0, 0, doc.page.width, 70).fill('#1e3a8a');
  T(params.companyName, left, 20, { width, size: 16, bold: true, color: '#ffffff' });
  T(`AutoBooks Assistant · ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC · ${params.userName}`, left, 44, { width, size: 9, color: '#c7d2fe' });
  doc.y = 90;

  if (params.question.trim()) {
    const h = doc.font('Helvetica').fontSize(10).heightOfString(params.question, { width: width - 20 }) + 20;
    ensure(h);
    const y = doc.y;
    doc.roundedRect(left, y, width, h, 6).fill('#eef2ff');
    T('QUESTION', left + 10, y + 6, { size: 8, bold: true, color: '#3730a3' });
    T(params.question, left + 10, y + 17, { width: width - 20, size: 10, color: '#1e1b4b' });
    doc.y = y + h + 12;
  }

  const reply = params.reply.replace(/\*\*(.+?)\*\*/g, '$1').replace(/^\s*[-*]\s+/gm, '• ');
  if (reply.trim()) {
    for (const line of reply.split('\n')) {
      ensure(16);
      T(line || ' ', left, doc.y, { width, lineGap: 2, size: 10.5 });
    }
    doc.moveDown(0.8);
  }

  for (const b of params.blocks) {
    const type = str(b.type);
    if (type === 'table') {
      const columns = arr<string>(b.columns).map(str);
      const rows = arr<unknown[]>(b.rows).map((r) => arr(r).map(str));
      const align = arr<string>(b.align);
      if (!columns.length) continue;
      ensure(50);
      T(str(b.title), left, doc.y, { width, size: 11.5, bold: true });
      doc.moveDown(0.3);
      // Column widths follow the longest cell, within limits.
      const lens = columns.map((c, i) => Math.max(c.length, ...rows.map((r) => (r[i] ?? '').length), 4));
      const total = lens.reduce((s, n) => s + n, 0);
      const widths = lens.map((n) => (n / total) * width);
      const rowH = 18;
      const drawRow = (cells: string[], header: boolean, zebra: boolean) => {
        ensure(rowH);
        const y = doc.y;
        if (header) doc.rect(left, y, width, rowH).fill('#1e3a8a');
        else if (zebra) doc.rect(left, y, width, rowH).fill('#f1f5f9');
        let x = left;
        cells.forEach((c, i) => {
          T(c, x + 5, y + 5, {
            width: widths[i] - 10,
            height: rowH - 4,
            ellipsis: true,
            lineBreak: false,
            align: (align[i] as 'left' | 'right' | 'center') || 'left',
            size: 9,
            bold: header,
            color: header ? '#ffffff' : '#0f172a',
          });
          x += widths[i];
        });
        doc.y = y + rowH;
      };
      drawRow(columns, true, false);
      rows.forEach((r, i) => drawRow(columns.map((_, j) => r[j] ?? ''), false, i % 2 === 1));
      if (str(b.footer)) {
        doc.moveDown(0.3);
        T(str(b.footer), left, doc.y, { width, size: 9, color: '#475569' });
      }
      doc.moveDown(1);
    } else if (type === 'products') {
      const items = arr<Block>(b.items);
      ensure(40);
      T(str(b.title), left, doc.y, { width, size: 11.5, bold: true });
      doc.moveDown(0.4);
      for (const p of items) {
        const h = 52;
        ensure(h + 4);
        const y = doc.y;
        doc.roundedRect(left, y, width, h, 6).lineWidth(0.6).stroke('#e2e8f0');
        const photo = productPhoto(params.companyId, str(p.imageUrl));
        if (photo) {
          try {
            doc.image(photo, left + 6, y + 6, { fit: [40, 40], align: 'center', valign: 'center' });
          } catch {
            doc.rect(left + 6, y + 6, 40, 40).fill('#f1f5f9');
          }
        } else {
          doc.rect(left + 6, y + 6, 40, 40).fill('#f1f5f9');
        }
        const price = num(p.price) - num(p.discount);
        const name = str(p.nameKm) && str(p.nameKm) !== str(p.name) ? `${str(p.name)} · ${str(p.nameKm)}` : str(p.name);
        T(name, left + 56, y + 8, { width: width - 200, lineBreak: false, ellipsis: true, size: 10, bold: true });
        T(`SKU ${str(p.sku)}`, left + 56, y + 26, { width: width - 200, size: 8.5, color: '#64748b' });
        T(money(price, str(p.currency) || 'USD'), left + width - 140, y + 8, { width: 130, align: 'right', size: 11, bold: true, color: '#1d4ed8' });
        const stock = p.trackInventory ? `${num(p.available)} ${str(p.unit)} available` : 'Not stock-tracked';
        T(stock, left + width - 140, y + 26, { width: 130, align: 'right', size: 8.5, color: p.lowStock ? '#b45309' : '#475569' });
        doc.y = y + h + 4;
      }
      doc.moveDown(0.8);
    } else if (type === 'notice') {
      ensure(24);
      T(str(b.text), left, doc.y, { width, size: 9.5, color: '#92400e' });
      doc.moveDown(0.6);
    }
  }

  doc.end();
  return done;
}
