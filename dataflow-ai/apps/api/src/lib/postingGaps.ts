import type { Prisma as P } from '@dataflow/database';
import { prisma, HttpError } from './core';
import { postCommercePaymentToLedger, postSalesOrderInvoiceToLedger } from './accountingEngine';
import { emitNotification } from './notificationsEngine';
import { moneyAccountFor, paymentMethodFromLabel } from './moneyAccounts';

/**
 * Sales and payments are recorded in the books automatically. When that fails (most often because the month's
 * accounting period is closed) the sale itself must still go through, but nobody may be left unaware:
 * - reportPostingFailure: an audit event + a notification, once per record.
 * - findPostingGaps: invoiced sales and payments with no journal entry, for the Accounting banner.
 * - postMissingEntries: records them (each journal entry has its own key, so nothing is ever recorded twice).
 */

const PP_OFFSET = 7 * 3600_000;
const ppToday = () => new Date(Date.now() + PP_OFFSET).toISOString().slice(0, 10);
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** A month can be closed only once it is over (Phnom Penh time): closing early blocks every later sale of that month. */
export function assertPeriodHasEnded(periodKey: string) {
  const [y, m] = periodKey.split('-').map(Number);
  const nextMonth = `${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}-01`;
  if (ppToday() < nextMonth) {
    throw new HttpError(
      409,
      `${MONTHS[m - 1]} ${y} is not over yet. Close it from ${nextMonth} on; closing it now would stop every later sale and payment of ${MONTHS[m - 1]} from reaching the books.`,
    );
  }
}

export type PostingKind = 'SALE' | 'PAYMENT' | 'REVERSAL';

export async function reportPostingFailure(params: { companyId: string; kind: PostingKind; entityId: string; label: string; error: unknown }) {
  const message = params.error instanceof Error ? params.error.message : String(params.error);
  try {
    const seen = await prisma.accountingAuditEvent.findFirst({
      where: { companyId: params.companyId, action: 'AUTO_POST_FAILED', entityId: params.entityId },
      select: { id: true },
    });
    await prisma.accountingAuditEvent.create({
      data: {
        companyId: params.companyId,
        action: 'AUTO_POST_FAILED',
        entityType: params.kind === 'PAYMENT' ? 'commerce_payment' : 'sales_order',
        entityId: params.entityId,
        actorName: 'System',
        details: { kind: params.kind, label: params.label, error: message } as P.InputJsonValue,
      },
    });
    if (!seen) {
      const what = params.kind === 'PAYMENT' ? 'Payment' : params.kind === 'REVERSAL' ? 'Cancellation' : 'Sale';
      await emitNotification({
        companyId: params.companyId,
        category: 'ACCOUNTING',
        title: `${what} ${params.label} is not in the books`,
        titleKm: `${params.label} មិនទាន់កត់ត្រាក្នុងបញ្ជីគណនេយ្យ`,
        body: `${message} Open Accounting → Financial Overview and press "Record them now" once it is fixed.`,
        bodyKm: `${message} បើក គណនេយ្យ ហើយចុច «កត់ត្រាឥឡូវនេះ» ពេលដោះស្រាយរួច។`,
        link: '/app/accounting',
        entityType: 'accounting_gap',
        entityId: params.entityId,
      });
    }
  } catch {
    // Reporting must never break the sale itself.
  }
}

/** Accounting starts with a company's first journal entry; older sales are not expected in the books. */
async function booksStart(companyId: string) {
  const first = await prisma.journalEntry.findFirst({ where: { companyId }, orderBy: { entryDate: 'asc' }, select: { entryDate: true } });
  return first?.entryDate ?? null;
}

export interface PostingGaps {
  sales: { orderId: string; orderNumber: string; customerName: string; date: string; total: number; currency: string }[];
  payments: { paymentId: string; orderNumber: string; method: string; date: string; amount: number; currency: string }[];
  closedPeriods: string[];
  lastError: string | null;
}

export async function findPostingGaps(companyId: string): Promise<PostingGaps> {
  const empty: PostingGaps = { sales: [], payments: [], closedPeriods: [], lastError: null };
  const start = await booksStart(companyId);
  if (!start) return empty;
  const setting = await prisma.accountingSetting.findUnique({ where: { companyId }, select: { autoPostSales: true, autoPostPayments: true } });

  const [orders, payments] = await Promise.all([
    setting && !setting.autoPostSales
      ? Promise.resolve([])
      : prisma.salesOrder.findMany({
          where: { companyId, invoiceDocumentId: { not: null }, status: { notIn: ['CANCELLED', 'REFUNDED'] }, grandTotal: { gt: 0 }, orderDate: { gte: start } },
          select: { id: true, orderNumber: true, customerName: true, orderDate: true, grandTotal: true, currency: true },
          orderBy: { orderDate: 'asc' },
          take: 2000,
        }),
    setting && !setting.autoPostPayments
      ? Promise.resolve([])
      : prisma.commercePayment.findMany({
          where: { companyId, amount: { gt: 0 }, status: { notIn: ['REFUNDED', 'CREDIT_NOTE'] }, receiptDocumentId: { not: null }, createdAt: { gte: start } },
          select: { id: true, method: true, amount: true, currency: true, createdAt: true, order: { select: { orderNumber: true, status: true } } },
          orderBy: { createdAt: 'asc' },
          take: 2000,
        }),
  ]);
  const posted = await prisma.journalEntry.findMany({
    where: {
      companyId,
      OR: [
        { sourceType: 'SALES_ORDER', sourceId: { in: orders.map((o) => o.id) } },
        { sourceType: 'COMMERCE_PAYMENT', sourceId: { in: payments.map((p) => p.id) } },
      ],
    },
    select: { sourceId: true },
  });
  const done = new Set(posted.map((p) => p.sourceId));
  const sales = orders
    .filter((o) => !done.has(o.id))
    .map((o) => ({ orderId: o.id, orderNumber: o.orderNumber, customerName: o.customerName, date: o.orderDate.toISOString().slice(0, 10), total: o.grandTotal, currency: o.currency }));
  const pays = payments
    .filter((p) => !done.has(p.id) && !['CANCELLED', 'REFUNDED'].includes(p.order?.status ?? ''))
    .map((p) => ({ paymentId: p.id, orderNumber: p.order?.orderNumber ?? '—', method: p.method, date: p.createdAt.toISOString().slice(0, 10), amount: p.amount, currency: p.currency }));

  // Payments recorded on the invoice paper only (older "Record payment" on Sales Invoices): the sale order — and so
  // the A/R list and the books — never got them. Listed as payments; "Record them now" moves them onto the order.
  for (const d of await unsyncedInvoicePayments(companyId)) {
    pays.push({ paymentId: `doc:${d.documentId}`, orderNumber: `${d.orderNumber} (${d.documentNumber})`, method: d.method, date: d.date, amount: d.amount, currency: d.currency });
  }

  const months = [...new Set([...sales.map((s) => s.date.slice(0, 7)), ...pays.map((p) => p.date.slice(0, 7))])];
  const closed = months.length
    ? await prisma.accountingPeriod.findMany({ where: { companyId, periodKey: { in: months }, status: { in: ['CLOSED', 'LOCKED'] } }, select: { periodKey: true }, orderBy: { periodKey: 'asc' } })
    : [];
  const last = sales.length || pays.length
    ? await prisma.accountingAuditEvent.findFirst({ where: { companyId, action: 'AUTO_POST_FAILED' }, orderBy: { createdAt: 'desc' }, select: { details: true } })
    : null;
  return {
    sales,
    payments: pays,
    closedPeriods: closed.map((c) => c.periodKey),
    lastError: (last?.details as { error?: string } | null)?.error ?? null,
  };
}

interface InvoicePaperPayment {
  documentId: string;
  documentNumber: string;
  orderId: string;
  orderNumber: string;
  amount: number;
  method: string;
  methodLabel: string | null;
  reference: string | null;
  currency: string;
  date: string;
  paidAt: Date;
  receiptId: string | null;
}

/** Invoices whose paper says more was paid than their sale order knows about. */
async function unsyncedInvoicePayments(companyId: string): Promise<InvoicePaperPayment[]> {
  const rows = await prisma.$queryRaw<
    { doc_id: string; doc_no: string; order_id: string; order_no: string; diff: number; method: string | null; ref: string | null; currency: string; paid_at: Date; receipt_id: string | null }[]
  >`
    SELECT d.id AS doc_id, d.document_number AS doc_no, o.id AS order_id, o.order_number AS order_no,
           ROUND((LEAST(d.paid_amount, o.grand_total) - o.paid_amount)::numeric, 2)::float8 AS diff,
           d.payment_method AS method, d.payment_reference AS ref, o.currency,
           COALESCE(r.issued_at, r.created_at, d.updated_at) AS paid_at, r.id AS receipt_id
      FROM app.sales_orders o
      JOIN app.generated_documents d ON d.id = o.invoice_document_id
      LEFT JOIN LATERAL (
        SELECT g.id, g.issued_at, g.created_at FROM app.generated_documents g
         WHERE g.company_id = o.company_id AND g.source_type = 'INVOICE_PAYMENT' AND g.source_id = d.id::text
         ORDER BY g.created_at DESC LIMIT 1
      ) r ON TRUE
     WHERE o.company_id = ${companyId}::uuid
       AND o.status NOT IN ('CANCELLED', 'REFUNDED')
       AND d.status <> 'VOIDED'
       AND LEAST(d.paid_amount, o.grand_total) > o.paid_amount + 0.004
     ORDER BY paid_at ASC
     LIMIT 500`;
  return rows.map((r) => ({
    documentId: r.doc_id,
    documentNumber: r.doc_no,
    orderId: r.order_id,
    orderNumber: r.order_no,
    amount: Number(r.diff),
    method: paymentMethodFromLabel(r.method),
    methodLabel: r.method,
    reference: r.ref,
    currency: r.currency,
    date: new Date(r.paid_at.getTime() + PP_OFFSET).toISOString().slice(0, 10),
    paidAt: r.paid_at,
    receiptId: r.receipt_id,
  }));
}

/** Records an invoice-paper payment on its sale order (no second receipt: the one already printed is linked). */
async function syncInvoicePayment(companyId: string, d: InvoicePaperPayment, actor: { id: string; name: string }): Promise<string> {
  const ledgerAccountCode = await moneyAccountFor(companyId, d.method, null);
  const key = `doc-sync:${d.documentId}:${Math.round(d.amount * 100)}`;
  const dup = await prisma.commercePayment.findFirst({ where: { companyId, idempotencyKey: key }, select: { id: true } });
  if (dup) return dup.id;
  return prisma.$transaction(async (tx) => {
    const payment = await tx.commercePayment.create({
      data: {
        companyId,
        orderId: d.orderId,
        amount: d.amount,
        currency: d.currency,
        method: d.method,
        reference: d.reference || d.documentNumber,
        ledgerAccountCode,
        status: 'VERIFIED',
        recordedById: actor.id,
        recordedByName: actor.name,
        notes: `Paid on invoice ${d.documentNumber}${d.methodLabel ? ` (${d.methodLabel})` : ''}; moved onto the order`,
        idempotencyKey: key,
        receiptDocumentId: d.receiptId,
        createdAt: d.paidAt,
      },
    });
    const order = await tx.salesOrder.update({ where: { id: d.orderId }, data: { paidAmount: { increment: d.amount } }, select: { paidAmount: true, grandTotal: true } });
    const paid = Number(order.paidAmount.toFixed(2));
    await tx.salesOrder.update({ where: { id: d.orderId }, data: { paidAmount: paid, paymentStatus: paid + 0.01 >= order.grandTotal ? 'PAID' : 'PARTIAL' } });
    return payment.id;
  });
}

export async function postMissingEntries(companyId: string, actor: { id: string; name: string }) {
  const gaps = await findPostingGaps(companyId);
  let sales = 0;
  let payments = 0;
  const failed: string[] = [];
  for (const s of gaps.sales) {
    try {
      if (await postSalesOrderInvoiceToLedger(companyId, s.orderId, actor.id, actor.name)) sales++;
    } catch (e) {
      failed.push(`${s.orderNumber}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  // Invoice-paper payments: create the order payment (dated when the money came in), then post it like any other.
  const docGaps = gaps.payments.filter((p) => p.paymentId.startsWith('doc:'));
  const synced: string[] = [];
  if (docGaps.length) {
    for (const d of await unsyncedInvoicePayments(companyId)) {
      try {
        synced.push(await syncInvoicePayment(companyId, d, actor));
      } catch (e) {
        failed.push(`${d.documentNumber}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }
  const paymentIds = [...gaps.payments.filter((p) => !p.paymentId.startsWith('doc:')).map((p) => p.paymentId), ...synced];
  if (paymentIds.length) {
    const rows = await prisma.commercePayment.findMany({
      where: { companyId, id: { in: paymentIds } },
      select: { id: true, amount: true, method: true, reference: true, ledgerAccountCode: true, createdAt: true, order: { select: { id: true, orderNumber: true, customerName: true, currency: true } } },
      orderBy: { createdAt: 'asc' },
    });
    for (const p of rows) {
      if (!p.order) continue;
      try {
        // Dated when the money came in, not today.
        if (await postCommercePaymentToLedger(companyId, p.order, { id: p.id, amount: p.amount, method: p.method, reference: p.reference, paidAt: p.createdAt, ledgerAccountCode: p.ledgerAccountCode }, actor.id, actor.name)) payments++;
      } catch (e) {
        failed.push(`${p.order.orderNumber} payment: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }
  await prisma.accountingAuditEvent.create({
    data: {
      companyId,
      action: 'MISSING_ENTRIES_POSTED',
      entityType: 'accounting_gap',
      entityId: companyId,
      actorId: actor.id,
      actorName: actor.name,
      details: { sales, payments, failed: failed.slice(0, 20) } as P.InputJsonValue,
    },
  });
  return { sales, payments, failed };
}
