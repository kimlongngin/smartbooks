import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { isValidEan13 } from './scanPosService';

export interface LabelItemInput {
  sku: string;
  /** Seller short code (0007) — printed as a dark tag so it is easy to read and type. */
  shortCode?: string | null;
  barcode?: string | null;
  name: string;
  sellingPrice: number;
  /** Price before the sale discount; shown crossed out next to the sale price. */
  regularPrice?: number | null;
  currency: string;
  unit?: string | null;
  copies: number;
}

export interface LabelSheetOptions {
  paper: 'A4_SHEET' | 'THERMAL_50X30';
  mode: 'BARCODE' | 'QR' | 'BOTH';
  showPrice: boolean;
  companyName?: string;
}

// Standard ISO/IEC 15417 Code 128B module widths (107 patterns: 0..105 + STOP 106)
const CODE128_PATTERNS: string[] = [
  '212222','222122','222221','121223','121322','131222','122213','122312','132212','221213',
  '221312','231212','112232','122132','122231','113222','123122','123221','223211','221132',
  '221231','213212','223112','312131','311222','321122','321221','312212','322112','322211',
  '212123','212321','232121','111323','131123','131321','112313','132113','132311','211313',
  '231113','231311','112133','112331','132131','113123','113321','133121','313121','211331',
  '231131','213113','213311','213131','311123','311321','331121','312113','312311','332111',
  '314111','221411','431111','111224','111422','121124','121421','141122','141221','112214',
  '112412','122114','122411','142112','142211','241211','221114','413111','241112','134111',
  '111242','121142','121241','114212','124112','124211','411212','421112','421211','212141',
  '214121','412121','111143','111341','131141','114113','114311','411113','411311','113141',
  '114131','311141','411131','211412','211214','211232','2331112',
];

export const CODE128_MAX_CHARS = 32;

/**
 * Why a value cannot be printed as a Code 128B label, or null when it can. Labels must scan back to exactly the
 * stored code, so nothing is ever trimmed or dropped silently.
 */
export function labelCodeIssue(value: string): string | null {
  if (!value) return 'has no code to print';
  if (!/^[\x20-\x7e]+$/.test(value)) return 'contains characters a Code 128 barcode cannot encode (use Latin letters, digits and symbols)';
  if (value.length > CODE128_MAX_CHARS) return `is longer than ${CODE128_MAX_CHARS} characters — too long to scan reliably on a label`;
  return null;
}

/** The value a label's 1-D barcode encodes: a valid EAN-13 stays EAN-13, anything else is Code 128 of barcode or SKU. */
export function labelBarcodeValue(item: { barcode?: string | null; sku: string }): string {
  return item.barcode?.trim() || item.sku;
}

/** Encode ASCII string (chars 32..126) into Code 128B module string (alternating bar/space widths). */
export function encodeCode128B(text: string): string {
  const issue = labelCodeIssue(text);
  if (issue) throw new Error(`Code "${text}" ${issue}`);
  const safe = text;
  const codes: number[] = [104]; // Start Code B
  let checksum = 104;
  for (let i = 0; i < safe.length; i++) {
    const v = safe.charCodeAt(i) - 32;
    codes.push(v);
    checksum += v * (i + 1);
  }
  codes.push(checksum % 103);
  codes.push(106); // Stop
  return codes.map((c) => CODE128_PATTERNS[c]).join('');
}

// Standard EAN-13 encodings
const EAN_L = ['0001101','0011001','0010011','0111101','0100011','0110001','0101111','0111011','0110111','0001011'];
const EAN_G = ['0100111','0110011','0011011','0100001','0011101','0111001','0000101','0010001','0001001','0010111'];
const EAN_R = ['1110010','1100110','1101100','1000010','1011100','1001110','1010000','1000100','1001000','1110100'];
const EAN_PARITY = ['LLLLLL','LLGLGG','LLGGLG','LLGGGL','LGLLGG','LGGLLG','LGGGLL','LGLGLG','LGLGGL','LGGLGL'];

function drawBarcodeVector(doc: PDFKit.PDFDocument, value: string, x: number, y: number, w: number, h: number) {
  doc.save();
  doc.fillColor('#0f172a');

  if (isValidEan13(value)) {
    const first = Number(value[0]);
    const parity = EAN_PARITY[first];
    let bits = '101';
    for (let i = 1; i <= 6; i++) {
      const d = Number(value[i]);
      bits += parity[i - 1] === 'L' ? EAN_L[d] : EAN_G[d];
    }
    bits += '01010';
    for (let i = 7; i <= 12; i++) {
      bits += EAN_R[Number(value[i])];
    }
    bits += '101';
    const modW = w / bits.length;
    for (let i = 0; i < bits.length; i++) {
      if (bits[i] === '1') {
        doc.rect(x + i * modW, y, Math.max(modW, 0.35), h).fill();
      }
    }
  } else {
    // Internal Code 128B for company-assigned SKUs (never fabricates fake GTINs)
    const widths = encodeCode128B(value);
    const totalModules = [...widths].reduce((s, ch) => s + Number(ch), 0);
    const modW = w / totalModules;
    let cursor = x;
    for (let i = 0; i < widths.length; i++) {
      const mw = Number(widths[i]) * modW;
      if (i % 2 === 0) {
        doc.rect(cursor, y, Math.max(mw, 0.35), h).fill();
      }
      cursor += mw;
    }
  }
  doc.restore();
}

export async function generateProductLabelsPdf(items: LabelItemInput[], opts: LabelSheetOptions): Promise<Buffer> {
  const expanded: LabelItemInput[] = [];
  for (const it of items) {
    const copies = Math.min(Math.max(1, Math.floor(it.copies || 1)), 120);
    for (let c = 0; c < copies; c++) expanded.push(it);
  }
  if (expanded.length === 0) throw new Error('No labels to generate');

  // Pre-generate QR buffers for unique codes if needed
  const qrCache = new Map<string, Buffer>();
  if (opts.mode === 'QR' || opts.mode === 'BOTH') {
    for (const it of items) {
      const payload = it.barcode?.trim() || `NX:SKU:${it.sku}`;
      if (!qrCache.has(payload)) {
        qrCache.set(payload, await QRCode.toBuffer(payload, { width: 160, margin: 1, errorCorrectionLevel: 'M' }));
      }
    }
  }

  const isThermal = opts.paper === 'THERMAL_50X30';
  // 50mm x 30mm in points (1mm = 2.83465pt)
  const thermalW = 50 * 2.83465;
  const thermalH = 30 * 2.83465;

  const doc = new PDFDocument({
    size: isThermal ? [thermalW, thermalH] : 'A4',
    margin: 0,
    autoFirstPage: false,
  });

  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const drawSingleLabel = (it: LabelItemInput, x: number, y: number, w: number, h: number) => {
    const pad = isThermal ? 6 : 8;
    const codeValue = it.barcode?.trim() || it.sku;
    const qrKey = it.barcode?.trim() || `NX:SKU:${it.sku}`;

    if (!isThermal) {
      doc.save().roundedRect(x, y, w, h, 4).lineWidth(0.5).strokeColor('#cbd5e1').stroke().restore();
    }

    const innerW = w - pad * 2;
    const fmt = (n: number) => (it.currency === 'KHR' ? `${Math.round(n).toLocaleString()} KHR` : `$${n.toFixed(2)}`);
    const priceText = opts.showPrice ? fmt(it.sellingPrice) : '';
    const onSale = Boolean(opts.showPrice && it.regularPrice && it.regularPrice > it.sellingPrice + 0.001);

    // Product name
    doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(isThermal ? 7.5 : 8.5);
    doc.text(it.name, x + pad, y + pad, { width: innerW - (priceText ? (onSale ? 52 : 42) : 0), ellipsis: true, lineBreak: false });

    // Price top-right; a sale shows the new price in red with the old price crossed out under it.
    if (priceText) {
      doc.fillColor(onSale ? '#dc2626' : '#2563eb').font('Helvetica-Bold').fontSize(isThermal ? 8 : 9.5);
      doc.text(priceText, x + pad, y + pad, { width: innerW, align: 'right', lineBreak: false });
    }
    let saleShift = 0;
    if (onSale) {
      const oldText = fmt(it.regularPrice!);
      const oy = y + pad + (isThermal ? 9.5 : 11.5);
      doc.font('Helvetica').fontSize(isThermal ? 6 : 7).fillColor('#64748b');
      const tw = doc.widthOfString(oldText);
      doc.text(oldText, x + pad, oy, { width: innerW, align: 'right', lineBreak: false });
      doc.save().moveTo(x + pad + innerW - tw, oy + (isThermal ? 3 : 3.6)).lineTo(x + pad + innerW, oy + (isThermal ? 3 : 3.6)).lineWidth(0.6).strokeColor('#64748b').stroke().restore();
      const pct = Math.round((1 - it.sellingPrice / it.regularPrice!) * 100);
      const tag = pct > 0 ? `SALE -${pct}%` : 'SALE';
      doc.font('Helvetica-Bold').fontSize(isThermal ? 5.5 : 6.5);
      const tagW = doc.widthOfString(tag) + 5;
      doc.save().roundedRect(x + pad, oy - 0.5, tagW, isThermal ? 7 : 8.5, 1.5).fill('#dc2626').restore();
      doc.fillColor('#ffffff').text(tag, x + pad + 2.5, oy + (isThermal ? 0.6 : 0.9), { lineBreak: false });
      saleShift = isThermal ? 5 : 6;
    }

    // Short code tag bottom-left; returns the width it takes so the code text beside it moves over.
    const drawShortTag = (): number => {
      const code = it.shortCode?.trim();
      if (!code) return 0;
      const ph = isThermal ? 9 : 10;
      doc.font('Helvetica-Bold').fontSize(isThermal ? 7 : 8);
      const tw = doc.widthOfString(code) + 6;
      const ty = y + h - pad - ph + 1;
      doc.save().roundedRect(x + pad, ty, tw, ph, 2).fill('#0f172a').restore();
      doc.fillColor('#ffffff').text(code, x + pad + 3, ty + (isThermal ? 1.6 : 1.8), { lineBreak: false });
      return tw + 4;
    };

    const contentTop = y + pad + (isThermal ? 12 : 15) + saleShift;
    const contentH = h - pad * 2 - (isThermal ? 21 : 26) - saleShift;

    if (opts.mode === 'QR') {
      const qrSize = Math.min(contentH + 6, innerW * 0.42);
      const qrBuf = qrCache.get(qrKey);
      if (qrBuf) doc.image(qrBuf, x + pad, contentTop, { width: qrSize, height: qrSize });
      doc.fillColor('#334155').font('Helvetica').fontSize(isThermal ? 6.5 : 7.5);
      doc.text(`${it.shortCode ? `Code ${it.shortCode} · ` : ''}SKU: ${it.sku}`, x + pad + qrSize + 6, contentTop + 4, { width: innerW - qrSize - 6, ellipsis: true, lineBreak: false });
      if (it.barcode) {
        doc.text(it.barcode, x + pad + qrSize + 6, contentTop + 15, { width: innerW - qrSize - 6, ellipsis: true, lineBreak: false });
      }
      if (opts.companyName) {
        doc.fillColor('#64748b').fontSize(6.5).text(opts.companyName, x + pad + qrSize + 6, contentTop + 26, { width: innerW - qrSize - 6, ellipsis: true, lineBreak: false });
      }
    } else if (opts.mode === 'BOTH') {
      const qrSize = Math.min(contentH + 2, 34);
      const qrBuf = qrCache.get(qrKey);
      if (qrBuf) doc.image(qrBuf, x + w - pad - qrSize, contentTop, { width: qrSize, height: qrSize });
      drawBarcodeVector(doc, codeValue, x + pad, contentTop, innerW - qrSize - 6, Math.max(18, contentH - 2));
      const sw = drawShortTag();
      doc.fillColor('#334155').font('Courier').fontSize(isThermal ? 6.5 : 7.5);
      doc.text(codeValue, x + pad + sw, y + h - pad - 8, { width: innerW - qrSize - 6 - sw, align: 'center', lineBreak: false });
    } else {
      drawBarcodeVector(doc, codeValue, x + pad, contentTop, innerW, Math.max(20, contentH));
      const sw = drawShortTag();
      doc.fillColor('#334155').font('Courier').fontSize(isThermal ? 6.5 : 7.5);
      doc.text(`${codeValue}${it.sku !== codeValue && it.sku !== it.shortCode ? ` · ${it.sku}` : ''}`, x + pad + sw, y + h - pad - 8, { width: innerW - sw, align: 'center', lineBreak: false });
    }
  };

  if (isThermal) {
    for (const it of expanded) {
      doc.addPage({ size: [thermalW, thermalH], margin: 0 });
      drawSingleLabel(it, 0, 0, thermalW, thermalH);
    }
  } else {
    // A4 sheet: 595.28 x 841.89 pt → 3 columns x 8 rows = 24 labels/page
    const cols = 3;
    const rows = 8;
    const perPage = cols * rows;
    const marginX = 24;
    const marginY = 26;
    const gapX = 10;
    const gapY = 10;
    const cellW = (595.28 - marginX * 2 - gapX * (cols - 1)) / cols;
    const cellH = (841.89 - marginY * 2 - gapY * (rows - 1)) / rows;

    for (let i = 0; i < expanded.length; i++) {
      const pos = i % perPage;
      if (pos === 0) doc.addPage({ size: 'A4', margin: 0 });
      const r = Math.floor(pos / cols);
      const c = pos % cols;
      drawSingleLabel(expanded[i], marginX + c * (cellW + gapX), marginY + r * (cellH + gapY), cellW, cellH);
    }
  }

  doc.end();
  return done;
}
