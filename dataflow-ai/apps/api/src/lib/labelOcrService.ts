import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createWorker } from 'tesseract.js';
import { config } from '../config';
import { HttpError, logger } from './core';
import { isPaymentQrPayload, isValidEan13, isValidEan8, isValidUpcA } from './scanPosService';

export interface LabelOcrFields {
  nameEn: string | null;
  nameKm: string | null;
  brand: string | null;
  size: string | null;
  unit: string | null;
  expiryDate: string | null;
  barcode: string | null;
  description: string | null;
}

export interface LabelOcrResult {
  engine: 'tesseract.js';
  languages: string[];
  confidence: number;
  rawText: string;
  warnings: string[];
  fields: LabelOcrFields;
}

const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);

export function detectImageMimeFromMagic(buf: Buffer): string | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return null;
}

function normalizeUnit(rawUnit: string): string {
  const u = rawUnit.toLowerCase().trim();
  if (u === 'ml' || u === 'milliliter' || u === 'milliliters') return 'bottle';
  if (u === 'l' || u === 'lt' || u === 'ltr' || u === 'liter' || u === 'litre') return 'liter';
  if (u === 'kg' || u === 'kgs' || u === 'kilogram') return 'kg';
  if (u === 'g' || u === 'gm' || u === 'gr' || u === 'gram' || u === 'grams') return 'g';
  if (u === 'box' || u === 'boxes') return 'box';
  if (u === 'pack' || u === 'packs' || u === 'pkt' || u === 'pouch' || u === 'bag') return 'pack';
  if (u === 'bottle' || u === 'btl' || u === 'can') return 'bottle';
  if (u === 'set' || u === 'sets') return 'set';
  return 'pcs';
}

const KHMER_RE = /[\u1780-\u17FF]/;
const LATIN_RE = /[A-Za-z]{2,}/;

/** Parse raw OCR text into structured product fields. Never invents selling prices or missing data. */
export function parseProductLabelText(rawText: string, confidence: number): Omit<LabelOcrResult, 'engine' | 'languages'> {
  const warnings: string[] = [];
  const cleanedLines = rawText
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length >= 2);

  if (cleanedLines.length === 0) {
    warnings.push('No readable text detected on the label. Try cropping closer, rotating, or improving lighting.');
  } else if (confidence < 55) {
    warnings.push(`Low OCR confidence (${Math.round(confidence)}%). Please review and correct the suggested fields.`);
  }

  const fullText = cleanedLines.join('\n');

  // 1. Size & Unit extraction (e.g., 500g, 1.5L, 250 ml, 12 pcs)
  let size: string | null = null;
  let unit: string | null = null;
  const sizeMatch = fullText.match(/\b(\d+(?:[.,]\d+)?)\s*(kg|kgs|g|gm|gr|ml|l|lt|ltr|liter|litre|pcs|pc|pack|packs|box|bottle|btl|oz|lb)\b/i);
  if (sizeMatch) {
    size = `${sizeMatch[1]}${sizeMatch[2].toLowerCase()}`;
    unit = normalizeUnit(sizeMatch[2]);
  }

  // 2. Expiration date extraction (EXP / BBE / Best Before / ផុតកំណត់)
  let expiryDate: string | null = null;
  const expMatch = fullText.match(/(?:EXP|EXPIRY|BEST\s*BEFORE|BBE|USE\s*BY|ផុតកំណត់)[\s:.-]*([0-9]{1,4}[/\-.][0-9]{2,4}(?:[/\-.][0-9]{2,4})?)/i);
  if (expMatch) {
    expiryDate = expMatch[1].trim();
  }

  // 3. Barcode / QR number extraction (handles spaced digits like "6 921906 760914" & blurry OCR lookalikes via checksum)
  let barcode: string | null = null;
  const checkValidBarcode = (digits: string): boolean =>
    !isPaymentQrPayload(digits) && (isValidEan13(digits) || isValidUpcA(digits) || isValidEan8(digits));

  // 3a. Contiguous or spaced/dashed digit sequences (e.g. "6 921906 760914", "8-846002-481704")
  const spacedDigitMatches = fullText.match(/(?:\d[\s-]?){8,14}/g) ?? [];
  for (const raw of spacedDigitMatches) {
    const d = raw.replace(/[\s-]/g, '');
    if (d.length >= 8 && d.length <= 13 && checkValidBarcode(d)) {
      barcode = d;
      break;
    }
  }

  // 3b. Blurry close-up OCR lookalike correction (O->0, I/l/|->1, S->5, B->8, Z->2, G->6) validated strictly by EAN/UPC checksum
  if (!barcode) {
    const fixLookalikes = (s: string) =>
      s
        .replace(/[OoQD]/g, '0')
        .replace(/[Il|!]/g, '1')
        .replace(/[Zz]/g, '2')
        .replace(/[Ss]/g, '5')
        .replace(/[G]/g, '6')
        .replace(/[B]/g, '8')
        .replace(/[\s-]/g, '');

    for (const line of cleanedLines) {
      // Only consider tokens/lines that are predominantly digits + lookalike chars
      const candidates = line.match(/[0-9OoQDIl|!ZzSsGB\s-]{8,20}/g) ?? [];
      for (const cand of candidates) {
        const digitCount = (cand.match(/\d/g) ?? []).length;
        if (digitCount < 6) continue;
        const normalized = fixLookalikes(cand).replace(/\D/g, '');
        for (const len of [13, 12, 8]) {
          if (normalized.length < len) continue;
          for (let i = 0; i <= normalized.length - len; i++) {
            const sub = normalized.slice(i, i + len);
            if (checkValidBarcode(sub)) {
              barcode = sub;
              break;
            }
          }
          if (barcode) break;
        }
        if (barcode) break;
      }
      if (barcode) break;
    }
  }

  // 3c. Explicit QR / Barcode / Code label prefix (e.g. "QR: 12345678", "Code: PRD-9921")
  if (!barcode) {
    const explicitCode = fullText.match(/(?:BARCODE|QR\s*CODE|QR|ITEM\s*CODE|PRODUCT\s*CODE)[\s:៖#-]+([A-Za-z0-9_-]{6,32})/i);
    if (explicitCode && !isPaymentQrPayload(explicitCode[1])) {
      barcode = explicitCode[1].trim();
    }
  }

  // 4. Explicit Brand line or first short uppercase heading
  let brand: string | null = null;
  const brandExplicit = fullText.match(/(?:BRAND|ម៉ាក)[\s:៖-]+([^\n]{2,40})/i);
  if (brandExplicit) {
    brand = brandExplicit[1].trim();
  }

  // Filter out metadata-only lines (dates, barcodes, pure numbers, weights-only) when picking product names
  const isMetaLine = (l: string) =>
    /^(?:EXP|MFG|BBE|LOT|BATCH|NET\s*WT|WEIGHT|INGREDIENTS|NUTRITION|BARCODE|SKU)/i.test(l) ||
    /^\d[\d\s/.-]*$/.test(l);

  const kmLines = cleanedLines.filter((l) => KHMER_RE.test(l) && !isMetaLine(l));
  const enLines = cleanedLines.filter((l) => LATIN_RE.test(l) && !KHMER_RE.test(l) && !isMetaLine(l));

  let nameKm: string | null = kmLines[0] ?? null;
  let nameEn: string | null = null;

  if (enLines.length > 0) {
    // If first English line looks like a short all-caps brand and there's a second descriptive line, separate brand + name
    if (!brand && enLines.length >= 2 && enLines[0].length <= 22 && enLines[0] === enLines[0].toUpperCase() && !/\d/.test(enLines[0])) {
      brand = enLines[0];
      nameEn = enLines[1];
    } else {
      nameEn = enLines[0];
    }
    if (size && nameEn && !nameEn.toLowerCase().includes(size.toLowerCase())) {
      nameEn = `${nameEn} ${size}`;
    }
  } else if (!nameKm && cleanedLines.length > 0) {
    nameEn = cleanedLines[0];
  }

  // Clean lengths
  if (nameEn) nameEn = nameEn.slice(0, 140);
  if (nameKm) nameKm = nameKm.slice(0, 140);

  const descParts = [
    brand && `Brand: ${brand}`,
    size && `Size: ${size}`,
    expiryDate && `Expiry: ${expiryDate}`,
  ].filter(Boolean);
  const description = descParts.length > 0 ? descParts.join(' · ') : null;

  if (!nameEn && !nameKm && cleanedLines.length > 0) {
    warnings.push('Could not reliably isolate a product name; please enter it manually.');
  }

  return {
    confidence: Math.round(confidence * 10) / 10,
    rawText: fullText,
    warnings,
    fields: {
      nameEn,
      nameKm,
      brand,
      size,
      unit,
      expiryDate,
      barcode,
      description,
    },
  };
}

/** Run Tesseract.js OCR on a JPEG/PNG/WebP product label image (Khmer + English). */
export async function runProductLabelOcr(params: {
  buffer: Buffer;
  mimetype?: string;
  languages?: ('eng' | 'khm')[];
}): Promise<LabelOcrResult> {
  const detectedMime = detectImageMimeFromMagic(params.buffer);
  if (!detectedMime || (params.mimetype && !ALLOWED_IMAGE_MIMES.has(params.mimetype.toLowerCase()))) {
    throw new HttpError(400, 'Only JPEG, PNG, and WebP images are supported for label OCR');
  }

  const cacheDir = join(config.uploadDir, 'tessdata-cache');
  if (!existsSync(cacheDir)) mkdirSync(cacheDir, { recursive: true });

  const requestedLangs = params.languages && params.languages.length > 0 ? params.languages : (['eng', 'khm'] as ('eng' | 'khm')[]);
  const langStr = requestedLangs.join('+');

  let rawText = '';
  let confidence = 0;
  let usedLangs: string[] = [...requestedLangs];
  const extraWarnings: string[] = [];

  let worker: Awaited<ReturnType<typeof createWorker>> | null = null;
  try {
    try {
      worker = await createWorker(langStr, 1, {
        cachePath: cacheDir,
        logger: () => {},
      });
    } catch (err) {
      // If Khmer traineddata fails to fetch (e.g., restricted offline network), fall back cleanly to English
      logger.warn({ err: (err as Error).message, langStr }, '[label-ocr] Primary language init failed, retrying with eng');
      if (langStr !== 'eng') {
        worker = await createWorker('eng', 1, { cachePath: cacheDir, logger: () => {} });
        usedLangs = ['eng'];
        extraWarnings.push('Khmer OCR language pack could not be loaded right now; fell back to English OCR.');
      } else {
        throw err;
      }
    }

    const ret = await worker.recognize(params.buffer, { rotateAuto: true });
    rawText = ret.data.text ?? '';
    confidence = Number(ret.data.confidence ?? 0);
    // Packages scatter text in blocks at odd sizes; when the page read is weak, read again as sparse text
    // (Tesseract page-segmentation mode 11) and keep whichever read is more confident.
    if (confidence < 70) {
      try {
        await worker.setParameters({ tessedit_pageseg_mode: '11' as never });
        const sparse = await worker.recognize(params.buffer, { rotateAuto: true });
        const sparseConf = Number(sparse.data.confidence ?? 0);
        if (sparseConf > confidence + 3 || (!rawText.trim() && sparse.data.text?.trim())) {
          rawText = sparse.data.text ?? '';
          confidence = sparseConf;
        }
      } catch {
        // keep the first read
      }
    }
  } catch (err) {
    logger.error({ err: (err as Error).message }, '[label-ocr] OCR execution failed');
    throw new HttpError(503, 'OCR engine is temporarily unavailable. Please enter product details manually or retry.');
  } finally {
    if (worker) {
      await worker.terminate().catch(() => {});
    }
  }

  const parsed = parseProductLabelText(rawText, confidence);
  return {
    engine: 'tesseract.js',
    languages: usedLangs,
    confidence: parsed.confidence,
    rawText: parsed.rawText,
    warnings: [...extraWarnings, ...parsed.warnings],
    fields: parsed.fields,
  };
}
