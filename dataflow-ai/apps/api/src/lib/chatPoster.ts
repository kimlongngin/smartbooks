import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { KHMER_CHAR_RE, KHMER_RUN_SPLIT_RE, resolveKhmerFonts } from './documentStudioEngine';

/** A5 counter/door poster: "Chat & order with us" in English and Khmer, a large QR and the link under it. */
export async function renderChatPoster(params: { url: string; shopName: string }): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A5', margin: 36, info: { Title: `${params.shopName} · Chat & order` } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));

  const fonts = resolveKhmerFonts();
  if (fonts.regular) doc.registerFont('km', fonts.regular);
  if (fonts.bold) doc.registerFont('kmb', fonts.bold);
  const W = doc.page.width;
  const H = doc.page.height;
  /** Centered text with Khmer runs in the Khmer font (it has no Latin letters). */
  const center = (text: string, y: number, size: number, color: string, bold = false) => {
    const parts = text.split(KHMER_RUN_SPLIT_RE).filter((r) => r.length);
    const fontFor = (r: string) => (KHMER_CHAR_RE.test(r) && fonts.regular ? (bold && fonts.bold ? 'kmb' : 'km') : bold ? 'Helvetica-Bold' : 'Helvetica');
    doc.fontSize(size).fillColor(color);
    const width = parts.reduce((s, r) => s + doc.font(fontFor(r)).widthOfString(r), 0);
    let x = (W - width) / 2;
    for (const r of parts) {
      // Same baseline for both fonts, so Latin words sit level with Khmer ones.
      doc.font(fontFor(r)).text(r, x, y + size * 0.85, { lineBreak: false, baseline: 'alphabetic' });
      x += doc.widthOfString(r);
    }
  };

  doc.rect(0, 0, W, 120).fill('#1e3a8a');
  center(params.shopName, 34, 22, '#ffffff', true);
  center('Chat & order with us', 66, 15, '#c7d2fe', true);
  center('ឆាត និងកម្មង់ទំនិញជាមួយយើង', 88, 13, '#c7d2fe');

  const qr = await QRCode.toBuffer(params.url, { width: 900, margin: 1, errorCorrectionLevel: 'M' });
  const size = 250;
  const qy = 150;
  doc.roundedRect((W - size) / 2 - 12, qy - 12, size + 24, size + 24, 14).lineWidth(1.5).stroke('#cbd5e1');
  doc.image(qr, (W - size) / 2, qy, { width: size, height: size });

  center('Scan with your phone camera', qy + size + 30, 13, '#0f172a', true);
  center('ស្កេនដោយកាមេរ៉ាទូរស័ព្ទរបស់អ្នក', qy + size + 50, 12, '#334155');
  center('Ask about products, prices and stock · Pay by KHQR', qy + size + 78, 10, '#475569');
  center('សួរពីទំនិញ តម្លៃ និងស្តុក · បង់ប្រាក់តាម KHQR', qy + size + 94, 10, '#475569');
  doc.font('Helvetica').fontSize(8.5).fillColor('#64748b').text(params.url, 36, H - 52, { width: W - 72, align: 'center' });

  doc.end();
  return done;
}
