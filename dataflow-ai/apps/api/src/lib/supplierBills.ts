import type { Prisma as P, SupplierBill } from '@dataflow/database';
import { prisma, HttpError, notFound } from './core';
import { getTaxMode } from './taxMode';
import { nextDocumentNumber } from './documentStudioEngine';
import { ensureWorkspaceAccountingSetup, postJournalEntry } from './accountingEngine';
import { moneyAccountFor } from './moneyAccounts';

/** Supplier bills and expenses: one place for create → approve (post to the books) → pay, used by the web and the phone. */

export type Actor = { id: string; name: string };
export type BillCategory = 'EXPENSE' | 'INVENTORY' | 'UTILITY' | 'RENT' | 'SERVICE';
export type BillPayMethod = 'BANK_TRANSFER' | 'CASH' | 'KHQR';

const r2 = (n: number) => Math.round(n * 100) / 100;

export function billJson<T extends SupplierBill>(b: T) {
  return {
    ...b,
    subtotal: Number(b.subtotal),
    taxAmount: Number(b.taxAmount),
    totalAmount: Number(b.totalAmount),
    paidAmount: Number(b.paidAmount),
    balance: r2(Number(b.totalAmount) - Number(b.paidAmount)),
  };
}

/** The usual expense account for a category, when the person did not pick one. */
export async function defaultExpenseAccountId(companyId: string, category: BillCategory | string): Promise<string> {
  await ensureWorkspaceAccountingSetup(companyId);
  const code = category === 'RENT' || category === 'UTILITY' ? '6200' : category === 'INVENTORY' ? '5100' : '6400';
  const acc =
    (await prisma.chartOfAccount.findFirst({ where: { companyId, code, isActive: true }, select: { id: true } })) ??
    (await prisma.chartOfAccount.findFirst({ where: { companyId, accountType: 'EXPENSE', isActive: true }, orderBy: { code: 'asc' }, select: { id: true } }));
  if (!acc) throw new HttpError(409, 'No expense account in the chart of accounts.');
  return acc.id;
}

export async function createSupplierBill(
  companyId: string,
  actor: Actor,
  input: {
    supplierName: string;
    supplierPhone?: string | null;
    billDate?: string | null;
    dueDate?: string | null;
    category: BillCategory;
    expenseAccountId?: string | null;
    subtotal: number;
    taxAmount: number;
    notes?: string | null;
    receiptUrl?: string | null;
    receiptRead?: P.InputJsonValue | null;
    approve: boolean;
  },
) {
  await ensureWorkspaceAccountingSetup(companyId);
  const expenseAccountId = input.expenseAccountId || (await defaultExpenseAccountId(companyId, input.category));
  const account = await prisma.chartOfAccount.findFirst({ where: { id: expenseAccountId, companyId }, select: { id: true } });
  if (!account) throw new HttpError(422, 'Pick an expense account of this company.');

  const billNumber = await nextDocumentNumber(companyId, 'SUPPLIER_BILL', 'BILL');
  const bill = await prisma.supplierBill.create({
    data: {
      companyId,
      billNumber,
      supplierName: input.supplierName,
      supplierPhone: input.supplierPhone ?? null,
      billDate: input.billDate ? new Date(input.billDate) : new Date(),
      dueDate: input.dueDate ? new Date(input.dueDate) : null,
      category: input.category,
      expenseAccountId,
      subtotal: input.subtotal,
      taxAmount: input.taxAmount,
      totalAmount: r2(input.subtotal + input.taxAmount),
      status: 'DRAFT',
      notes: input.notes ?? null,
      receiptUrl: input.receiptUrl ?? null,
      receiptRead: input.receiptRead ?? undefined,
      createdById: actor.id,
      createdByName: actor.name,
    },
  });
  return input.approve ? approveSupplierBill(companyId, bill.id, actor) : prisma.supplierBill.findUniqueOrThrow({ where: { id: bill.id }, include: { expenseAccount: true } });
}

/** DRAFT → APPROVED: posts expense (+ input VAT) against Accounts Payable. Safe to call twice. */
export async function approveSupplierBill(companyId: string, billId: string, actor: Actor) {
  const bill = await prisma.supplierBill.findFirst({ where: { id: billId, companyId } });
  if (!bill) throw notFound('Supplier bill');
  if (bill.status !== 'DRAFT') throw new HttpError(409, `This bill is already ${bill.status.toLowerCase()}.`);
  const claimed = await prisma.supplierBill.updateMany({
    where: { id: bill.id, companyId, status: 'DRAFT' },
    data: { status: 'APPROVED', approvedByName: actor.name, approvedAt: new Date() },
  });
  if (claimed.count === 0) throw new HttpError(409, 'This bill was just decided by someone else.');

  const lineAware = await prisma.supplierBillLine.count({
    where: { billId: bill.id, OR: [{ goodsReceiptLineId: { not: null } }, { accountCode: { not: null } }, { productId: { not: null } }, { poLineId: { not: null } }] },
  });
  if (lineAware > 0 || bill.purchaseOrderId || bill.goodsReceiptId) {
    try {
      const { postProcurementBillJournal } = await import('./procurementExecutionService');
      await postProcurementBillJournal(companyId, bill.id, actor);
    } catch (err) {
      await prisma.supplierBill.update({ where: { id: bill.id }, data: { status: 'DRAFT', approvedByName: null, approvedAt: null } });
      throw err;
    }
    return prisma.supplierBill.findUniqueOrThrow({ where: { id: bill.id }, include: { expenseAccount: true } });
  }

  const noVat = (await getTaxMode(companyId)) === 'NO_VAT';
  // Not VAT-registered: VAT on the bill cannot be claimed back, so it is part of the expense
  const subtotal = noVat ? Number(bill.subtotal) + Number(bill.taxAmount) : Number(bill.subtotal);
  const taxAmount = noVat ? 0 : Number(bill.taxAmount);
  const totalAmount = Number(bill.totalAmount);
  const lines: { accountId?: string; accountCode?: string; debit: number; credit: number; description: string; partnerType?: string; partnerName?: string }[] = [
    { accountId: bill.expenseAccountId, debit: subtotal, credit: 0, description: `${bill.billNumber} — ${bill.supplierName}`, partnerType: 'SUPPLIER', partnerName: bill.supplierName },
  ];
  if (taxAmount > 0) {
    lines.push({ accountCode: '1400', debit: taxAmount, credit: 0, description: `Input VAT — ${bill.billNumber}`, partnerType: 'SUPPLIER', partnerName: bill.supplierName });
  }
  lines.push({ accountCode: '2100', debit: 0, credit: totalAmount, description: `Accounts Payable — ${bill.supplierName}`, partnerType: 'SUPPLIER', partnerName: bill.supplierName });

  try {
    const je = await postJournalEntry({
      companyId,
      journalCode: 'PJ',
      entryDate: bill.billDate,
      description: `Supplier Bill ${bill.billNumber} — ${bill.supplierName}`,
      reference: bill.billNumber,
      sourceType: 'SUPPLIER_BILL',
      sourceId: bill.id,
      idempotencyKey: `acct:bill:${bill.id}`,
      actorId: actor.id,
      actorName: actor.name,
      lines,
    });
    await prisma.supplierBill.update({ where: { id: bill.id }, data: { journalEntryId: je.id } });
  } catch (err) {
    // The books refused (closed period, …): leave the bill waiting so it can be approved again later.
    await prisma.supplierBill.update({ where: { id: bill.id }, data: { status: 'DRAFT', approvedByName: null, approvedAt: null } });
    throw err;
  }

  await import('./integrationEngine')
    .then(({ emitIntegrationEvent }) =>
      emitIntegrationEvent({
        companyId,
        eventType: 'SUPPLIER_BILL_APPROVED',
        idempotencyKey: `evt:sup-bill:${bill.id}`,
        sourceModule: 'ACCOUNTING',
        sourceEntityType: 'supplier_bill',
        sourceEntityId: bill.id,
        targetModule: 'ANALYTICS',
        payload: { billNumber: bill.billNumber, supplierName: bill.supplierName, totalAmountUsd: totalAmount },
      }),
    )
    .catch(() => {});

  return prisma.supplierBill.findUniqueOrThrow({ where: { id: bill.id }, include: { expenseAccount: true } });
}

/** A waiting (DRAFT) bill that should not be paid: nothing was posted, so it is simply voided. */
export async function rejectSupplierBill(companyId: string, billId: string, actor: Actor, reason?: string | null) {
  const bill = await prisma.supplierBill.findFirst({ where: { id: billId, companyId } });
  if (!bill) throw notFound('Supplier bill');
  if (bill.status !== 'DRAFT') throw new HttpError(409, 'Only a bill waiting for approval can be rejected.');
  const note = `Rejected by ${actor.name}${reason ? `: ${reason}` : ''}`;
  const { releaseBilledQuantities } = await import('./procurementExecutionService');
  await releaseBilledQuantities(companyId, bill.id);
  return prisma.supplierBill.update({
    where: { id: bill.id },
    data: { status: 'VOIDED', notes: bill.notes ? `${bill.notes}\n${note}` : note },
  });
}

export async function paySupplierBill(
  companyId: string,
  billId: string,
  actor: Actor,
  input: { amount?: number | null; method: BillPayMethod; reference?: string | null; ledgerAccountCode?: string | null; paymentDate?: string | null },
) {
  const bill = await prisma.supplierBill.findFirst({ where: { id: billId, companyId } });
  if (!bill) throw notFound('Supplier bill');
  if (bill.status === 'DRAFT') throw new HttpError(409, 'Approve the bill before paying it.');
  if (bill.status === 'VOIDED' || bill.status === 'PAID') throw new HttpError(409, `Bill is already ${bill.status}`);

  const remaining = r2(Number(bill.totalAmount) - Number(bill.paidAmount));
  const payAmt = Math.min(remaining, r2(input.amount ?? remaining));
  if (payAmt <= 0) throw new HttpError(422, 'Bill has no remaining balance');

  const isCash = input.method === 'CASH';
  const moneyCode = (await moneyAccountFor(companyId, input.method, input.ledgerAccountCode)) ?? (isCash ? '1010' : '1020');
  const je = await postJournalEntry({
    companyId,
    journalCode: isCash ? 'CSH' : 'BNK',
    entryDate: input.paymentDate ? new Date(`${input.paymentDate}T00:00:00.000Z`) : new Date(),
    idempotencyKey: `acct:bill-pay:${bill.id}:${Math.round(Number(bill.paidAmount) * 100)}:${Math.round(payAmt * 100)}`,
    description: `Supplier Payment (${input.method}) — ${bill.billNumber} (${bill.supplierName})`,
    reference: input.reference ?? bill.billNumber,
    sourceType: 'SUPPLIER_PAYMENT',
    sourceId: bill.id,
    actorId: actor.id,
    actorName: actor.name,
    lines: [
      { accountCode: '2100', debit: payAmt, credit: 0, description: `AP Settlement — ${bill.supplierName}`, partnerType: 'SUPPLIER', partnerName: bill.supplierName },
      { accountCode: moneyCode, debit: 0, credit: payAmt, description: `${input.method} Outflow — ${bill.billNumber}`, partnerType: 'SUPPLIER', partnerName: bill.supplierName },
    ],
  });

  const newPaid = r2(Number(bill.paidAmount) + payAmt);
  // Only moves on from the paid amount this payment was based on, so two clicks cannot pay twice
  const moved = await prisma.supplierBill.updateMany({
    where: { id: bill.id, paidAmount: bill.paidAmount },
    data: { paidAmount: newPaid, status: newPaid >= Number(bill.totalAmount) - 0.005 ? 'PAID' : 'PARTIAL' },
  });
  if (moved.count === 0) throw new HttpError(409, 'This bill was just paid by someone else.');
  const updated = await prisma.supplierBill.findUniqueOrThrow({ where: { id: bill.id } });

  await import('./integrationEngine')
    .then(({ emitIntegrationEvent }) =>
      emitIntegrationEvent({
        companyId,
        eventType: 'SUPPLIER_PAYMENT_CONFIRMED',
        idempotencyKey: `evt:sup-pay:${je.id}`,
        sourceModule: 'ACCOUNTING',
        sourceEntityType: 'supplier_bill',
        sourceEntityId: bill.id,
        targetModule: 'ANALYTICS',
        payload: { billNumber: bill.billNumber, supplierName: bill.supplierName, paidAmountUsd: payAmt, method: input.method },
      }),
    )
    .catch(() => {});

  return { bill: updated, journalEntryId: je.id, paid: payAmt };
}
