import { prisma } from './core';
import { runProductLabelOcr, detectImageMimeFromMagic } from './labelOcrService';
import { askVisionJson } from './receipts';
import { isPaymentQrPayload, isValidEan13, isValidEan8, isValidUpcA } from './scanPosService';

/**
 * "AI scan" of a product photo: reads the label (Tesseract OCR, Khmer + English, always) and, when a vision
 * model is set up (Gemini key or an Ollama vision model), asks it what the product is. The merged fields fill a
 * new-product form or a goods-receipt line (expiry, batch), and are matched against this company's catalog to
 * find the product. Nothing here changes stock or prices; prices are never read from a photo.
 */

const VISION_PROMPT = `You are looking at a photo of a product, its package or its label, in a shop in Cambodia.
Answer only with one JSON object with these keys:
name (the product name in English as printed, with brand and size when shown; if nothing is printed, a short plain description),
nameKm (the Khmer name when it is printed on it, else null),
brand, size (like "500ml" or "1kg"), unit (one of pcs, bottle, can, pack, box, bag, kg, g, liter, set),
barcode (the digits printed under a barcode when readable, else null),
expiryDate (as printed after EXP, Best before or ផុតកំណត់, else null),
batchNumber (as printed after LOT or Batch, else null),
category (one short general category such as Drinks, Snacks, Cosmetics, Medicine, Household),
keywords (3 to 8 short English words a shop worker would search the catalog with).
Never invent values: use null when you cannot read it.`;

export interface PhotoFields {
  name: string | null;
  nameKm: string | null;
  brand: string | null;
  size: string | null;
  unit: string | null;
  barcode: string | null;
  expiryDate: string | null;
  batchNumber: string | null;
  category: string | null;
  keywords: string[];
}

export interface PhotoMatch {
  productId: string;
  score: number; // 0–100
  reason: string;
}

export interface PhotoScanResult {
  engine: string;
  visionUsed: boolean;
  fields: PhotoFields;
  rawText: string;
  confidence: number;
  warnings: string[];
  matches: PhotoMatch[];
}

const UNITS = ['pcs', 'bottle', 'can', 'pack', 'box', 'bag', 'kg', 'g', 'liter', 'set'];
const STOP = new Set(
  'the and with for from net weight wt exp mfg date best before use made product products ingredients nutrition contains per serving store keep cool dry place lot batch barcode www com imported distributed by of in to a an is are'.split(
    ' ',
  ),
);

const txt = (v: unknown, max = 160): string | null => (typeof v === 'string' && v.trim() && v.trim().toLowerCase() !== 'null' ? v.trim().slice(0, max) : null);

function validBarcode(v: string | null): string | null {
  if (!v) return null;
  const d = v.replace(/[\s-]/g, '');
  if (isPaymentQrPayload(d)) return null;
  if (/^\d+$/.test(d) && (isValidEan13(d) || isValidUpcA(d) || isValidEan8(d))) return d;
  return null;
}

function batchFromText(raw: string): string | null {
  const m = raw.match(/(?:LOT|BATCH|B\/N|LOT\s*NO)[\s:.#-]*([A-Z0-9][A-Z0-9-]{2,19})/i);
  return m ? m[1].toUpperCase() : null;
}

/** Search words from the photo: Latin words of 3+ letters (or size like 330ml) and Khmer runs of 3+ characters. */
function words(text: string | null | undefined): string[] {
  if (!text) return [];
  const out: string[] = [];
  for (const raw of text.toLowerCase().split(/[^a-z0-9ក-៿.]+/)) {
    const w = raw.replace(/^\.+|\.+$/g, '');
    if (!w) continue;
    if (/[ក-៿]/.test(w)) {
      if (w.length >= 3) out.push(w);
    } else if (/^\d+$/.test(w)) {
      // Model numbers (5490, 330) count; long digit runs are barcodes or dates, matched separately.
      if (w.length >= 3 && w.length <= 6) out.push(w);
    } else if (/^\d+(?:\.\d+)?[a-z]{1,3}$/.test(w) || (/^[a-z0-9]{3,}$/.test(w) && !STOP.has(w))) {
      // Sizes and specs (330ml, 1.5l, 16gb) and words.
      out.push(w);
    }
  }
  return out;
}

async function matchCatalog(companyId: string, f: PhotoFields, rawText: string): Promise<PhotoMatch[]> {
  const found = new Map<string, PhotoMatch>();

  // 1. A readable barcode is a sure match.
  if (f.barcode) {
    const byCode = await prisma.product.findMany({
      where: { companyId, status: { not: 'ARCHIVED' }, OR: [{ barcode: f.barcode }, { sku: { equals: f.barcode, mode: 'insensitive' } }] },
      select: { id: true },
      take: 3,
    });
    for (const p of byCode) found.set(p.id, { productId: p.id, score: 100, reason: 'barcode' });
  }

  // 2. Words: what the AI named the product counts most, then brand and keywords, then other label text.
  const weighted = new Map<string, number>();
  const add = (list: string[], w: number) => {
    for (const t of list) weighted.set(t, Math.max(weighted.get(t) ?? 0, w));
  };
  add(words(f.name), 3);
  add(words(f.nameKm), 3);
  add(words(f.brand), 3);
  add(words(f.size), 2);
  add(f.keywords.flatMap((k) => words(k)), 2);
  add(words(rawText).slice(0, 40), 1);
  const tokens = [...weighted.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30);
  if (tokens.length) {
    const rows = await prisma.product.findMany({
      where: {
        companyId,
        status: { not: 'ARCHIVED' },
        OR: tokens.flatMap(([t]) => [
          { name: { contains: t, mode: 'insensitive' as const } },
          { nameKm: { contains: t, mode: 'insensitive' as const } },
          { sku: { equals: t, mode: 'insensitive' as const } },
        ]),
      },
      select: { id: true, name: true, nameKm: true, sku: true },
      take: 250,
    });
    const photoText = [...weighted.keys()].join(' ');
    for (const p of rows) {
      const hay = `${p.name} ${p.nameKm ?? ''} ${p.sku}`.toLowerCase();
      let hit = 0;
      let total = 0;
      const matched: string[] = [];
      for (const [t, w] of tokens) {
        total += w;
        if (hay.includes(t)) {
          hit += w;
          matched.push(t);
        }
      }
      // How much of the product's own name shows on the photo: "Coca Cola 330ml" vs a label reading coca, cola, 330ml.
      const nameWords = words(`${p.name} ${p.nameKm ?? ''}`);
      const covered = nameWords.length ? nameWords.filter((w) => photoText.includes(w)).length / nameWords.length : 0;
      const strength = Math.min(1, hit / Math.max(6, Math.min(total, 12)));
      const score = Math.round(100 * (0.6 * covered + 0.4 * strength));
      if (score < 25 || matched.length === 0) continue;
      const prev = found.get(p.id);
      if (!prev || prev.score < score) found.set(p.id, { productId: p.id, score: Math.min(99, score), reason: matched.slice(0, 4).join(', ') });
    }
  }

  return [...found.values()].sort((a, b) => b.score - a.score).slice(0, 8);
}

export async function scanProductPhoto(
  companyId: string,
  bytes: Buffer,
  mime: string,
  opts: { match: boolean; barcode?: string | null },
): Promise<PhotoScanResult> {
  const realMime = detectImageMimeFromMagic(bytes) ?? mime;
  const [ocr, vision] = await Promise.all([
    runProductLabelOcr({ buffer: bytes, mimetype: realMime, languages: ['eng', 'khm'] }).catch(() => null),
    askVisionJson(VISION_PROMPT, bytes, realMime),
  ]);

  const v = vision?.json ?? {};
  const o = ocr?.fields;
  const rawText = ocr?.rawText ?? '';
  const unit = txt(v.unit)?.toLowerCase() ?? o?.unit ?? null;
  // Small vision models sometimes describe a product that is not in the photo (blurred, dark, cut-off shot). When the
  // OCR found real text, keep the model's Latin name/brand only if at least one of its words is in that text.
  const ocrText = rawText.toLowerCase();
  const grounded = (val: string | null) => {
    if (!val || ocrText.replace(/\s/g, '').length < 12) return val;
    const words = val.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [];
    return words.length === 0 || words.some((w) => ocrText.includes(w)) ? val : null;
  };
  const fields: PhotoFields = {
    name: grounded(txt(v.name, 140)) ?? o?.nameEn ?? null,
    nameKm: txt(v.nameKm, 140) ?? o?.nameKm ?? null,
    brand: grounded(txt(v.brand, 60)) ?? o?.brand ?? null,
    size: txt(v.size, 30) ?? o?.size ?? null,
    unit: unit && UNITS.includes(unit) ? unit : null,
    // A barcode the phone's scanner read from the same photo beats digits read as text.
    barcode: txt(opts.barcode, 120) ?? validBarcode(txt(v.barcode, 20)) ?? validBarcode(o?.barcode ?? null),
    expiryDate: txt(v.expiryDate, 30) ?? o?.expiryDate ?? null,
    batchNumber: txt(v.batchNumber, 30) ?? batchFromText(rawText),
    category: txt(v.category, 40),
    keywords: Array.isArray(v.keywords) ? v.keywords.map((k) => txt(k, 30)).filter((k): k is string => Boolean(k)).slice(0, 8) : [],
  };

  const warnings: string[] = [...(ocr?.warnings ?? [])];
  if (!ocr) warnings.push('The label reader could not run on this photo.');
  if (!vision) warnings.push('Only the printed text was read. Set up a vision model (GEMINI_API_KEY, or `ollama pull qwen2.5vl:7b`) so the AI can also recognise products with little text.');

  // Labels printed in one language: the same name serves as both the English and the Khmer name.
  if (!fields.nameKm && fields.name && /[\u1780-\u17ff]/.test(fields.name)) fields.nameKm = fields.name;
  if (!fields.name && fields.nameKm) fields.name = fields.nameKm;

  return {
    engine: vision ? `${vision.engine} + OCR` : 'OCR (Tesseract, Khmer + English)',
    visionUsed: Boolean(vision),
    fields,
    rawText: rawText.slice(0, 2000),
    confidence: ocr?.confidence ?? 0,
    warnings,
    matches: opts.match ? await matchCatalog(companyId, fields, rawText) : [],
  };
}
