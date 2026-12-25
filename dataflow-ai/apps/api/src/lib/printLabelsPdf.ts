import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { resolveKhmerFonts } from './documentStudioEngine';

/** Table QR cards, parcel (delivery) labels and kitchen tickets, ready for the phone's or browser's print dialog. */

const MM = 2.83465;

const KM_CHAR = /[\u1780-\u17FF\u19E0-\u19FF\u200B-\u200D]/;
/** Khmer consonants and independent vowels: a new syllable may start here unless the previous character is the coeng. */
const KM_SYLLABLE_START = /[\u1780-\u17B3]/;

export interface RichOpts {
  size: number;
  width: number;
  bold?: boolean;
  color?: string;
  align?: 'left' | 'center' | 'right';
  maxLines?: number;
  /** false: only measure; returns the height it would take. */
  draw?: boolean;
}

function newDoc() {
  const doc = new PDFDocument({ margin: 0, autoFirstPage: false });
  const fonts = resolveKhmerFonts();
  if (fonts.regular) doc.registerFont('Km', fonts.regular);
  if (fonts.bold) doc.registerFont('KmBold', fonts.bold);
  const hasKhmer = Boolean(fonts.regular);
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  const setFont = (km: boolean, bold: boolean, size: number) =>
    doc.font(km && hasKhmer ? (bold ? 'KmBold' : 'Km') : bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size);

  /**
   * Text that mixes Khmer and English ("FROM / ពី", "សុខា · Table 3"). The Khmer font has no Latin letters and sits
   * much lower than Helvetica, so each script is drawn in its own font on one shared baseline, wrapping by width.
   * Returns the height used.
   */
  const rich = (text: string, x: number, y: number, o: RichOpts): number => {
    const size = o.size;
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean) return 0;
    // Runs of one script; a space stays with the run it follows.
    const runs: { text: string; km: boolean }[] = [];
    for (const ch of clean) {
      const km = ch === ' ' ? (runs.at(-1)?.km ?? false) : KM_CHAR.test(ch);
      const last = runs.at(-1);
      if (last && last.km === km) last.text += ch;
      else runs.push({ text: ch, km });
    }
    // Break points: after spaces, and between Khmer syllables when a Khmer word is too wide for the line.
    type Tok = { text: string; km: boolean; w: number };
    const measure = (t: string, km: boolean) => setFont(km, Boolean(o.bold), size).widthOfString(t);
    const toks: Tok[] = [];
    for (const r of runs) {
      for (const word of r.text.split(/(?<= )/)) {
        if (!word) continue;
        const w = measure(word, r.km);
        if (!r.km || w <= o.width) {
          toks.push({ text: word, km: r.km, w });
          continue;
        }
        let cur = '';
        let prev = '';
        for (const ch of word) {
          if (cur && KM_SYLLABLE_START.test(ch) && prev !== '\u17D2' && measure(cur + ch, true) > o.width) {
            toks.push({ text: cur, km: true, w: measure(cur, true) });
            cur = '';
          }
          cur += ch;
          prev = ch;
        }
        if (cur) toks.push({ text: cur, km: true, w: measure(cur, true) });
      }
    }
    const lines: Tok[][] = [[]];
    let lineW = 0;
    for (const t of toks) {
      const line = lines.at(-1)!;
      const fitW = t.text.endsWith(' ') ? measure(t.text.trimEnd(), t.km) : t.w;
      if (line.length && lineW + fitW > o.width) {
        lines.push([t]);
        lineW = t.w;
      } else {
        line.push(t);
        lineW += t.w;
      }
    }
    if (o.maxLines && lines.length > o.maxLines) {
      lines.length = o.maxLines;
      const last = lines.at(-1)!;
      const ell = measure('…', false);
      while (last.length > 1 && last.reduce((s, t) => s + t.w, 0) + ell > o.width) last.pop();
      last.push({ text: '…', km: false, w: ell });
    }
    let cy = y;
    for (const line of lines) {
      const hasKm = hasKhmer && line.some((t) => t.km);
      const lineH = size * (hasKm ? 1.62 : 1.22);
      if (o.draw !== false) {
        const trimmed = line.map((t, i) => (i === line.length - 1 ? { ...t, text: t.text.trimEnd(), w: measure(t.text.trimEnd(), t.km) } : t));
        const total = trimmed.reduce((s, t) => s + t.w, 0);
        let cx = o.align === 'center' ? x + (o.width - total) / 2 : o.align === 'right' ? x + o.width - total : x;
        const baseline = cy + size * (hasKm ? 1.12 : 0.92);
        for (const t of trimmed) {
          setFont(t.km, Boolean(o.bold), size)
            .fillColor(o.color ?? '#0f172a')
            .text(t.text, cx, baseline, { lineBreak: false, baseline: 'alphabetic' });
          cx += t.w;
        }
      }
      cy += lineH;
    }
    return cy - y;
  };
  return { doc, done, rich, hasKhmer };
}

const moneyLatin = (amount: number, currency: string) =>
  currency === 'KHR' ? `${Math.round(amount).toLocaleString('en-US')} KHR` : `$${amount.toFixed(2)}`;

// ───────────────────────── Table QR cards ─────────────────────────

export interface TableCardInput {
  label: string;
  zone?: string | null;
  url: string;
}

export async function generateTableCardsPdf(
  tables: TableCardInput[],
  opts: { paper: 'A4_4UP' | 'A6'; shopName: string; shopNameKm?: string | null },
): Promise<Buffer> {
  if (!tables.length) throw new Error('No tables to print');
  const { doc, done, rich, hasKhmer } = newDoc();
  const qr = new Map<string, Buffer>();
  for (const t of tables) qr.set(t.url, await QRCode.toBuffer(t.url, { width: 640, margin: 1, errorCorrectionLevel: 'Q' }));

  const card = (t: TableCardInput, x: number, y: number, w: number, h: number) => {
    doc.save().roundedRect(x, y, w, h, 10).lineWidth(1).strokeColor('#cbd5e1').dash(4, { space: 3 }).stroke().undash().restore();
    const pad = 16;
    const iw = w - pad * 2;
    let cy = y + pad;
    cy += rich(opts.shopName, x + pad, cy, { size: 14, bold: true, width: iw, align: 'center', maxLines: 1 }) + 2;
    if (opts.shopNameKm && hasKhmer) cy += rich(opts.shopNameKm, x + pad, cy, { size: 10, width: iw, align: 'center', color: '#475569', maxLines: 1 });
    cy += rich(`Table ${t.label}`, x + pad, cy, { size: 26, bold: true, width: iw, align: 'center', color: '#1d4ed8', maxLines: 1 });
    if (t.zone) cy += rich(t.zone, x + pad, cy, { size: 10, width: iw, align: 'center', color: '#64748b', maxLines: 1 });
    cy += 4;
    const footer = hasKhmer ? 44 : 30;
    const size = Math.min(iw, y + h - pad - footer - cy);
    doc.image(qr.get(t.url)!, x + (w - size) / 2, cy, { width: size, height: size });
    cy += size + 6;
    cy += rich('Scan to see the menu & order', x + pad, cy, { size: 11, bold: true, width: iw, align: 'center' });
    if (hasKhmer) rich('ស្កេនដើម្បីមើលម៉ឺនុយ និងកម្ម៉ង់', x + pad, cy, { size: 10, width: iw, align: 'center', color: '#334155' });
  };

  if (opts.paper === 'A6') {
    const w = 105 * MM;
    const h = 148 * MM;
    for (const t of tables) {
      doc.addPage({ size: [w, h], margin: 0 });
      card(t, 8, 8, w - 16, h - 16);
    }
  } else {
    const W = 595.28;
    const H = 841.89;
    const m = 24;
    const gap = 16;
    const cw = (W - m * 2 - gap) / 2;
    const ch = (H - m * 2 - gap) / 2;
    tables.forEach((t, i) => {
      const pos = i % 4;
      if (pos === 0) doc.addPage({ size: 'A4', margin: 0 });
      card(t, m + (pos % 2) * (cw + gap), m + Math.floor(pos / 2) * (ch + gap), cw, ch);
    });
  }
  doc.end();
  return done;
}

// ───────────────────────── Parcel / delivery labels ─────────────────────────

export interface ParcelLabelInput {
  orderNumber: string;
  orderDate: Date;
  customerName: string;
  customerPhone?: string | null;
  customerAddress?: string | null;
  currency: string;
  grandTotal: number;
  paidAmount: number;
  items: { name: string; quantity: number }[];
  notes?: string | null;
}

export async function generateParcelLabelsPdf(
  orders: ParcelLabelInput[],
  opts: { paper: 'LABEL_100X150' | 'A6' | 'A4_4UP'; shop: { name: string; phone?: string | null; address?: string | null } },
): Promise<Buffer> {
  if (!orders.length) throw new Error('No orders to print');
  const { doc, done, rich } = newDoc();
  const qr = new Map<string, Buffer>();
  for (const o of orders) qr.set(o.orderNumber, await QRCode.toBuffer(o.orderNumber, { width: 300, margin: 1, errorCorrectionLevel: 'M' }));

  const label = (o: ParcelLabelInput, x: number, y: number, w: number, h: number) => {
    const pad = 12;
    const iw = w - pad * 2;
    doc.save().rect(x, y, w, h).lineWidth(1.2).strokeColor('#0f172a').stroke().restore();

    // From
    let cy = y + pad;
    cy += rich('FROM / ពី', x + pad, cy, { size: 7, width: iw, color: '#64748b' });
    cy += rich(opts.shop.name, x + pad, cy, { size: 10, bold: true, width: iw, maxLines: 1 }) + 1;
    const fromLine = [opts.shop.phone, opts.shop.address].filter(Boolean).join(' · ');
    if (fromLine) cy += rich(fromLine, x + pad, cy, { size: 8, width: iw, color: '#334155', maxLines: 2 });
    cy += 4;
    doc.moveTo(x, cy).lineTo(x + w, cy).lineWidth(0.8).strokeColor('#0f172a').stroke();
    cy += 6;

    // To
    cy += rich('TO / ជូន', x + pad, cy, { size: 7, width: iw, color: '#64748b' });
    cy += rich(o.customerName, x + pad, cy, { size: 15, bold: true, width: iw, maxLines: 2 });
    if (o.customerPhone) cy += rich(o.customerPhone, x + pad, cy, { size: 14, bold: true, width: iw, maxLines: 1 });
    const addr = o.customerAddress?.trim() || '— address not given —';
    cy += rich(addr, x + pad, cy, { size: 10, width: iw, color: '#1e293b', maxLines: 3 });
    cy += 6;
    doc.moveTo(x, cy).lineTo(x + w, cy).lineWidth(0.8).strokeColor('#0f172a').stroke();

    // Cash to collect + QR
    const due = Math.max(0, Math.round((o.grandTotal - o.paidAmount) * 100) / 100);
    const qrSize = Math.min(78, h * 0.2);
    const boxTop = cy + 8;
    doc.image(qr.get(o.orderNumber)!, x + w - pad - qrSize, boxTop, { width: qrSize, height: qrSize });
    const leftW = iw - qrSize - 8;
    if (due > 0) {
      doc.save().roundedRect(x + pad, boxTop, leftW, qrSize, 6).fill('#0f172a').restore();
      const capH = rich('COLLECT CASH (COD)', x + pad + 8, boxTop + 7, { size: 8, bold: true, width: leftW - 16, color: '#ffffff', maxLines: 1 });
      rich('ប្រមូលប្រាក់', x + pad + 8, boxTop + 7 + capH, { size: 8, width: leftW - 16, color: '#ffffff', maxLines: 1 });
      rich(moneyLatin(due, o.currency), x + pad + 8, boxTop + qrSize - 32, { size: 22, bold: true, width: leftW - 16, color: '#ffffff', maxLines: 1 });
    } else {
      doc.save().roundedRect(x + pad, boxTop, leftW, qrSize, 6).lineWidth(1.5).strokeColor('#16a34a').stroke().restore();
      rich('PAID', x + pad + 8, boxTop + 10, { size: 22, bold: true, width: leftW - 16, color: '#16a34a', maxLines: 1 });
      rich('បានបង់ · do not collect money', x + pad + 8, boxTop + 40, { size: 9, width: leftW - 16, color: '#16a34a', maxLines: 2 });
    }
    cy = boxTop + qrSize + 8;

    // Order and contents
    rich(o.orderNumber, x + pad, cy, { size: 11, bold: true, width: iw * 0.6, maxLines: 1 });
    rich(o.orderDate.toISOString().slice(0, 10), x + pad + iw * 0.6, cy + 2, { size: 8, width: iw * 0.4, align: 'right', color: '#475569' });
    cy += 16;
    const count = o.items.reduce((s, i) => s + i.quantity, 0);
    const contents = `${count} item(s): ${o.items.map((i) => `${i.quantity}× ${i.name}`).join(', ')}`;
    const noteH = o.notes ? 24 : 0;
    const lines = Math.floor((y + h - pad - cy - noteH) / (8 * 1.62));
    if (lines >= 1) rich(contents, x + pad, cy, { size: 8, width: iw, color: '#334155', maxLines: lines });
    if (o.notes) rich(`Note: ${o.notes}`, x + pad, y + h - pad - noteH, { size: 8, width: iw, color: '#b45309', maxLines: 2 });
  };

  if (opts.paper === 'A4_4UP') {
    const W = 595.28;
    const H = 841.89;
    const m = 20;
    const gap = 14;
    const cw = (W - m * 2 - gap) / 2;
    const ch = (H - m * 2 - gap) / 2;
    orders.forEach((o, i) => {
      const pos = i % 4;
      if (pos === 0) doc.addPage({ size: 'A4', margin: 0 });
      label(o, m + (pos % 2) * (cw + gap), m + Math.floor(pos / 2) * (ch + gap), cw, ch);
    });
  } else {
    const [w, h] = opts.paper === 'A6' ? [105 * MM, 148 * MM] : [100 * MM, 150 * MM];
    for (const o of orders) {
      doc.addPage({ size: [w, h], margin: 0 });
      label(o, 6, 6, w - 12, h - 12);
    }
  }
  doc.end();
  return done;
}


// ───────────────────────── Kitchen tickets ─────────────────────────

export interface KitchenTicketInput {
  orderNumber: string;
  /** Dine-in table; null for counter / takeaway / online orders. */
  table?: { label: string; zone?: string | null } | null;
  /** Guest name without the table tag, when the customer gave one. */
  guest?: string | null;
  /** What this ticket covers, e.g. "Round 2 · new items", "Not served yet", "Whole order". */
  scopeLabel: string;
  scopeLabelKm: string;
  rounds: {
    round: number;
    at: Date;
    note?: string | null;
    items: { name: string; variant?: string | null; quantity: number; served: boolean }[];
  }[];
  /** Notes for the whole order (not tied to a round). */
  note?: string | null;
}

export type KitchenPaper = 'RECEIPT_80' | 'RECEIPT_58' | 'A6';

/**
 * The cook's ticket: big table number, what to make with quantities, the customer's notes and when it was ordered.
 * No prices, no address, no cash box. Receipt-printer widths grow as long as the order; A6 is one page or more.
 */
export async function generateKitchenTicketsPdf(
  tickets: KitchenTicketInput[],
  opts: { paper: KitchenPaper; shopName: string; timezone?: string | null; printedBy?: string | null },
): Promise<Buffer> {
  if (!tickets.length) throw new Error('Nothing to print');
  const { doc, done, rich } = newDoc();
  const tz = opts.timezone || 'Asia/Phnom_Penh';
  const time = (d: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
  const day = (d: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: '2-digit', month: 'short' }).format(d);
  const pageW = opts.paper === 'RECEIPT_58' ? 58 * MM : opts.paper === 'RECEIPT_80' ? 80 * MM : 105 * MM;
  const k = opts.paper === 'RECEIPT_58' ? 0.8 : opts.paper === 'A6' ? 1.15 : 1;
  const pad = (opts.paper === 'RECEIPT_58' ? 6 : 10) * (opts.paper === 'A6' ? 1.6 : 1);
  const iw = pageW - pad * 2;
  const ink = '#000000';
  const grey = '#444444';

  const dashed = (y: number, draw: boolean) => {
    if (draw) doc.save().moveTo(pad, y).lineTo(pageW - pad, y).lineWidth(0.8).dash(3, { space: 2 }).strokeColor(ink).stroke().undash().restore();
  };

  /** Lays the ticket out from the top; with draw=false it only measures. Returns the height used. */
  const layout = (t: KitchenTicketInput, draw: boolean, now: Date): number => {
    let y = pad;
    y += rich(opts.shopName, pad, y, { size: 9 * k, width: iw, align: 'center', color: grey, maxLines: 1, draw });
    y += rich('KITCHEN ORDER · ផ្ទះបាយ', pad, y, { size: 9 * k, bold: true, width: iw, align: 'center', color: ink, draw }) + 3;

    // Big header block: table number (or how the order came in), drawn white on black.
    const blockTop = y;
    const title = t.table ? t.table.label : 'TAKEAWAY';
    const caption = t.table ? 'TABLE · តុ' : 'NO TABLE · មិនមែនតុ';
    let by = blockTop + 6 * k;
    const capH = rich(caption, pad + 6, by, { size: 8 * k, bold: true, width: iw - 12, align: 'center', color: '#ffffff', draw: false });
    const titleSize = (t.table ? 34 : 24) * k;
    const titleH = rich(title, pad + 6, by + capH, { size: titleSize, bold: true, width: iw - 12, align: 'center', color: '#ffffff', maxLines: 2, draw: false });
    const zoneH = t.table?.zone ? rich(t.table.zone, pad + 6, 0, { size: 10 * k, width: iw - 12, align: 'center', color: '#ffffff', maxLines: 1, draw: false }) : 0;
    const blockH = 6 * k + capH + titleH + zoneH + 6 * k;
    if (draw) {
      doc.save().roundedRect(pad, blockTop, iw, blockH, 5).fill(ink).restore();
      by += rich(caption, pad + 6, by, { size: 8 * k, bold: true, width: iw - 12, align: 'center', color: '#ffffff' });
      by += rich(title, pad + 6, by, { size: titleSize, bold: true, width: iw - 12, align: 'center', color: '#ffffff', maxLines: 2 });
      if (t.table?.zone) rich(t.table.zone, pad + 6, by, { size: 10 * k, width: iw - 12, align: 'center', color: '#ffffff', maxLines: 1 });
    }
    y = blockTop + blockH + 6;

    // Order number, time ordered, what this ticket covers, guest.
    const firstAt = t.rounds.reduce<Date | null>((m, r) => (!m || r.at < m ? r.at : m), null) ?? now;
    const lastAt = t.rounds.reduce<Date | null>((m, r) => (!m || r.at > m ? r.at : m), null) ?? now;
    const rowH = Math.max(
      rich(t.orderNumber, pad, y, { size: 11 * k, bold: true, width: iw * 0.58, color: ink, maxLines: 1, draw }),
      rich(`${time(lastAt)} · ${day(lastAt)}`, pad + iw * 0.58, y, { size: 11 * k, bold: true, width: iw * 0.42, align: 'right', color: ink, maxLines: 1, draw }),
    );
    y += rowH + 2;
    const scopeH = rich(`${t.scopeLabel} · ${t.scopeLabelKm}`, pad + 5, y + 3, { size: 10 * k, bold: true, width: iw - 10, align: 'center', color: ink, draw: false });
    if (draw) {
      doc.save().roundedRect(pad, y, iw, scopeH + 6, 4).lineWidth(1.2).strokeColor(ink).stroke().restore();
      rich(`${t.scopeLabel} · ${t.scopeLabelKm}`, pad + 5, y + 3, { size: 10 * k, bold: true, width: iw - 10, align: 'center', color: ink });
    }
    y += scopeH + 10;
    if (t.guest) y += rich(`Guest · ភ្ញៀវ: ${t.guest}`, pad, y, { size: 10 * k, width: iw, color: ink, maxLines: 2, draw });
    if (t.rounds.length > 1 || firstAt.getTime() !== lastAt.getTime()) {
      y += rich(`First ordered ${time(firstAt)}`, pad, y, { size: 8 * k, width: iw, color: grey, maxLines: 1, draw });
    }
    y += 3;
    dashed(y, draw);
    y += 6;

    // What to make.
    const qtyW = 34 * k;
    for (const r of t.rounds) {
      if (t.rounds.length > 1) {
        y += rich(`ROUND ${r.round} · លើកទី ${r.round} · ${time(r.at)}`, pad, y, { size: 9 * k, bold: true, width: iw, color: ink, maxLines: 1, draw }) + 2;
      }
      for (const it of r.items) {
        const color = it.served ? grey : ink;
        const qH = rich(`${it.quantity}×`, pad, y, { size: 17 * k, bold: true, width: qtyW, color, maxLines: 1, draw });
        let ny = y + 1.5 * k;
        ny += rich(it.name, pad + qtyW, ny, { size: 14 * k, bold: !it.served, width: iw - qtyW, color, maxLines: 4, draw });
        if (it.variant) ny += rich(it.variant, pad + qtyW, ny, { size: 10 * k, width: iw - qtyW, color, maxLines: 2, draw });
        if (it.served) ny += rich('(served) · បានបម្រើ', pad + qtyW, ny, { size: 8 * k, width: iw - qtyW, color: grey, maxLines: 1, draw });
        y = Math.max(y + qH, ny) + 4 * k;
      }
      if (r.note) {
        const nH = rich(`NOTE · ចំណាំ: ${r.note}`, pad + 6, y + 4, { size: 11 * k, bold: true, width: iw - 12, color: ink, maxLines: 6, draw: false });
        if (draw) {
          doc.save().rect(pad, y, iw, nH + 8).lineWidth(1.6).strokeColor(ink).stroke().restore();
          rich(`NOTE · ចំណាំ: ${r.note}`, pad + 6, y + 4, { size: 11 * k, bold: true, width: iw - 12, color: ink, maxLines: 6 });
        }
        y += nH + 14;
      }
    }
    if (t.note) {
      const nH = rich(`NOTE · ចំណាំ: ${t.note}`, pad + 6, y + 4, { size: 11 * k, bold: true, width: iw - 12, color: ink, maxLines: 6, draw: false });
      if (draw) {
        doc.save().rect(pad, y, iw, nH + 8).lineWidth(1.6).strokeColor(ink).stroke().restore();
        rich(`NOTE · ចំណាំ: ${t.note}`, pad + 6, y + 4, { size: 11 * k, bold: true, width: iw - 12, color: ink, maxLines: 6 });
      }
      y += nH + 14;
    }

    dashed(y, draw);
    y += 5;
    const count = t.rounds.reduce((s, r) => s + r.items.filter((i) => !i.served).reduce((a, i) => a + i.quantity, 0), 0);
    y += rich(`To make · ត្រូវធ្វើ: ${count}`, pad, y, { size: 12 * k, bold: true, width: iw, color: ink, draw });
    y += rich(`Printed ${time(now)} ${day(now)}${opts.printedBy ? ` · ${opts.printedBy}` : ''}`, pad, y, { size: 8 * k, width: iw, color: grey, maxLines: 2, draw });
    return y + pad;
  };

  const now = new Date();
  for (const t of tickets) {
    const needed = layout(t, false, now);
    const pageH = opts.paper === 'A6' ? Math.max(148 * MM, needed) : Math.max(60 * MM, needed);
    doc.addPage({ size: [pageW, pageH], margin: 0 });
    layout(t, true, now);
  }
  doc.end();
  return done;
}
