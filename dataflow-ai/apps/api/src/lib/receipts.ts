import { randomUUID } from 'node:crypto';
import { thinkingOff, withoutThinking } from './ollamaText';
import { promises as fs } from 'node:fs';
import { basename, join } from 'node:path';
import { config } from '../config';
import { prisma } from './core';

/**
 * Receipt photos (expenses and staff claims). They are money documents, so they are kept out of the public
 * media folder and served only to signed-in members of the same company.
 *
 * Reading a receipt uses Gemini when GEMINI_API_KEY is set, otherwise a local Ollama vision model
 * (AI_RECEIPT_MODEL, or any installed model whose name looks like a vision model). With neither, the
 * photo is still kept and the person types the amounts.
 */

export const RECEIPT_DIR = join(config.uploadDir, 'receipts');
export const RECEIPT_URL_PREFIX = '/mobile/money/receipts/';

export function detectImageExt(buf: Buffer): 'jpg' | 'png' | 'webp' | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp';
  return null;
}

export async function saveReceipt(companyId: string, bytes: Buffer, ext: string) {
  const dir = join(RECEIPT_DIR, companyId);
  await fs.mkdir(dir, { recursive: true });
  const file = `${randomUUID()}.${ext}`;
  await fs.writeFile(join(dir, file), bytes);
  return { file, url: `${RECEIPT_URL_PREFIX}${file}` };
}

/** A receipt URL given back by the phone must be one of this company's stored receipts. */
export async function checkReceiptUrl(companyId: string, url: string | null | undefined): Promise<string | null> {
  if (!url) return null;
  if (!url.startsWith(RECEIPT_URL_PREFIX)) return null;
  const file = basename(url.slice(RECEIPT_URL_PREFIX.length));
  if (!/^[0-9a-f-]{36}\.(jpg|png|webp)$/.test(file)) return null;
  const ok = await fs.stat(join(RECEIPT_DIR, companyId, file)).then(() => true, () => false);
  return ok ? `${RECEIPT_URL_PREFIX}${file}` : null;
}

export async function loadReceipt(companyId: string, file: string): Promise<{ bytes: Buffer; mime: string } | null> {
  const safe = basename(file);
  if (!/^[0-9a-f-]{36}\.(jpg|png|webp)$/.test(safe)) return null;
  const bytes = await fs.readFile(join(RECEIPT_DIR, companyId, safe)).catch(() => null);
  if (!bytes) return null;
  const ext = safe.split('.').pop();
  return { bytes, mime: ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg' };
}

// ───────────────────────── Reading a receipt ─────────────────────────

export type ReceiptRead = {
  supplierName: string | null;
  supplierPhone: string | null;
  date: string | null; // YYYY-MM-DD
  currency: 'USD' | 'KHR';
  subtotal: number | null;
  tax: number | null;
  total: number | null;
  /** Amounts converted to USD with the company rate when the receipt is in riel. */
  subtotalUsd: number | null;
  taxUsd: number | null;
  totalUsd: number | null;
  exchangeRateKhr: number;
  billCategory: 'EXPENSE' | 'INVENTORY' | 'UTILITY' | 'RENT' | 'SERVICE';
  claimCategory: 'TRAVEL' | 'FUEL' | 'MEALS' | 'SUPPLIES' | 'PHONE' | 'OTHER';
  items: { name: string; qty: number | null; amount: number | null }[];
  engine: string;
};

const PROMPT = `You read shop receipts and invoices from Cambodia (Khmer or English, USD or riel).
Return ONLY a JSON object with these keys:
supplierName (shop or company name, string or null), supplierPhone (string or null), date ("YYYY-MM-DD" or null),
currency ("USD" or "KHR"; riel, ៛ or KHR means KHR), subtotal (number before VAT or null), tax (VAT amount number or null, 0 if none shown),
total (grand total number or null), billCategory (one of EXPENSE, INVENTORY, UTILITY, RENT, SERVICE),
claimCategory (one of TRAVEL, FUEL, MEALS, SUPPLIES, PHONE, OTHER),
items (array of {name, qty, amount}, at most 15).
Numbers are plain numbers without commas or currency signs. Never invent values: use null when unreadable.`;

let ollamaVisionCache: { at: number; model: string | null } | null = null;

async function ollamaVisionModel(): Promise<string | null> {
  if (process.env.AI_RECEIPT_MODEL) return process.env.AI_RECEIPT_MODEL;
  if (ollamaVisionCache && Date.now() - ollamaVisionCache.at < 60_000) return ollamaVisionCache.model;
  let model: string | null = null;
  try {
    const res = await fetch(`${config.aiAgent.ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(3000) });
    if (res.ok) {
      const data = (await res.json()) as { models?: { name: string }[] };
      model = (data.models ?? []).map((m) => m.name).find((n) => /(vl|llava|vision|gemma3|minicpm-v|moondream)/i.test(n)) ?? null;
    }
  } catch {
    model = null;
  }
  ollamaVisionCache = { at: Date.now(), model };
  return model;
}

function geminiKey(): string | null {
  const key = (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim();
  return key.length > 8 ? key : null;
}

/** Which engine would read a receipt now (null = none: the person types the amounts). */
export async function receiptReaderStatus(): Promise<{ ready: boolean; engine: string | null }> {
  if (geminiKey()) return { ready: true, engine: `Gemini (${config.geminiModel})` };
  const m = await ollamaVisionModel();
  return m ? { ready: true, engine: `Ollama (${m})` } : { ready: false, engine: null };
}

async function readWithGemini(bytes: Buffer, mime: string, prompt = PROMPT): Promise<string> {
  const key = geminiKey()!;
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${config.geminiModel}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }, { inline_data: { mime_type: mime, data: bytes.toString('base64') } }] }],
      generationConfig: { responseMimeType: 'application/json', temperature: 0 },
    }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`Gemini ${res.status}`);
  const data = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
  return data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
}

async function readWithOllama(model: string, bytes: Buffer, prompt = PROMPT): Promise<string> {
  const res = await fetch(`${config.aiAgent.ollamaUrl}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      stream: false,
      ...thinkingOff(model),
      format: 'json',
      options: { temperature: 0 },
      messages: [{ role: 'user', content: prompt, images: [bytes.toString('base64')] }],
    }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`Ollama ${res.status}`);
  const data = (await res.json()) as { message?: { content?: string } };
  return withoutThinking(data.message?.content ?? '');
}

/**
 * Asks the vision model (Gemini when a key is set, else a local Ollama vision model) about a photo and returns
 * the JSON object it answers with. Null when no vision model is set up or the answer is not JSON.
 */
export async function askVisionJson(prompt: string, bytes: Buffer, mime: string): Promise<{ engine: string; json: Record<string, unknown> } | null> {
  let raw = '';
  let engine = '';
  try {
    if (geminiKey()) {
      engine = `Gemini (${config.geminiModel})`;
      raw = await readWithGemini(bytes, mime, prompt);
    } else {
      const model = await ollamaVisionModel();
      if (!model) return null;
      engine = `Ollama (${model})`;
      raw = await readWithOllama(model, bytes, prompt);
    }
  } catch {
    return null;
  }
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    return { engine, json: JSON.parse(m[0]) as Record<string, unknown> };
  } catch {
    return null;
  }
}

const num = (v: unknown): number | null => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const n = Number(v.replace(/[^0-9.\-]/g, ''));
    return v.trim() && Number.isFinite(n) ? n : null;
  }
  return null;
};
const str = (v: unknown, max = 160): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const pick = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T => (allowed.includes(String(v).toUpperCase() as T) ? (String(v).toUpperCase() as T) : fallback);

async function companyKhrRate(companyId: string): Promise<number> {
  const s = await prisma.documentStudioSetting.findUnique({ where: { companyId }, select: { exchangeRateKhr: true } }).catch(() => null);
  return Number(s?.exchangeRateKhr) || 4100;
}

/** Reads amounts, date and shop from a receipt photo. Null when no reader is set up or nothing could be read. */
export async function readReceipt(companyId: string, bytes: Buffer, mime: string): Promise<ReceiptRead | null> {
  let raw = '';
  let engine = '';
  try {
    if (geminiKey()) {
      engine = 'gemini';
      raw = await readWithGemini(bytes, mime);
    } else {
      const model = await ollamaVisionModel();
      if (!model) return null;
      engine = `ollama:${model}`;
      raw = await readWithOllama(model, bytes);
    }
  } catch {
    return null;
  }
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) return null;
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(m[0]);
  } catch {
    return null;
  }

  const currency = pick(j.currency, ['USD', 'KHR'] as const, 'USD');
  let subtotal = num(j.subtotal);
  let tax = num(j.tax);
  let total = num(j.total);
  if (total == null && subtotal != null) total = subtotal + (tax ?? 0);
  if (subtotal == null && total != null) subtotal = total - (tax ?? 0);
  if (tax == null && subtotal != null && total != null) tax = Math.max(0, total - subtotal);
  const rate = await companyKhrRate(companyId);
  const usd = (v: number | null) => (v == null ? null : Math.round((currency === 'KHR' ? v / rate : v) * 100) / 100);
  const date = str(j.date, 10);

  const items = Array.isArray(j.items)
    ? (j.items as unknown[]).slice(0, 15).flatMap((it) => {
        const o = (it ?? {}) as Record<string, unknown>;
        const name = str(o.name, 80);
        return name ? [{ name, qty: num(o.qty), amount: num(o.amount) }] : [];
      })
    : [];

  if (total == null && !str(j.supplierName)) return null;
  return {
    supplierName: str(j.supplierName),
    supplierPhone: str(j.supplierPhone, 40),
    date: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null,
    currency,
    subtotal,
    tax,
    total,
    subtotalUsd: usd(subtotal),
    taxUsd: usd(tax),
    totalUsd: usd(total),
    exchangeRateKhr: rate,
    billCategory: pick(j.billCategory, ['EXPENSE', 'INVENTORY', 'UTILITY', 'RENT', 'SERVICE'] as const, 'EXPENSE'),
    claimCategory: pick(j.claimCategory, ['TRAVEL', 'FUEL', 'MEALS', 'SUPPLIES', 'PHONE', 'OTHER'] as const, 'OTHER'),
    items,
    engine,
  };
}
