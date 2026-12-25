import QRCode from 'qrcode';
import type { OrderKhqrCode } from '@prisma/client';
import { prisma, logger } from './core';
import { generateDynamicKhqr, verifyBakongTransactionByMd5 } from './bakongKhqr';
import { emitNotification } from './notificationsEngine';
import { finalizePaidHeldOrder } from './webChat';

/**
 * Dynamic KHQR codes for order pay pages (/pay/:token), and their payment check with Bakong.
 *
 * The codes used to live only in the API's memory: after a restart (or with a second server) a payment for a code
 * shown earlier was never found, and a pay-first web chat order could even be cancelled at the end of its hold although
 * the customer had paid. Now every code is a row in order_khqr_codes, and a background check asks Bakong about codes
 * that may have been paid, also when nobody has the pay page open.
 */

const VALID_MS = 15 * 60_000;
/** Codes are asked about for this long after they expire (the server may have been down when the customer paid). */
const AFTER_EXPIRY_MS = 24 * 3_600_000;

export interface OrderKhqrView {
  khqrPayload: string;
  khqrMd5: string;
  qrDataUrl: string | null;
  expiresAtMs: number;
  amountCents: number;
  currency: 'USD' | 'KHR';
  accountName: string;
  bank: string;
  recipientAccountId: string;
}

const view = async (c: OrderKhqrCode): Promise<OrderKhqrView> => ({
  khqrPayload: c.khqrPayload,
  khqrMd5: c.khqrMd5,
  qrDataUrl: await QRCode.toDataURL(c.khqrPayload, { errorCorrectionLevel: 'M', margin: 2, width: 300 }).catch(() => null),
  expiresAtMs: c.expiresAt.getTime(),
  amountCents: c.amountCents,
  currency: c.currency === 'KHR' ? 'KHR' : 'USD',
  accountName: c.accountName,
  bank: c.bank,
  recipientAccountId: c.recipientAccountId,
});

/**
 * The order's current code for this amount and account (the same one for 15 minutes, so what the customer scanned is
 * what is checked), or a new one. An older code stays ACTIVE until it expires: a customer may still pay what they scanned.
 */
export async function getOrCreateOrderKhqr(params: {
  companyId: string;
  orderId: string;
  orderNumber: string;
  balance: number;
  currency: 'USD' | 'KHR';
  recipientAccountId: string;
  accountName: string;
  bank: string;
}): Promise<OrderKhqrView> {
  const amountCents = Math.round(params.balance * 100);
  const existing = await prisma.orderKhqrCode.findFirst({
    where: {
      orderId: params.orderId,
      status: 'ACTIVE',
      amountCents,
      currency: params.currency,
      recipientAccountId: params.recipientAccountId,
      expiresAt: { gt: new Date(Date.now() + 60_000) },
    },
    orderBy: { createdAt: 'desc' },
  });
  if (existing) return view(existing);
  const now = Date.now();
  const expiresAtMs = now + VALID_MS;
  const { khqrPayload, khqrMd5 } = generateDynamicKhqr({
    recipientAccountId: params.recipientAccountId,
    recipientName: params.accountName,
    amountCents,
    currency: params.currency,
    paymentReference: params.orderNumber,
    createdAtMs: now,
    expiresAtMs,
  });
  const row = await prisma.orderKhqrCode.create({
    data: {
      companyId: params.companyId,
      orderId: params.orderId,
      khqrPayload,
      khqrMd5,
      amountCents,
      currency: params.currency,
      accountName: params.accountName,
      bank: params.bank,
      recipientAccountId: params.recipientAccountId,
      expiresAt: new Date(expiresAtMs),
    },
  });
  return view(row);
}

type OrderForSettle = {
  id: string;
  companyId: string;
  orderNumber: string;
  currency: string;
  grandTotal: number;
  paidAmount: number;
  status: string;
  invoiceDocumentId: string | null;
};

/** Records one code's verified payment once (the idempotency key is the code), and marks the order and invoice paid. */
async function recordPaid(order: OrderForSettle, code: OrderKhqrCode, verification: Awaited<ReturnType<typeof verifyBakongTransactionByMd5>>) {
  const paidAmount = verification.amountCents ? Number((verification.amountCents / 100).toFixed(2)) : code.amountCents / 100;
  const txRef = verification.externalTxHash || `KHQR-${code.khqrMd5.slice(0, 10).toUpperCase()}`;
  const idempotencyKey = `bakong-pay:${code.khqrMd5}`;
  const recorded = await prisma.$transaction(async (tx) => {
    if (await tx.commercePayment.findFirst({ where: { companyId: order.companyId, idempotencyKey } })) return false;
    // Fresh totals inside the transaction: two codes of one order may be paid, or two checks may run at once.
    const fresh = await tx.salesOrder.findUniqueOrThrow({ where: { id: order.id }, select: { grandTotal: true, paidAmount: true, status: true } });
    const nextPaid = Math.min(fresh.grandTotal, Number((fresh.paidAmount + paidAmount).toFixed(2)));
    const nextPayStatus = nextPaid + 0.01 >= fresh.grandTotal ? 'PAID' : 'PARTIAL';
    await tx.commercePayment.create({
      data: {
        companyId: order.companyId,
        orderId: order.id,
        amount: paidAmount,
        currency: order.currency,
        method: 'KHQR',
        reference: txRef,
        receivingAccount: code.recipientAccountId,
        status: 'VERIFIED',
        recordedByName: 'Bakong KHQR Auto-Verify',
        notes: `Auto-verified via Bakong KHQR (${code.bank})`,
        idempotencyKey,
      },
    });
    await tx.salesOrder.update({
      where: { id: order.id },
      data: { paidAmount: nextPaid, paymentStatus: nextPayStatus, ...(fresh.status === 'PENDING' ? { status: 'CONFIRMED' } : {}) },
    });
    if (order.invoiceDocumentId) {
      await tx.generatedDocument.updateMany({
        where: { id: order.invoiceDocumentId, companyId: order.companyId },
        data: { paidAmount: nextPaid, paymentStatus: nextPayStatus, paymentMethod: 'KHQR', paymentReference: txRef },
      });
    }
    await tx.orderKhqrCode.update({ where: { id: code.id }, data: { status: 'PAID', paidAt: new Date(), lastCheckedAt: new Date() } });
    return true;
  });
  if (!recorded) {
    await prisma.orderKhqrCode.updateMany({ where: { id: code.id, status: 'ACTIVE' }, data: { status: 'PAID', paidAt: new Date() } });
    return txRef;
  }
  await emitNotification({
    companyId: order.companyId,
    category: 'PAYMENT',
    title: `KHQR Payment Verified (${order.orderNumber})`,
    body: `Received ${order.currency} ${paidAmount.toFixed(2)} via ${code.bank} (Ref: ${txRef}).`,
    link: '/app/commerce?tab=orders',
    entityType: 'sales_order',
    entityId: order.id,
  }).catch(() => {});
  return txRef;
}

/**
 * Asks Bakong about this order's codes that may have been paid. When one is settled, records the verified payment once,
 * marks the order and invoice paid, and finishes a pay-first web chat order (stock issued, invoice, thank-you).
 * `live` = a code the customer can still pay is open.
 */
export async function settleOrderKhqr(order: OrderForSettle): Promise<{ paid: true; txHash: string } | { paid: false; live: boolean; error: string | null }> {
  const now = Date.now();
  const codes = await prisma.orderKhqrCode.findMany({
    where: { orderId: order.id, status: 'ACTIVE', expiresAt: { gt: new Date(now - AFTER_EXPIRY_MS) } },
    orderBy: { createdAt: 'desc' },
    take: 10,
  });
  let error: string | null = null;
  for (const code of codes) {
    const verification = await verifyBakongTransactionByMd5(code.khqrMd5).catch((e) => ({ paid: false as const, error: (e as Error).message, rawResponse: {} }));
    if (!verification.paid) {
      error = verification.error ?? error;
      await prisma.orderKhqrCode.update({ where: { id: code.id }, data: { lastCheckedAt: new Date() } }).catch(() => null);
      continue;
    }
    const txHash = await recordPaid(order, code, verification);
    await finalizePaidHeldOrder(order.companyId, order.id);
    return { paid: true, txHash };
  }
  return { paid: false, live: codes.some((c) => c.expiresAt.getTime() > now), error };
}

/** How long to wait between two checks of one code: often while it can be paid, then less and less. */
function checkEvery(code: Pick<OrderKhqrCode, 'expiresAt'>, now: number) {
  const sinceExpiry = now - code.expiresAt.getTime();
  if (sinceExpiry < 0) return 50_000;
  if (sinceExpiry < 15 * 60_000) return 2 * 60_000;
  if (sinceExpiry < 2 * 3_600_000) return 15 * 60_000;
  return 3_600_000;
}

let running = false;
/** One pass of the background check: codes due for a check, by order; codes past the 24 h window become EXPIRED. */
export async function checkOpenOrderKhqrs(limit = 40) {
  if (running) return { checked: 0, paid: 0 };
  running = true;
  try {
    const now = Date.now();
    await prisma.orderKhqrCode.updateMany({ where: { status: 'ACTIVE', expiresAt: { lt: new Date(now - AFTER_EXPIRY_MS) } }, data: { status: 'EXPIRED' } });
    const open = await prisma.orderKhqrCode.findMany({
      where: { status: 'ACTIVE' },
      orderBy: [{ lastCheckedAt: { sort: 'asc', nulls: 'first' } }],
      take: 300,
      select: { id: true, orderId: true, expiresAt: true, lastCheckedAt: true },
    });
    const due = open.filter((c) => !c.lastCheckedAt || now - c.lastCheckedAt.getTime() >= checkEvery(c, now));
    const orderIds = [...new Set(due.map((c) => c.orderId))].slice(0, limit);
    let paid = 0;
    for (const orderId of orderIds) {
      const order = await prisma.salesOrder.findUnique({ where: { id: orderId } });
      if (!order || order.paymentStatus === 'PAID' || order.status === 'CANCELLED') {
        // Nothing left to pay: an earlier code paid it, staff recorded cash, or it was cancelled.
        await prisma.orderKhqrCode.updateMany({ where: { orderId, status: 'ACTIVE' }, data: { status: 'EXPIRED', lastCheckedAt: new Date() } });
        continue;
      }
      const r = await settleOrderKhqr(order).catch((err) => {
        logger.warn({ orderId, err: (err as Error).message }, '[khqr] background check failed');
        return null;
      });
      if (r?.paid) paid++;
    }
    return { checked: orderIds.length, paid };
  } finally {
    running = false;
  }
}

let timer: NodeJS.Timeout | null = null;
/** Starts the background check (every 30 s; each code at its own pace, see checkEvery). */
export function startOrderKhqrWatcher() {
  if (timer || process.env.NODE_ENV === 'test' || process.env.KHQR_WATCH === 'off') return;
  timer = setInterval(() => {
    void checkOpenOrderKhqrs()
      .then((r) => r.paid && logger.info(r, '[khqr] payments found by the background check'))
      .catch((err) => logger.warn({ err: (err as Error).message }, '[khqr] background check failed'));
  }, 30_000);
  timer.unref();
}
