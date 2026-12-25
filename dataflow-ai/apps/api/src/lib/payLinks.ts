import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { networkInterfaces } from 'node:os';
import { config } from '../config';
import { prisma, HttpError } from './core';
import { generateDynamicKhqr } from './bakongKhqr';

/** Public company images (logos, static payment QR) live here, served by /public/company-assets. */
export const COMPANY_ASSETS_DIR = join(config.uploadDir, '..', 'company-assets');
/** Customers' payment proofs: private, never served publicly. */
export const PAYMENT_PROOFS_DIR = join(config.uploadDir, 'payment-proofs');

/** This computer's Wi-Fi/LAN IPv4 address, so phones on the same network can open links in development. */
export function lanAddress(): string | null {
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')) return a.address;
    }
  }
  return null;
}

const LOOPBACK_HOST = /\/\/(localhost|127\.0\.0\.1)(?=[:/]|$)/;

/**
 * Where customers open pay links, table menus and chat links (the web app). Set PUBLIC_WEB_URL in production.
 * In development a localhost address is useless on a customer's phone, so it becomes this computer's LAN address
 * (or the host the visitor already reached, when given).
 */
export function publicWebUrl(visitorHost?: string) {
  const base = (process.env.PUBLIC_WEB_URL || config.webOrigins[0] || 'http://localhost:5173').replace(/\/+$/, '');
  if (process.env.PUBLIC_WEB_URL || process.env.NODE_ENV === 'production' || process.env.VITEST || !LOOPBACK_HOST.test(base)) return base;
  const host = visitorHost && !/^(localhost|127\.0\.0\.1|::1)$/.test(visitorHost) ? visitorHost : lanAddress();
  return host ? base.replace(LOOPBACK_HOST, `//${host}`) : base;
}

/** The order's stable pay-link token (created once; two clicks never make two links). */
export async function ensurePaymentLinkToken(orderId: string) {
  const order = await prisma.salesOrder.findUniqueOrThrow({ where: { id: orderId }, select: { paymentLinkToken: true } });
  if (order.paymentLinkToken) return order.paymentLinkToken;
  await prisma.salesOrder.updateMany({ where: { id: orderId, paymentLinkToken: null }, data: { paymentLinkToken: randomBytes(18).toString('base64url') } });
  return (await prisma.salesOrder.findUniqueOrThrow({ where: { id: orderId }, select: { paymentLinkToken: true } })).paymentLinkToken!;
}

export type PaymentQr =
  | { mode: 'DYNAMIC_KHQR'; khqrPayload: string; expiresAt: Date; accountName: string; bank: string }
  | { mode: 'STATIC_QR'; staticQrUrl: string; staticQrPath: string | null; accountName: string; bank: string }
  | { mode: 'NONE' };

/**
 * How this shop gets paid by QR: an exact-amount KHQR to its own Bakong ID if it set one,
 * otherwise its uploaded bank QR image, otherwise nothing.
 */
export async function resolvePaymentQr(
  order: { companyId: string; orderNumber: string; currency: string },
  amount: number,
  merchantName: string,
  validForMs: number,
): Promise<PaymentQr> {
  if (amount <= 0) return { mode: 'NONE' };
  const methods = await prisma.companyPaymentMethod.findMany({
    where: { companyId: order.companyId, isActive: true, methodType: 'BAKONG_KHQR' },
    orderBy: [{ isDefaultForInvoices: 'desc' }, { isPrimary: 'desc' }, { sortOrder: 'asc' }],
  });
  const currency = order.currency === 'KHR' ? 'KHR' : order.currency === 'USD' ? 'USD' : null;
  const dynamic = currency ? (methods.find((m) => m.bakongAccountId && m.currency === currency) ?? methods.find((m) => m.bakongAccountId)) : undefined;
  if (dynamic?.bakongAccountId && currency) {
    const now = Date.now();
    const expiresAtMs = now + validForMs;
    const { khqrPayload } = generateDynamicKhqr({
      recipientAccountId: dynamic.bakongAccountId,
      recipientName: dynamic.accountOwnerName || merchantName,
      amountCents: Math.round(amount * 100),
      currency,
      paymentReference: order.orderNumber,
      createdAtMs: now,
      expiresAtMs,
    });
    return { mode: 'DYNAMIC_KHQR', khqrPayload, expiresAt: new Date(expiresAtMs), accountName: dynamic.accountDisplayName, bank: dynamic.providerName };
  }
  const staticMethod = methods.find((m) => m.staticQrUrl);
  if (staticMethod?.staticQrUrl) {
    // /api/v1/public/company-assets/<companyId>/<file> → the file on disk (for printing into PDFs)
    const m = staticMethod.staticQrUrl.match(/company-assets\/([0-9a-f-]{36})\/([A-Za-z0-9._-]+)$/i);
    const p = m ? join(COMPANY_ASSETS_DIR, m[1], basename(m[2])) : null;
    return {
      mode: 'STATIC_QR',
      staticQrUrl: staticMethod.staticQrUrl,
      staticQrPath: p && existsSync(p) ? p : null,
      accountName: staticMethod.accountDisplayName,
      bank: staticMethod.providerName,
    };
  }
  return { mode: 'NONE' };
}

// ───────────────────────── Payment proofs ─────────────────────────

export const MAX_PROOF_BYTES = 5 * 1024 * 1024;
export const MAX_PROOFS_PER_ORDER = 5;

/** Only real images or PDFs are accepted (checked by their first bytes, not the file name). */
export function detectProofType(buf: Buffer): { ext: string; mime: string } | null {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { ext: 'png', mime: 'image/png' };
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: 'jpg', mime: 'image/jpeg' };
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return { ext: 'webp', mime: 'image/webp' };
  if (buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-') return { ext: 'pdf', mime: 'application/pdf' };
  return null;
}

/** `target`: a sales order ({ id, companyId }) or a course enrolment ({ enrollmentId, companyId }). */
export async function savePaymentProof(
  target: { id?: string; enrollmentId?: string; companyId: string },
  file: { buffer: Buffer; originalname: string },
  meta: { payerName?: string | null; reference?: string | null },
) {
  if (file.buffer.length > MAX_PROOF_BYTES) throw new HttpError(413, 'The file is too large (maximum 5 MB).');
  const kind = detectProofType(file.buffer);
  if (!kind) throw new HttpError(415, 'Please upload a photo (JPG, PNG, WEBP) or a PDF of the payment.');
  const owner = target.enrollmentId ? { enrollmentId: target.enrollmentId } : { orderId: target.id! };
  const order = { companyId: target.companyId };
  const count = await prisma.salesPaymentProof.count({ where: owner });
  if (count >= MAX_PROOFS_PER_ORDER) throw new HttpError(429, `You can upload up to ${MAX_PROOFS_PER_ORDER} files for one order. Please contact the shop.`);

  const dir = join(PAYMENT_PROOFS_DIR, order.companyId);
  mkdirSync(dir, { recursive: true });
  const storedName = `${randomUUID()}.${kind.ext}`;
  writeFileSync(join(dir, storedName), file.buffer, { mode: 0o600 });
  const original = (file.originalname || `payment.${kind.ext}`).replace(/[^\w.\- ]+/g, '_').slice(0, 120);
  return prisma.salesPaymentProof.create({
    data: {
      companyId: order.companyId,
      ...owner,
      storedName,
      originalName: original,
      mimeType: kind.mime,
      sizeBytes: file.buffer.length,
      payerName: meta.payerName ?? null,
      reference: meta.reference ?? null,
    },
  });
}

export function readPaymentProof(proof: { companyId: string; storedName: string }) {
  const p = join(PAYMENT_PROOFS_DIR, proof.companyId, basename(proof.storedName));
  if (!existsSync(p)) throw new HttpError(404, 'The file is no longer available.');
  return readFileSync(p);
}
