import { createHash, randomUUID } from 'node:crypto';
import { thinkingOff, withoutThinking } from './ollamaText';
import type { Prisma } from '@dataflow/database';
import { prisma, HttpError } from './core';
import { config } from '../config';
import { nextDocumentNumber } from './documentStudioEngine';
import { ensureWorkspaceAccountingSetup, postJournalEntry } from './accountingEngine';
import { getTaxMode } from './taxMode';
import { getAccountMap } from './accountMap';
import { moneyAccountFor } from './moneyAccounts';
import { postInventoryMovementTx } from './commerceEngine';
import { accountsFor, productLedgerAccounts } from './productAccounts';
import { getProcurementSettings, needsProcurementApproval, type ProcurementActor } from './procurementService';

const r2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown) => (v == null ? 0 : Number(v));

/**
 * The ledger accounts vendor work posts to, on the standard chart (1010 cash, 1020 bank, 1300 stock, 1400 input VAT,
 * 1500 prepaid / vendor advances, 1600 equipment, 2100 payables, 6400 expenses) plus 2150 "goods received, not yet
 * billed". A company that maps a standard code to its own account (Settings → account map) posts to its own account.
 */
async function ensureProcurementGlAccounts(companyId: string) {
  await ensureWorkspaceAccountingSetup(companyId);
  const map = await getAccountMap(companyId);
  const ensure = async (code: string, name: string, type: string, normalBalance: string, subType?: string) => {
    const own = map[code] ? await prisma.chartOfAccount.findFirst({ where: { companyId, code: map[code] } }) : null;
    if (own) return own;
    const existing = await prisma.chartOfAccount.findFirst({ where: { companyId, code } });
    if (existing) return existing;
    return prisma.chartOfAccount.create({
      data: { companyId, code, name, accountType: type, normalBalance, isSystem: true, isActive: true, ...(subType ? { subType } : {}) },
    });
  };
  const [cash, bank, inventory, inputVat, prepayments, fixedAssets, ap, grni, expense] = await Promise.all([
    ensure('1010', 'Cash on Hand', 'ASSET', 'DEBIT', 'CASH'),
    ensure('1020', 'Bank Account', 'ASSET', 'DEBIT', 'BANK'),
    ensure('1300', 'Merchandise Inventory', 'ASSET', 'DEBIT'),
    ensure('1400', 'Input VAT Receivable', 'ASSET', 'DEBIT'),
    ensure('1500', 'Prepaid Expenses & Vendor Advances', 'ASSET', 'DEBIT'),
    ensure('1600', 'Property & Equipment', 'ASSET', 'DEBIT'),
    ensure('2100', 'Accounts Payable', 'LIABILITY', 'CREDIT'),
    ensure('2150', 'Goods Received Not Billed', 'LIABILITY', 'CREDIT'),
    ensure('6400', 'Office & General Expenses', 'EXPENSE', 'DEBIT'),
  ]);
  return { cash, bank, inventory, inputVat, prepayments, fixedAssets, ap, grni, expense };
}

function billFingerprint(companyId: string, vendorKey: string, invoiceRef: string | null | undefined, total: number, billDateYmd: string) {
  const norm = `${companyId}|${vendorKey.trim().toLowerCase()}|${(invoiceRef ?? '').trim().toLowerCase()}|${total.toFixed(2)}|${billDateYmd}`;
  return createHash('sha256').update(norm).digest('hex').slice(0, 32);
}

/* ───────────────────────── Purchase Orders (Non-Posting) ───────────────────────── */

export async function listPurchaseOrders(companyId: string, status?: string, vendorId?: string) {
  const rows = await prisma.purchaseOrder.findMany({
    where: { companyId, ...(status ? { status } : {}), ...(vendorId ? { vendorId } : {}) },
    include: { lines: true },
    orderBy: { orderDate: 'desc' },
    take: 150,
  });
  return rows.map((p) => ({
    ...p,
    subtotal: num(p.subtotal),
    taxAmount: num(p.taxAmount),
    deliveryFee: num(p.deliveryFee),
    totalAmount: num(p.totalAmount),
    lines: p.lines.map((l) => ({ ...l, unitPrice: num(l.unitPrice), lineTotal: num(l.lineTotal) })),
  }));
}

export async function createPurchaseOrder(
  companyId: string,
  input: {
    vendorId?: string | null;
    vendorName: string;
    warehouseId?: string | null;
    purchaseType?: string;
    purchaseRequestId?: string | null;
    rfqId?: string | null;
    expectedDate?: string | null;
    taxRatePct?: number;
    deliveryFee?: number;
    notes?: string | null;
    status?: string;
    items: { productId?: string | null; sku?: string | null; description: string; unit?: string; orderedQty: number; unitPrice: number }[];
  },
  actor: ProcurementActor,
) {
  const taxMode = await getTaxMode(companyId);
  const taxRatePct = taxMode === 'NO_VAT' ? 0 : Math.max(0, input.taxRatePct ?? 0);
  const poNumber = await nextDocumentNumber(companyId, 'PO', 'PO');
  const wh = input.warehouseId
    ? await prisma.warehouse.findFirst({ where: { companyId, id: input.warehouseId }, select: { id: true, name: true } })
    : null;
  const subtotal = r2(input.items.reduce((s, i) => s + i.orderedQty * i.unitPrice, 0));
  const taxAmount = r2((subtotal * taxRatePct) / 100);
  const deliveryFee = r2(input.deliveryFee ?? 0);
  const totalAmount = r2(subtotal + taxAmount + deliveryFee);

  const check = await needsProcurementApproval(companyId, totalAmount, input.purchaseType ?? 'INVENTORY');
  const initialStatus = input.status ?? (check.required && !actor.isManager ? 'PENDING_APPROVAL' : 'APPROVED');

  const created = await prisma.purchaseOrder.create({
    data: {
      companyId,
      poNumber,
      vendorId: input.vendorId || null,
      vendorName: input.vendorName.trim(),
      warehouseId: wh?.id ?? null,
      warehouseName: wh?.name ?? 'Main Warehouse',
      purchaseType: input.purchaseType ?? 'INVENTORY',
      purchaseRequestId: input.purchaseRequestId || null,
      rfqId: input.rfqId || null,
      expectedDate: input.expectedDate ? new Date(`${input.expectedDate}T00:00:00.000Z`) : null,
      subtotal,
      taxRatePct,
      taxAmount,
      deliveryFee,
      totalAmount,
      status: initialStatus,
      notes: input.notes?.trim() || null,
      createdById: actor.id,
      createdByName: actor.name,
      approvedById: initialStatus === 'APPROVED' ? actor.id : null,
      approvedByName: initialStatus === 'APPROVED' ? actor.name : null,
      approvedAt: initialStatus === 'APPROVED' ? new Date() : null,
      lines: {
        create: input.items.map((i) => ({
          productId: i.productId || null,
          sku: i.sku?.trim() || null,
          description: i.description.trim(),
          unit: i.unit?.trim() || 'pcs',
          orderedQty: i.orderedQty,
          unitPrice: i.unitPrice,
          lineTotal: r2(i.orderedQty * i.unitPrice),
        })),
      },
    },
    include: { lines: true },
  });

  if (input.purchaseRequestId) {
    await prisma.purchaseRequest.updateMany({
      where: { companyId, id: input.purchaseRequestId },
      data: { status: 'CONVERTED', purchaseOrderId: created.id },
    });
  }

  return {
    ...created,
    subtotal: num(created.subtotal),
    taxAmount: num(created.taxAmount),
    deliveryFee: num(created.deliveryFee),
    totalAmount: num(created.totalAmount),
    lines: created.lines.map((l) => ({ ...l, unitPrice: num(l.unitPrice), lineTotal: num(l.lineTotal) })),
  };
}

export async function updatePurchaseOrderStatus(companyId: string, poId: string, toStatus: string, actor: ProcurementActor) {
  const po = await prisma.purchaseOrder.findFirst({ where: { companyId, id: poId }, include: { lines: true } });
  if (!po) throw new HttpError(404, 'Purchase order not found');
  if (toStatus === 'APPROVED') {
    if (!actor.isManager) throw new HttpError(403, 'Manager permission required to approve purchase orders');
    const settings = await getProcurementSettings(companyId);
    if (settings.blockSelfApproval && po.createdById === actor.id && po.status === 'PENDING_APPROVAL') {
      throw new HttpError(403, 'Segregation of duties: you cannot approve your own purchase order');
    }
  }
  const updated = await prisma.purchaseOrder.update({
    where: { id: poId },
    data: {
      status: toStatus,
      ...(toStatus === 'APPROVED' ? { approvedById: actor.id, approvedByName: actor.name, approvedAt: new Date() } : {}),
      ...(toStatus === 'SENT' ? { sentAt: new Date() } : {}),
    },
    include: { lines: true },
  });
  return {
    ...updated,
    subtotal: num(updated.subtotal),
    taxAmount: num(updated.taxAmount),
    deliveryFee: num(updated.deliveryFee),
    totalAmount: num(updated.totalAmount),
    lines: updated.lines.map((l) => ({ ...l, unitPrice: num(l.unitPrice), lineTotal: num(l.lineTotal) })),
  };
}

export async function convertRequestToPo(companyId: string, requestId: string, actor: ProcurementActor, vendorId?: string | null) {
  const pr = await prisma.purchaseRequest.findFirst({ where: { companyId, id: requestId }, include: { lines: true } });
  if (!pr) throw new HttpError(404, 'Purchase request not found');
  if (pr.status !== 'APPROVED') throw new HttpError(409, 'Only approved purchase requests can be converted to a PO');
  const vid = vendorId ?? pr.vendorId;
  const vendor = vid ? await prisma.vendor.findFirst({ where: { companyId, id: vid } }) : null;
  return createPurchaseOrder(
    companyId,
    {
      vendorId: vendor?.id ?? null,
      vendorName: vendor?.companyName ?? pr.vendorName ?? 'General Supplier',
      warehouseId: pr.warehouseId,
      purchaseType: pr.purchaseType,
      purchaseRequestId: pr.id,
      expectedDate: pr.neededBy ? pr.neededBy.toISOString().slice(0, 10) : null,
      notes: pr.notes,
      items: pr.lines.map((l) => ({
        productId: l.productId,
        sku: l.sku,
        description: l.description,
        unit: l.unit,
        orderedQty: l.quantity,
        unitPrice: num(l.estimatedPrice),
      })),
    },
    actor,
  );
}

export async function awardQuoteToPo(companyId: string, rfqId: string, quoteId: string, actor: ProcurementActor) {
  const rfq = await prisma.vendorRfq.findFirst({ where: { companyId, id: rfqId }, include: { quotes: { include: { lines: true } } } });
  if (!rfq) throw new HttpError(404, 'RFQ not found');
  const quote = rfq.quotes.find((q) => q.id === quoteId);
  if (!quote) throw new HttpError(404, 'Vendor quote not found');

  const po = await createPurchaseOrder(
    companyId,
    {
      vendorId: quote.vendorId,
      vendorName: quote.vendorName,
      rfqId: rfq.id,
      purchaseRequestId: rfq.purchaseRequestId,
      deliveryFee: num(quote.deliveryFee),
      notes: `Awarded from ${rfq.rfqNumber}`,
      items: quote.lines.map((l) => ({
        productId: l.productId,
        description: l.description,
        orderedQty: l.quantity,
        unitPrice: num(l.unitPrice),
      })),
    },
    actor,
  );

  await prisma.$transaction([
    prisma.vendorQuote.updateMany({ where: { rfqId }, data: { selected: false } }),
    prisma.vendorQuote.update({ where: { id: quoteId }, data: { selected: true } }),
    prisma.vendorRfq.update({ where: { id: rfqId }, data: { status: 'AWARDED', winningQuoteId: quoteId, purchaseOrderId: po.id } }),
  ]);

  return po;
}

/* ───────────────────────── Goods Receipts (Linked to PO + GRNI Posting) ───────────────────────── */

export async function listGoodsReceipts(companyId: string) {
  return prisma.goodsReceipt.findMany({
    where: { companyId },
    include: { lines: true },
    orderBy: { createdAt: 'desc' },
    take: 120,
  });
}

export async function receiveGoodsAgainstPo(
  companyId: string,
  input: {
    purchaseOrderId?: string | null;
    vendorId?: string | null;
    supplierName?: string | null;
    warehouseId?: string | null;
    notes?: string | null;
    idempotencyKey?: string | null;
    postGrni?: boolean;
    lines: {
      poLineId?: string | null;
      productId: string;
      quantity: number;
      rejectedQty?: number;
      rejectReason?: string | null;
      unitCost?: number | null;
      batchNumber?: string | null;
      serialNumber?: string | null;
      expiryDate?: string | null;
    }[];
  },
  actor: ProcurementActor,
) {
  const idemKey = input.idempotencyKey?.trim() || `grn:${randomUUID()}`;
  const existing = await prisma.goodsReceipt.findFirst({ where: { companyId, idempotencyKey: idemKey }, include: { lines: true } });
  if (existing) return existing;

  const po = input.purchaseOrderId
    ? await prisma.purchaseOrder.findFirst({ where: { companyId, id: input.purchaseOrderId }, include: { lines: true } })
    : null;

  const wh = input.warehouseId
    ? await prisma.warehouse.findFirst({ where: { companyId, id: input.warehouseId } })
    : po?.warehouseId
      ? await prisma.warehouse.findFirst({ where: { companyId, id: po.warehouseId } })
      : (await prisma.warehouse.findFirst({ where: { companyId, isActive: true, type: 'MAIN' }, orderBy: { createdAt: 'asc' } })) ??
        (await prisma.warehouse.findFirst({ where: { companyId, isActive: true, type: { not: 'TRANSIT' } }, orderBy: { createdAt: 'asc' } }));
  if (wh && (!wh.isActive || wh.type === 'TRANSIT')) throw new HttpError(422, `Warehouse "${wh.name}" cannot receive goods.`);

  const prodIds = [...new Set(input.lines.map((l) => l.productId))];
  const prods = await prisma.product.findMany({
    where: { companyId, id: { in: prodIds } },
    select: { id: true, sku: true, barcode: true, name: true, purchaseCost: true },
  });
  const prodMap = new Map(prods.map((p) => [p.id, p]));

  const receiptNumber = await nextDocumentNumber(companyId, 'GRN', 'GRN');
  const hasRejects = input.lines.some((l) => (l.rejectedQty ?? 0) > 0);
  const allRejected = input.lines.every((l) => l.quantity <= 0 && (l.rejectedQty ?? 0) > 0);
  const inspectionStatus = allRejected ? 'FAILED' : hasRejects ? 'PARTIAL_ISSUE' : 'PASSED';

  const receipt = await prisma.$transaction(async (tx) => {
    const grn = await tx.goodsReceipt.create({
      data: {
        companyId,
        receiptNumber,
        vendorId: input.vendorId ?? po?.vendorId ?? null,
        purchaseOrderId: po?.id ?? null,
        warehouseId: wh?.id ?? null,
        supplierName: input.supplierName ?? po?.vendorName ?? null,
        purchaseOrderRef: po?.poNumber ?? null,
        warehouse: wh?.name ?? 'Main Warehouse',
        status: 'CONFIRMED',
        inspectionStatus,
        notes: input.notes?.trim() || null,
        idempotencyKey: idemKey,
        createdById: actor.id,
        createdByName: actor.name,
        confirmedAt: new Date(),
        lines: {
          create: input.lines.map((l) => {
            const p = prodMap.get(l.productId);
            if (!p) throw new HttpError(404, `Product ${l.productId} not found`);
            return {
              poLineId: l.poLineId || null,
              productId: p.id,
              sku: p.sku,
              barcode: p.barcode,
              productName: p.name,
              quantity: l.quantity,
              rejectedQty: l.rejectedQty ?? 0,
              rejectReason: l.rejectReason?.trim() || null,
              unitCost: l.unitCost ?? p.purchaseCost ?? 0,
              batchNumber: l.batchNumber?.trim() || null,
              serialNumber: l.serialNumber?.trim() || null,
              expiryDate: l.expiryDate ? new Date(`${l.expiryDate}T00:00:00.000Z`) : null,
            };
          }),
        },
      },
      include: { lines: true },
    });

    // Accepted quantities enter stock as RECEIPT movements into the receiving warehouse. The movement ledger
    // drives stock_balances (DB trigger) and weighted-average cost; procurement posts its own GRNI / bill entry,
    // so no inventory GL is posted from the movement.
    for (const l of grn.lines) {
      if (l.quantity <= 0) continue;
      await postInventoryMovementTx(tx, companyId, {
        productId: l.productId,
        movementType: 'RECEIPT',
        quantityDelta: l.quantity,
        unitCost: l.unitCost ?? undefined,
        warehouse: wh?.name ?? undefined,
        reason: `Goods receipt ${grn.receiptNumber}${po ? ` (${po.poNumber})` : ''}`,
        referenceType: 'GOODS_RECEIPT',
        referenceId: grn.id,
        idempotencyKey: `grn-line:${l.id}`,
        actorId: actor.id,
        actorName: actor.name,
      });
      if (l.poLineId) {
        await tx.purchaseOrderLine.update({
          where: { id: l.poLineId },
          data: { receivedQty: { increment: l.quantity } },
        });
      }
    }

    // Update PO receiving status
    if (po) {
      const updatedLines = await tx.purchaseOrderLine.findMany({ where: { poId: po.id } });
      const allFull = updatedLines.every((ul) => ul.receivedQty >= ul.orderedQty);
      const anyRec = updatedLines.some((ul) => ul.receivedQty > 0);
      await tx.purchaseOrder.update({
        where: { id: po.id },
        data: { status: allFull ? 'RECEIVED' : anyRec ? 'PARTIAL_RECEIVED' : po.status },
      });
    }

    return grn;
  });

  // Post GRNI accrual (Dr Inventory / Cr GRNI 2150) when goods arrive before the bill
  const settings = await getProcurementSettings(companyId);
  const shouldPostGrni = input.postGrni ?? settings.enableGrniPosting;
  const totalValue = r2(receipt.lines.reduce((s, l) => s + l.quantity * (l.unitCost ?? 0), 0));
  if (shouldPostGrni && totalValue > 0.009) {
    const acc = await ensureProcurementGlAccounts(companyId);
    const pacc = await productLedgerAccounts(companyId, receipt.lines.map((l) => l.productId));
    const byStock = new Map<string, number>();
    for (const l of receipt.lines) {
      const v = r2(l.quantity * (l.unitCost ?? 0));
      if (v <= 0) continue;
      const code = accountsFor(pacc, l.productId).inventory;
      byStock.set(code, r2((byStock.get(code) ?? 0) + v));
    }
    const je = await postJournalEntry({
      companyId,
      journalCode: 'INV',
      entryDate: receipt.confirmedAt ?? new Date(),
      description: `Goods receipt ${receipt.receiptNumber}${po ? ` (${po.poNumber})` : ''} — GRNI accrual`,
      reference: receipt.receiptNumber,
      sourceType: 'GOODS_RECEIPT',
      sourceId: receipt.id,
      idempotencyKey: `grni:${receipt.id}`,
      actorId: actor.id,
      actorName: actor.name,
      lines: [
        ...[...byStock].map(([accountCode, debit]) => ({ accountCode, debit, credit: 0, description: `Stock received into ${receipt.warehouse}`, partnerType: 'VENDOR', partnerName: receipt.supplierName })),
        { accountId: acc.grni.id, debit: 0, credit: totalValue, description: 'Goods received, bill not yet entered', partnerType: 'VENDOR', partnerName: receipt.supplierName },
      ],
    });
    await prisma.goodsReceipt.update({ where: { id: receipt.id }, data: { grniJournalId: je.id } });
  }

  return receipt;
}

/* ───────────────────────── Three-Way Matching (PO ↔ GRN ↔ Bill) ───────────────────────── */

export async function runThreeWayMatch(companyId: string, billId: string) {
  const bill = await prisma.supplierBill.findFirst({ where: { companyId, id: billId }, include: { lines: true } });
  if (!bill) throw new HttpError(404, 'Vendor bill not found');
  if (!bill.purchaseOrderId) {
    await prisma.supplierBill.update({ where: { id: bill.id }, data: { matchStatus: 'NOT_REQUIRED', disputedAmount: 0 } });
    return null;
  }

  const [settings, po, grns] = await Promise.all([
    getProcurementSettings(companyId),
    prisma.purchaseOrder.findFirst({ where: { companyId, id: bill.purchaseOrderId }, include: { lines: true } }),
    prisma.goodsReceipt.findMany({ where: { companyId, purchaseOrderId: bill.purchaseOrderId }, include: { lines: true } }),
  ]);
  if (!po) return null;

  const exceptions: { code: string; message: string; severity: 'WARNING' | 'HOLD'; amount: number }[] = [];
  let qtyVariance = 0;
  let priceVariance = 0;
  let disputedAmount = 0;

  const poQty = po.lines.reduce((s, l) => s + l.orderedQty, 0);
  const grnQty = grns.reduce((s, g) => s + g.lines.reduce((ls, gl) => ls + gl.quantity, 0), 0);
  const billQty = bill.lines.length ? bill.lines.reduce((s, l) => s + l.quantity, 0) : poQty;

  if (grns.length === 0 && po.purchaseType === 'INVENTORY') {
    exceptions.push({
      code: 'MISSING_RECEIPT',
      message: `No Goods Receipt recorded yet for ${po.poNumber}`,
      severity: 'HOLD',
      amount: num(bill.totalAmount),
    });
    disputedAmount = num(bill.totalAmount);
  } else if (billQty > grnQty) {
    qtyVariance = billQty - grnQty;
    const pct = grnQty > 0 ? (qtyVariance / grnQty) * 100 : 100;
    if (pct > settings.qtyTolerancePct) {
      const estAmt = r2((qtyVariance / Math.max(1, billQty)) * num(bill.subtotal));
      exceptions.push({
        code: 'QTY_MISMATCH',
        message: `Billed ${billQty} units but only ${grnQty} received (+${qtyVariance} over tolerance ${settings.qtyTolerancePct}%)`,
        severity: 'HOLD',
        amount: estAmt,
      });
      disputedAmount = r2(disputedAmount + estAmt);
    }
  }

  const poTotal = num(po.totalAmount);
  const billTotal = num(bill.totalAmount);
  const diff = r2(billTotal - poTotal);
  const pricePct = poTotal > 0 ? (Math.abs(diff) / poTotal) * 100 : 0;
  if (diff > 0.01 && pricePct > settings.priceTolerancePct) {
    priceVariance = diff;
    exceptions.push({
      code: 'PRICE_VARIANCE',
      message: `Bill total $${billTotal.toFixed(2)} exceeds PO $${poTotal.toFixed(2)} by $${diff.toFixed(2)} (${pricePct.toFixed(1)}% > ${settings.priceTolerancePct}% tolerance)`,
      severity: 'HOLD',
      amount: diff,
    });
    disputedAmount = r2(Math.min(billTotal, disputedAmount + diff));
  }

  const status = exceptions.some((e) => e.severity === 'HOLD') ? 'VARIANCE_HOLD' : 'MATCHED';
  const match = await prisma.threeWayMatch.upsert({
    where: { billId: bill.id },
    create: {
      companyId,
      billId: bill.id,
      purchaseOrderId: po.id,
      goodsReceiptId: grns[0]?.id ?? null,
      status,
      qtyVariance,
      priceVariance,
      taxVariance: r2(num(bill.taxAmount) - num(po.taxAmount)),
      disputedAmount,
      exceptions: exceptions as Prisma.InputJsonValue,
    },
    update: {
      purchaseOrderId: po.id,
      goodsReceiptId: grns[0]?.id ?? null,
      status,
      qtyVariance,
      priceVariance,
      taxVariance: r2(num(bill.taxAmount) - num(po.taxAmount)),
      disputedAmount,
      exceptions: exceptions as Prisma.InputJsonValue,
    },
  });

  await prisma.supplierBill.update({
    where: { id: bill.id },
    data: { matchStatus: status, disputedAmount },
  });

  return { ...match, priceVariance: num(match.priceVariance), taxVariance: num(match.taxVariance), disputedAmount: num(match.disputedAmount) };
}

export async function overrideThreeWayMatch(companyId: string, billId: string, actor: ProcurementActor) {
  if (!actor.isManager) throw new HttpError(403, 'Manager permission required to override 3-way match hold');
  await prisma.threeWayMatch.updateMany({
    where: { companyId, billId },
    data: { status: 'APPROVED_OVERRIDE', disputedAmount: 0, reviewedByName: actor.name, reviewedAt: new Date() },
  });
  await prisma.supplierBill.updateMany({
    where: { companyId, id: billId },
    data: { matchStatus: 'OVERRIDDEN', disputedAmount: 0 },
  });
  return { ok: true };
}

/* ───────────────────────── Vendor Bills (Duplicate Guard + GL Posting + AI OCR Draft) ───────────────────────── */

export async function listProcurementBills(companyId: string, status?: string, vendorId?: string) {
  const [bills, matches] = await Promise.all([
    prisma.supplierBill.findMany({
      where: { companyId, ...(status ? { status } : {}), ...(vendorId ? { vendorId } : {}) },
      include: { lines: true, expenseAccount: { select: { code: true, name: true } } },
      orderBy: { billDate: 'desc' },
      take: 150,
    }),
    prisma.threeWayMatch.findMany({ where: { companyId } }),
  ]);
  const matchMap = new Map(matches.map((m) => [m.billId, m]));
  return bills.map((b) => {
    const m = matchMap.get(b.id);
    return {
      ...b,
      subtotal: num(b.subtotal),
      taxAmount: num(b.taxAmount),
      totalAmount: num(b.totalAmount),
      paidAmount: num(b.paidAmount),
      disputedAmount: num(b.disputedAmount),
      balance: r2(Math.max(0, num(b.totalAmount) - num(b.paidAmount))),
      lines: b.lines.map((l) => ({ ...l, unitPrice: num(l.unitPrice), lineTotal: num(l.lineTotal) })),
      match: m
        ? { ...m, priceVariance: num(m.priceVariance), taxVariance: num(m.taxVariance), disputedAmount: num(m.disputedAmount) }
        : null,
    };
  });
}

type BillLineInput = {
  poLineId?: string | null;
  goodsReceiptLineId?: string | null;
  productId?: string | null;
  /** Expense / asset account for this line (chart of accounts code). Item lines use the product's stock account. */
  accountCode?: string | null;
  description: string;
  quantity: number;
  unitPrice: number;
};

/**
 * Ties bill lines to the goods-receipt lines they pay for, so the bill can clear "goods received, not billed" at
 * the cost the goods came in at. A line that names a PO line but no receipt line takes the oldest received,
 * not-yet-billed quantity of that PO line (split over several receipts when needed).
 */
async function linkBillLinesToReceipts(companyId: string, lines: BillLineInput[], goodsReceiptId?: string | null): Promise<BillLineInput[]> {
  const out: BillLineInput[] = [];
  const explicitIds = lines.map((l) => l.goodsReceiptLineId).filter(Boolean) as string[];
  const poLineIds = lines.filter((l) => !l.goodsReceiptLineId && l.poLineId).map((l) => l.poLineId!) as string[];
  const grLines = explicitIds.length || poLineIds.length || goodsReceiptId
    ? await prisma.goodsReceiptLine.findMany({
        where: {
          receipt: { companyId, status: 'CONFIRMED' },
          OR: [
            ...(explicitIds.length ? [{ id: { in: explicitIds } }] : []),
            ...(poLineIds.length ? [{ poLineId: { in: poLineIds } }] : []),
            ...(goodsReceiptId ? [{ receiptId: goodsReceiptId }] : []),
          ],
        },
        include: { receipt: { select: { createdAt: true } } },
      })
    : [];
  grLines.sort((x, y) => x.receipt.createdAt.getTime() - y.receipt.createdAt.getTime());
  const open = new Map(grLines.map((g) => [g.id, Math.max(0, g.quantity - g.billedQty)]));
  for (const l of lines) {
    if (l.goodsReceiptLineId) {
      const g = grLines.find((x) => x.id === l.goodsReceiptLineId);
      if (!g) throw new HttpError(404, 'That received item is not found.');
      const left = open.get(g.id) ?? 0;
      if (l.quantity > left) throw new HttpError(409, `${g.productName}: only ${left} received and not billed yet.`);
      open.set(g.id, left - l.quantity);
      out.push({ ...l, poLineId: l.poLineId ?? g.poLineId, productId: l.productId ?? g.productId });
      continue;
    }
    const candidates = grLines.filter(
      (g) => (l.poLineId ? g.poLineId === l.poLineId : goodsReceiptId ? g.receiptId === goodsReceiptId && !!l.productId && g.productId === l.productId : false),
    );
    let need = l.quantity;
    for (const g of candidates) {
      if (need <= 0) break;
      const left = open.get(g.id) ?? 0;
      if (left <= 0) continue;
      const take = Math.min(left, need);
      open.set(g.id, left - take);
      out.push({ ...l, goodsReceiptLineId: g.id, productId: l.productId ?? g.productId, quantity: take });
      need -= take;
    }
    if (need > 0) out.push({ ...l, goodsReceiptLineId: null, quantity: need });
  }
  return out;
}

export async function createProcurementBill(
  companyId: string,
  input: {
    vendorId?: string | null;
    supplierName: string;
    supplierPhone?: string | null;
    vendorInvoiceRef?: string | null;
    purchaseOrderId?: string | null;
    goodsReceiptId?: string | null;
    purchaseType?: string;
    category?: string;
    billDate?: string | null;
    dueDate?: string | null;
    taxRatePct?: number;
    /** Account for lines that name none (an expense bill's "Account" column). */
    expenseAccountCode?: string | null;
    isRecurring?: boolean;
    recurringFreq?: string | null;
    notes?: string | null;
    receiptUrl?: string | null;
    receiptRead?: Record<string, unknown> | null;
    asDraft?: boolean;
    /** Never wait for approval (used after a receive-and-bill that already took the stock in). */
    forceApprove?: boolean;
    lines: BillLineInput[];
  },
  actor: ProcurementActor,
) {
  if (!input.lines.length) throw new HttpError(422, 'A bill needs at least one line.');
  const taxMode = await getTaxMode(companyId);
  const taxRatePct = taxMode === 'NO_VAT' ? 0 : Math.max(0, input.taxRatePct ?? 0);
  const subtotal = r2(input.lines.reduce((s, l) => s + l.quantity * l.unitPrice, 0));
  const taxAmount = r2((subtotal * taxRatePct) / 100);
  const totalAmount = r2(subtotal + taxAmount);
  const billDateObj = input.billDate ? new Date(`${input.billDate}T00:00:00.000Z`) : new Date();
  const billDateYmd = billDateObj.toISOString().slice(0, 10);
  const vendor = input.vendorId ? await prisma.vendor.findFirst({ where: { companyId, id: input.vendorId } }) : null;
  if (input.vendorId && !vendor) throw new HttpError(404, 'Vendor not found');

  // Duplicate invoice guard (vendor + vendorInvoiceRef + total + date)
  const fp = billFingerprint(companyId, input.vendorId ?? input.supplierName, input.vendorInvoiceRef, totalAmount, billDateYmd);
  if (input.vendorInvoiceRef?.trim()) {
    const dup = await prisma.supplierBill.findFirst({
      where: { companyId, status: { not: 'VOIDED' }, OR: [{ fingerprint: fp }, { vendorInvoiceRef: input.vendorInvoiceRef.trim(), supplierName: { equals: input.supplierName.trim(), mode: 'insensitive' } }] },
      select: { billNumber: true },
    });
    if (dup) {
      throw new HttpError(409, `Duplicate invoice detected: matches existing bill ${dup.billNumber} (${input.vendorInvoiceRef}).`);
    }
  }

  const acc = await ensureProcurementGlAccounts(companyId);
  const purchaseType = input.purchaseType ?? 'EXPENSE';
  const chosenCode = input.expenseAccountCode?.trim() || (purchaseType === 'EXPENSE' || purchaseType === 'SERVICE' ? vendor?.defaultExpenseAccountCode : null) || null;
  const chosenAccount = chosenCode ? await billAccount(companyId, chosenCode) : null;
  const debitAccount =
    chosenAccount ?? (purchaseType === 'INVENTORY' ? acc.inventory : purchaseType === 'FIXED_ASSET' ? acc.fixedAssets : acc.expense);
  for (const l of input.lines) if (l.accountCode) await billAccount(companyId, l.accountCode);

  const lines = await linkBillLinesToReceipts(companyId, input.lines, input.goodsReceiptId);
  const terms = vendor?.paymentTermsDays ?? 30;
  const billNumber = await nextDocumentNumber(companyId, 'BILL', 'BILL');
  const check = await needsProcurementApproval(companyId, totalAmount, purchaseType);
  const isDraft = !input.forceApprove && (Boolean(input.asDraft) || (check.required && !actor.isManager));

  const bill = await prisma.$transaction(async (tx) => {
    const created = await tx.supplierBill.create({
      data: {
        companyId,
        vendorId: input.vendorId || null,
        purchaseOrderId: input.purchaseOrderId || null,
        goodsReceiptId: input.goodsReceiptId || null,
        billNumber,
        vendorInvoiceRef: input.vendorInvoiceRef?.trim() || null,
        fingerprint: fp,
        purchaseType,
        category: input.category ?? (purchaseType === 'INVENTORY' ? 'INVENTORY' : purchaseType === 'FIXED_ASSET' ? 'FIXED_ASSET' : 'EXPENSE'),
        supplierName: input.supplierName.trim(),
        supplierPhone: input.supplierPhone?.trim() || vendor?.phone || null,
        billDate: billDateObj,
        dueDate: input.dueDate ? new Date(`${input.dueDate}T00:00:00.000Z`) : new Date(billDateObj.getTime() + terms * 86400_000),
        expenseAccountId: debitAccount.id,
        subtotal,
        taxAmount,
        totalAmount,
        isRecurring: Boolean(input.isRecurring),
        recurringFreq: input.recurringFreq || null,
        status: isDraft ? 'DRAFT' : 'APPROVED',
        notes: input.notes?.trim() || null,
        receiptUrl: input.receiptUrl || null,
        receiptRead: (input.receiptRead ?? undefined) as Prisma.InputJsonValue | undefined,
        createdById: actor.id,
        createdByName: actor.name,
        approvedByName: isDraft ? null : actor.name,
        approvedAt: isDraft ? null : new Date(),
        lines: {
          create: lines.map((l) => ({
            poLineId: l.poLineId || null,
            goodsReceiptLineId: l.goodsReceiptLineId || null,
            accountCode: l.accountCode?.trim() || null,
            productId: l.productId || null,
            description: l.description.trim(),
            quantity: l.quantity,
            unitPrice: l.unitPrice,
            lineTotal: r2(l.quantity * l.unitPrice),
          })),
        },
      },
      include: { lines: true },
    });
    // What has been billed: on the PO line and on the receipt line
    for (const l of created.lines) {
      if (l.poLineId) await tx.purchaseOrderLine.update({ where: { id: l.poLineId }, data: { billedQty: { increment: l.quantity } } });
      if (l.goodsReceiptLineId) await tx.goodsReceiptLine.update({ where: { id: l.goodsReceiptLineId }, data: { billedQty: { increment: l.quantity } } });
    }
    return created;
  });

  // Run 3-way match when linked to PO
  const match = bill.purchaseOrderId ? await runThreeWayMatch(companyId, bill.id) : null;

  if (!isDraft && totalAmount > 0.009) {
    try {
      await postProcurementBillJournal(companyId, bill.id, actor);
    } catch (err) {
      // The books refused (closed period, …): the bill waits as a draft and can be approved again later.
      await prisma.supplierBill.update({ where: { id: bill.id }, data: { status: 'DRAFT', approvedByName: null, approvedAt: null } });
      throw err;
    }
  }

  return {
    bill: { ...bill, subtotal: num(bill.subtotal), taxAmount: num(bill.taxAmount), totalAmount: num(bill.totalAmount), paidAmount: num(bill.paidAmount) },
    match,
  };
}

/** An account a bill line may post to: an active expense, asset, cost or liability account (not cash/bank). */
async function billAccount(companyId: string, code: string) {
  const map = await getAccountMap(companyId);
  const a =
    (await prisma.chartOfAccount.findFirst({ where: { companyId, code: map[code] ?? code } })) ??
    (await prisma.chartOfAccount.findFirst({ where: { companyId, code } }));
  if (!a) throw new HttpError(400, `Account ${code} is not in the Chart of Accounts.`);
  if (!a.isActive) throw new HttpError(400, `Account ${a.code} ${a.name} is switched off.`);
  if (!['EXPENSE', 'ASSET'].includes(a.accountType) || ['CASH', 'BANK', 'AR'].includes(a.subType)) {
    throw new HttpError(400, `${a.code} ${a.name} cannot be used on a bill: choose an expense or asset account.`);
  }
  return a;
}

/** Gives back the quantities a bill had taken from its PO lines and receipt lines (bill voided or refused). */
export async function releaseBilledQuantities(companyId: string, billId: string) {
  const lines = await prisma.supplierBillLine.findMany({ where: { billId, bill: { companyId } } });
  for (const l of lines) {
    if (l.poLineId) {
      await prisma.purchaseOrderLine.updateMany({ where: { id: l.poLineId, billedQty: { gte: l.quantity } }, data: { billedQty: { decrement: l.quantity } } });
    }
    if (l.goodsReceiptLineId) {
      await prisma.goodsReceiptLine.updateMany({ where: { id: l.goodsReceiptLineId, billedQty: { gte: l.quantity } }, data: { billedQty: { decrement: l.quantity } } });
    }
  }
}

/**
 * Posts an approved vendor bill (Cr Accounts Payable). Each line debits:
 *  - received goods (receipt posted "goods received, not billed"): 2150 at the receipt cost, and the price
 *    difference to the product's stock account;
 *  - other item lines: the product's stock account;
 *  - other lines: their own account, else the bill's account.
 * VAT goes to input VAT, or (not VAT-registered) onto the cost.
 */
export async function postProcurementBillJournal(companyId: string, billId: string, actor: { id: string; name: string }) {
  const bill = await prisma.supplierBill.findFirst({ where: { companyId, id: billId }, include: { lines: true } });
  if (!bill) throw new HttpError(404, 'Vendor bill not found');
  if (bill.journalEntryId) return bill.journalEntryId;
  const totalAmount = num(bill.totalAmount);
  if (totalAmount <= 0.009) return null;
  const taxMode = await getTaxMode(companyId);
  const acc = await ensureProcurementGlAccounts(companyId);
  const grIds = bill.lines.map((l) => l.goodsReceiptLineId).filter(Boolean) as string[];
  const grLines = grIds.length
    ? await prisma.goodsReceiptLine.findMany({ where: { id: { in: grIds } }, include: { receipt: { select: { grniJournalId: true, receiptNumber: true } } } })
    : [];
  const grMap = new Map(grLines.map((g) => [g.id, g]));
  const pacc = await productLedgerAccounts(companyId, bill.lines.map((l) => l.productId));
  const party = { partnerType: 'VENDOR', partnerName: bill.supplierName };

  type L = { accountId?: string; accountCode?: string; debit: number; credit: number; description: string; partnerType: string; partnerName: string; taxCode?: string };
  const debits = new Map<string, L>();
  const add = (key: { accountId?: string; accountCode?: string }, amount: number, description: string) => {
    const amt = r2(amount);
    if (Math.abs(amt) < 0.005) return;
    const k = key.accountId ? `id:${key.accountId}` : `code:${key.accountCode}`;
    const cur = debits.get(k);
    if (cur) cur.debit = r2(cur.debit + amt);
    else debits.set(k, { ...key, debit: amt, credit: 0, description, ...party });
  };

  let grniCleared = 0;
  let firstCostKey: { accountId?: string; accountCode?: string } | null = null;
  for (const l of bill.lines) {
    const lineTotal = num(l.lineTotal);
    const g = l.goodsReceiptLineId ? grMap.get(l.goodsReceiptLineId) : undefined;
    const stockKey = l.productId ? { accountCode: accountsFor(pacc, l.productId).inventory } : null;
    if (g && g.receipt.grniJournalId) {
      const atReceipt = r2(l.quantity * (g.unitCost ?? 0));
      grniCleared = r2(grniCleared + atReceipt);
      add({ accountId: acc.grni.id }, atReceipt, `Clear goods received (${g.receipt.receiptNumber}) · ${bill.billNumber}`);
      const key = stockKey ?? { accountId: acc.inventory.id };
      add(key, lineTotal - atReceipt, `Price difference vs receipt · ${l.description}`);
      firstCostKey ??= key;
      continue;
    }
    const key = l.accountCode
      ? { accountId: (await billAccount(companyId, l.accountCode)).id }
      : stockKey && (bill.purchaseType === 'INVENTORY' || g)
        ? stockKey
        : { accountId: bill.expenseAccountId };
    add(key, lineTotal, `${l.description} · ${bill.supplierName}`);
    firstCostKey ??= key;
  }
  // Header-only bills (no lines) post the whole subtotal to the bill's account
  if (!bill.lines.length) {
    firstCostKey = { accountId: bill.expenseAccountId };
    add(firstCostKey, num(bill.subtotal), `${bill.category} · ${bill.supplierName}`);
  }
  const tax = num(bill.taxAmount);
  if (tax > 0.009) {
    if (taxMode === 'NO_VAT') add(firstCostKey ?? { accountId: bill.expenseAccountId }, tax, `VAT added to cost · ${bill.billNumber}`);
    else debits.set('vat', { accountId: acc.inputVat.id, debit: tax, credit: 0, description: 'Input VAT', ...party, taxCode: 'VAT_INPUT_10' });
  }

  // A negative price difference (bill cheaper than the receipt) becomes a credit on that account
  const lines: L[] = [...debits.values()].map((d) => (d.debit < 0 ? { ...d, credit: -d.debit, debit: 0 } : d));
  lines.push({ accountId: acc.ap.id, debit: 0, credit: totalAmount, description: `Accounts Payable · ${bill.billNumber}`, ...party });

  const je = await postJournalEntry({
    companyId,
    journalCode: 'PJ',
    entryDate: bill.billDate,
    description: `Vendor bill ${bill.billNumber} · ${bill.supplierName}${grniCleared > 0 ? ' (received items)' : ''}`,
    reference: bill.vendorInvoiceRef || bill.billNumber,
    sourceType: 'SUPPLIER_BILL',
    sourceId: bill.id,
    idempotencyKey: `bill:${bill.id}`,
    actorId: actor.id,
    actorName: actor.name,
    lines,
  });
  await prisma.supplierBill.update({ where: { id: bill.id }, data: { journalEntryId: je.id } });
  return je.id;
}

/** AI invoice parser: extracts vendor, invoice ref, date, line items & tax into a DRAFT suggestion (never auto-posted). */
export async function extractBillDraftFromText(rawText: string) {
  const prompt = `Extract vendor invoice fields from the text below into strict JSON with keys: supplierName (string), vendorInvoiceRef (string|null), billDate (YYYY-MM-DD|null), taxRatePct (number), notes (string|null), lines (array of {description, quantity, unitPrice}). Return JSON only.\n\nTEXT:\n${rawText.slice(0, 4000)}`;
  try {
    const res = await fetch(`${config.aiAgent.ollamaUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(25_000),
      body: JSON.stringify({
        model: config.aiAgent.model,
        messages: [{ role: 'user', content: prompt }],
        stream: false,
        ...thinkingOff(config.aiAgent.model),
        format: 'json',
        options: { temperature: 0.1, num_predict: 500 },
      }),
    });
    if (!res.ok) throw new Error('LLM offline');
    const data = (await res.json()) as { message?: { content?: string } };
    const parsed = JSON.parse(withoutThinking(data.message?.content ?? '') || '{}');
    return { source: 'ai', draft: parsed };
  } catch {
    // Fallback deterministic extraction so it still works when Ollama is offline
    const amtMatch = rawText.match(/(?:total|amount|usd|\$)\s*[:=]?\s*\$?\s*([0-9]+(?:[.,][0-9]{1,2})?)/i);
    const invMatch = rawText.match(/(?:inv(?:oice)?|ref|no\.?)\s*[:#]?\s*([A-Z0-9-]{3,24})/i);
    const amt = amtMatch ? Number(amtMatch[1].replace(',', '')) : 0;
    return {
      source: 'parser',
      draft: {
        supplierName: rawText.split('\n')[0]?.trim().slice(0, 60) || 'Vendor',
        vendorInvoiceRef: invMatch?.[1] ?? null,
        billDate: new Date().toISOString().slice(0, 10),
        taxRatePct: 0,
        lines: [{ description: 'Extracted invoice line (please review)', quantity: 1, unitPrice: amt }],
      },
    };
  }
}

/* ───────────────────────── Vendor Payments (Multi-bill, Partial, Advance, Early Discount) ───────────────────────── */

export async function listVendorPayments(companyId: string, vendorId?: string) {
  const rows = await prisma.vendorPayment.findMany({
    where: { companyId, ...(vendorId ? { vendorId } : {}) },
    include: { allocations: true },
    orderBy: { paymentDate: 'desc' },
    take: 120,
  });
  return rows.map((p) => ({
    ...p,
    amount: num(p.amount),
    discountTaken: num(p.discountTaken),
    unappliedAmount: num(p.unappliedAmount),
    allocations: p.allocations.map((a) => ({ ...a, amount: num(a.amount) })),
  }));
}

export async function createVendorPayment(
  companyId: string,
  input: {
    vendorId?: string | null;
    vendorName: string;
    method: string;
    /** The cash / bank account the money left from (chart code); default the general cash or bank account. */
    ledgerAccountCode?: string | null;
    reference?: string | null;
    paymentDate?: string | null;
    amount: number;
    discountTaken?: number;
    isAdvance?: boolean;
    notes?: string | null;
    idempotencyKey?: string | null;
    allocations?: { billId: string; amount: number }[];
  },
  actor: ProcurementActor,
) {
  const idemKey = input.idempotencyKey?.trim() || `vpay:${randomUUID()}`;
  const existing = await prisma.vendorPayment.findFirst({ where: { companyId, idempotencyKey: idemKey }, include: { allocations: true } });
  if (existing) return existing;

  const paymentNumber = await nextDocumentNumber(companyId, 'VPAY', 'VPAY');
  const payDate = input.paymentDate ? new Date(`${input.paymentDate}T00:00:00.000Z`) : new Date();
  const allocs = input.allocations ?? [];
  const totalAllocated = r2(allocs.reduce((s, a) => s + a.amount, 0));
  const amount = r2(input.amount);
  const discountTaken = r2(input.discountTaken ?? 0);
  const unappliedAmount = r2(Math.max(0, amount + discountTaken - totalAllocated));

  // Verify allocations against bill payable balances (respecting 3-way match disputedAmount hold!)
  for (const a of allocs) {
    const bill = await prisma.supplierBill.findFirst({ where: { companyId, id: a.billId } });
    if (!bill) throw new HttpError(404, `Bill ${a.billId} not found`);
    if (bill.status === 'DRAFT' || bill.status === 'VOIDED') throw new HttpError(409, `Bill ${bill.billNumber} cannot be paid in status ${bill.status}`);
    const maxPayable = r2(Math.max(0, num(bill.totalAmount) - num(bill.paidAmount) - num(bill.disputedAmount)));
    if (a.amount > maxPayable + 0.01) {
      throw new HttpError(409, `Bill ${bill.billNumber} has max payable $${maxPayable.toFixed(2)} (disputed hold: $${num(bill.disputedAmount).toFixed(2)}).`);
    }
  }

  const acc = await ensureProcurementGlAccounts(companyId);
  const chosenMoney = await moneyAccountFor(companyId, input.method, input.ledgerAccountCode);
  const cashOrBank = chosenMoney ? { accountCode: chosenMoney } : { accountId: (input.method === 'CASH' ? acc.cash : acc.bank).id };

  const payment = await prisma.$transaction(async (tx) => {
    const p = await tx.vendorPayment.create({
      data: {
        companyId,
        paymentNumber,
        vendorId: input.vendorId || null,
        vendorName: input.vendorName.trim(),
        paymentDate: payDate,
        method: input.method,
        ledgerAccountCode: chosenMoney,
        reference: input.reference?.trim() || null,
        amount,
        discountTaken,
        isAdvance: Boolean(input.isAdvance) || allocs.length === 0,
        unappliedAmount,
        status: 'COMPLETED',
        idempotencyKey: idemKey,
        notes: input.notes?.trim() || null,
        createdById: actor.id,
        createdByName: actor.name,
        allocations: { create: allocs.map((a) => ({ billId: a.billId, amount: a.amount })) },
      },
      include: { allocations: true },
    });

    for (const a of allocs) {
      const bill = await tx.supplierBill.findUniqueOrThrow({ where: { id: a.billId } });
      if (num(bill.paidAmount) + a.amount > num(bill.totalAmount) + 0.01) throw new HttpError(409, `Bill ${bill.billNumber} was just paid by someone else.`);
      const nextPaid = r2(num(bill.paidAmount) + a.amount);
      const nextStatus = nextPaid >= num(bill.totalAmount) - 0.009 ? 'PAID' : 'PARTIAL';
      await tx.supplierBill.update({ where: { id: bill.id }, data: { paidAmount: nextPaid, status: nextStatus } });
    }
    return p;
  });

  // Post balanced GL: Dr A/P (for allocated) + Dr Vendor Prepayments (for advance/unapplied) / Cr Cash/Bank (+ Cr Expense/Discount)
  const jeLines = [
    ...(totalAllocated > 0.009
      ? [{ accountId: acc.ap.id, debit: totalAllocated, credit: 0, description: `Pay vendor bills · ${payment.paymentNumber}`, partnerType: 'VENDOR', partnerName: payment.vendorName }]
      : []),
    ...(unappliedAmount > 0.009
      ? [{ accountId: acc.prepayments.id, debit: unappliedAmount, credit: 0, description: `Vendor advance · ${payment.paymentNumber}`, partnerType: 'VENDOR', partnerName: payment.vendorName }]
      : []),
    { ...cashOrBank, debit: 0, credit: amount, description: `${payment.method} payment to ${payment.vendorName}`, partnerType: 'VENDOR', partnerName: payment.vendorName },
    ...(discountTaken > 0.009
      ? [{ accountId: acc.expense.id, debit: 0, credit: discountTaken, description: `Early-payment discount · ${payment.paymentNumber}`, partnerType: 'VENDOR', partnerName: payment.vendorName }]
      : []),
  ];
  const je = await postJournalEntry({
    companyId,
    journalCode: 'BNK',
    entryDate: payDate,
    description: `Vendor payment ${payment.paymentNumber} · ${payment.vendorName}`,
    reference: payment.reference || payment.paymentNumber,
    sourceType: 'VENDOR_PAYMENT',
    sourceId: payment.id,
    idempotencyKey: `vpay-je:${payment.id}`,
    actorId: actor.id,
    actorName: actor.name,
    lines: jeLines,
  });
  await prisma.vendorPayment.update({ where: { id: payment.id }, data: { journalEntryId: je.id } });

  return { ...payment, amount: num(payment.amount), discountTaken: num(payment.discountTaken), unappliedAmount: num(payment.unappliedAmount) };
}

/* ───────────────────────── Purchase Returns & Vendor Credits ───────────────────────── */

export async function listPurchaseReturns(companyId: string) {
  const rows = await prisma.purchaseReturn.findMany({
    where: { companyId },
    include: { lines: true },
    orderBy: { returnDate: 'desc' },
    take: 100,
  });
  return rows.map((r) => ({
    ...r,
    subtotal: num(r.subtotal),
    taxAmount: num(r.taxAmount),
    totalCredit: num(r.totalCredit),
    appliedAmount: num(r.appliedAmount),
    lines: r.lines.map((l) => ({ ...l, unitCost: num(l.unitCost), lineTotal: num(l.lineTotal) })),
  }));
}

export async function createPurchaseReturn(
  companyId: string,
  input: {
    vendorId?: string | null;
    vendorName: string;
    purchaseOrderId?: string | null;
    billId?: string | null;
    warehouseId?: string | null;
    reason?: string | null;
    taxRatePct?: number;
    lines: { poLineId?: string | null; productId?: string | null; description: string; quantity: number; unitCost: number }[];
  },
  actor: ProcurementActor,
) {
  const taxMode = await getTaxMode(companyId);
  const taxRatePct = taxMode === 'NO_VAT' ? 0 : Math.max(0, input.taxRatePct ?? 0);
  const subtotal = r2(input.lines.reduce((s, l) => s + l.quantity * l.unitCost, 0));
  const taxAmount = r2((subtotal * taxRatePct) / 100);
  const totalCredit = r2(subtotal + taxAmount);
  const returnNumber = await nextDocumentNumber(companyId, 'PRET', 'VCR');

  const ret = await prisma.$transaction(async (tx) => {
    const created = await tx.purchaseReturn.create({
      data: {
        companyId,
        returnNumber,
        vendorId: input.vendorId || null,
        vendorName: input.vendorName.trim(),
        purchaseOrderId: input.purchaseOrderId || null,
        billId: input.billId || null,
        warehouseId: input.warehouseId || null,
        reason: input.reason?.trim() || null,
        subtotal,
        taxAmount,
        totalCredit,
        appliedAmount: input.billId ? totalCredit : 0,
        status: input.billId ? 'APPLIED' : 'POSTED',
        createdById: actor.id,
        createdByName: actor.name,
        lines: {
          create: input.lines.map((l) => ({
            poLineId: l.poLineId || null,
            productId: l.productId || null,
            description: l.description.trim(),
            quantity: l.quantity,
            unitCost: l.unitCost,
            lineTotal: r2(l.quantity * l.unitCost),
          })),
        },
      },
      include: { lines: true },
    });

    for (const l of created.lines) {
      if (l.productId && l.quantity > 0) {
        await tx.product.update({ where: { id: l.productId }, data: { stockQty: { decrement: l.quantity } } });
        if (input.warehouseId) {
          await tx.stockBalance.updateMany({
            where: { companyId, productId: l.productId, warehouseId: input.warehouseId },
            data: { onHand: { decrement: l.quantity } },
          });
        }
      }
      if (l.poLineId) {
        await tx.purchaseOrderLine.update({ where: { id: l.poLineId }, data: { returnedQty: { increment: l.quantity } } });
      }
    }

    if (input.billId) {
      const bill = await tx.supplierBill.findFirst({ where: { companyId, id: input.billId } });
      if (bill) {
        const nextPaid = r2(Math.min(num(bill.totalAmount), num(bill.paidAmount) + totalCredit));
        const nextStatus = nextPaid >= num(bill.totalAmount) - 0.009 ? 'PAID' : 'PARTIAL';
        await tx.supplierBill.update({ where: { id: bill.id }, data: { paidAmount: nextPaid, status: nextStatus } });
      }
    }
    return created;
  });

  // Post balanced GL: Dr A/P / Cr Inventory (+ Cr Input VAT)
  if (totalCredit > 0.009) {
    const acc = await ensureProcurementGlAccounts(companyId);
    const hasStockItems = ret.lines.some((l) => Boolean(l.productId));
    const creditTarget = hasStockItems ? acc.inventory : acc.expense;
    const je = await postJournalEntry({
      companyId,
      journalCode: 'PJ',
      description: `Vendor credit / purchase return ${ret.returnNumber} · ${ret.vendorName}`,
      reference: ret.returnNumber,
      sourceType: 'PURCHASE_RETURN',
      sourceId: ret.id,
      idempotencyKey: `pret:${ret.id}`,
      actorId: actor.id,
      actorName: actor.name,
      lines: [
        { accountId: acc.ap.id, debit: totalCredit, credit: 0, description: `Vendor credit ${ret.returnNumber}`, partnerType: 'VENDOR', partnerName: ret.vendorName },
        { accountId: creditTarget.id, debit: 0, credit: taxMode === 'NO_VAT' ? totalCredit : subtotal, description: `Returned goods · ${ret.returnNumber}`, partnerType: 'VENDOR', partnerName: ret.vendorName },
        ...(taxMode !== 'NO_VAT' && taxAmount > 0.009
          ? [{ accountId: acc.inputVat.id, debit: 0, credit: taxAmount, description: 'Input VAT reversal', partnerType: 'VENDOR', partnerName: ret.vendorName }]
          : []),
      ],
    });
    await prisma.purchaseReturn.update({ where: { id: ret.id }, data: { journalEntryId: je.id } });
  }

  return { ...ret, subtotal: num(ret.subtotal), taxAmount: num(ret.taxAmount), totalCredit: num(ret.totalCredit), appliedAmount: num(ret.appliedAmount) };
}

/* ───────────────────────── Smart Purchase Wizard (Auto-routes Flows A / B / C) ───────────────────────── */

export async function executeSmartPurchase(
  companyId: string,
  input: {
    purchaseType: 'INVENTORY' | 'EXPENSE' | 'SERVICE' | 'FIXED_ASSET';
    vendorId?: string | null;
    vendorName: string;
    warehouseId?: string | null;
    paymentMode: 'IMMEDIATE' | 'CREDIT' | 'PARTIAL' | 'ADVANCE';
    paymentMethod?: string;
    paidNowAmount?: number;
    receiveNow?: boolean;
    vendorInvoiceRef?: string | null;
    taxRatePct?: number;
    dueDate?: string | null;
    notes?: string | null;
    items: { productId?: string | null; sku?: string | null; description: string; quantity: number; unitPrice: number }[];
  },
  actor: ProcurementActor,
) {
  const vendor = input.vendorId ? await prisma.vendor.findFirst({ where: { companyId, id: input.vendorId } }) : null;
  const vendorName = vendor?.companyName ?? input.vendorName.trim();
  const isInventory = input.purchaseType === 'INVENTORY';
  const receiveNow = input.receiveNow !== false;

  let po = null;
  let grn = null;
  let bill = null;
  let payment = null;
  let flow = 'FLOW_A_EXPENSE';

  if (isInventory) {
    // Always create a PO for inventory traceability (non-posting)
    po = await createPurchaseOrder(
      companyId,
      {
        vendorId: vendor?.id ?? null,
        vendorName,
        warehouseId: input.warehouseId ?? null,
        purchaseType: 'INVENTORY',
        taxRatePct: input.taxRatePct ?? 0,
        notes: input.notes,
        items: input.items.map((i) => ({
          productId: i.productId ?? null,
          sku: i.sku ?? null,
          description: i.description,
          orderedQty: i.quantity,
          unitPrice: i.unitPrice,
        })),
      },
      actor,
    );

    if (receiveNow && po.status === 'APPROVED') {
      flow = 'FLOW_B_INVENTORY_TOGETHER';
      const stockLines = po.lines.filter((l) => l.productId);
      if (stockLines.length) {
        grn = await receiveGoodsAgainstPo(
          companyId,
          {
            purchaseOrderId: po.id,
            vendorId: vendor?.id ?? null,
            supplierName: vendorName,
            warehouseId: input.warehouseId ?? null,
            postGrni: false, // Bill is created right below in Flow B
            lines: stockLines.map((l) => ({
              poLineId: l.id,
              productId: l.productId!,
              quantity: l.orderedQty,
              unitCost: l.unitPrice,
            })),
          },
          actor,
        );
      }
      const createdBill = await createProcurementBill(
        companyId,
        {
          vendorId: vendor?.id ?? null,
          supplierName: vendorName,
          vendorInvoiceRef: input.vendorInvoiceRef,
          purchaseOrderId: po.id,
          goodsReceiptId: grn?.id ?? null,
          purchaseType: 'INVENTORY',
          category: 'INVENTORY',
          taxRatePct: input.taxRatePct ?? 0,
          dueDate: input.dueDate,
          notes: input.notes,
          lines: po.lines.map((l) => ({
            poLineId: l.id,
            productId: l.productId,
            description: l.description,
            quantity: l.orderedQty,
            unitPrice: l.unitPrice,
          })),
        },
        actor,
      );
      bill = createdBill.bill;
    } else {
      flow = 'FLOW_C_PO_FIRST';
      if (input.paymentMode === 'ADVANCE' && (input.paidNowAmount ?? 0) > 0) {
        payment = await createVendorPayment(
          companyId,
          {
            vendorId: vendor?.id ?? null,
            vendorName,
            method: input.paymentMethod ?? 'BANK_TRANSFER',
            amount: input.paidNowAmount!,
            isAdvance: true,
            notes: `Advance for ${po.poNumber}`,
          },
          actor,
        );
      }
    }
  } else {
    // Flow A: Expense, Service, or Fixed Asset (skip unnecessary PO/GRN stages)
    const createdBill = await createProcurementBill(
      companyId,
      {
        vendorId: vendor?.id ?? null,
        supplierName: vendorName,
        vendorInvoiceRef: input.vendorInvoiceRef,
        purchaseType: input.purchaseType,
        category: input.purchaseType,
        taxRatePct: input.taxRatePct ?? 0,
        dueDate: input.dueDate,
        notes: input.notes,
        lines: input.items.map((i) => ({
          productId: i.productId ?? null,
          description: i.description,
          quantity: i.quantity,
          unitPrice: i.unitPrice,
        })),
      },
      actor,
    );
    bill = createdBill.bill;
  }

  // Immediate or Partial Payment on approved bill
  if (bill && bill.status === 'APPROVED' && (input.paymentMode === 'IMMEDIATE' || input.paymentMode === 'PARTIAL')) {
    const payAmt = input.paymentMode === 'IMMEDIATE' ? bill.totalAmount : Math.min(bill.totalAmount, input.paidNowAmount ?? 0);
    if (payAmt > 0.009) {
      payment = await createVendorPayment(
        companyId,
        {
          vendorId: vendor?.id ?? null,
          vendorName,
          method: input.paymentMethod ?? 'CASH',
          amount: payAmt,
          allocations: [{ billId: bill.id, amount: payAmt }],
          notes: `Paid via Smart Purchase (${input.paymentMode})`,
        },
        actor,
      );
    }
  }

  return { flow, po, grn, bill, payment };
}

/* ───────────────────────── Overview, BI Reports & AI Procurement Insights ───────────────────────── */

export async function getProcurementOverview(companyId: string) {
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const next7Days = new Date(now.getTime() + 7 * 86400_000);

  const [vendorsCount, openPrs, openPos, bills, matches, grns, returns] = await Promise.all([
    prisma.vendor.count({ where: { companyId, status: 'ACTIVE' } }),
    prisma.purchaseRequest.count({ where: { companyId, status: 'PENDING' } }),
    prisma.purchaseOrder.count({ where: { companyId, status: { in: ['APPROVED', 'SENT', 'PARTIAL_RECEIVED'] } } }),
    prisma.supplierBill.findMany({ where: { companyId, status: { not: 'VOIDED' } }, select: { supplierName: true, category: true, totalAmount: true, paidAmount: true, status: true, billDate: true, dueDate: true, matchStatus: true } }),
    prisma.threeWayMatch.findMany({ where: { companyId }, select: { status: true, priceVariance: true, disputedAmount: true } }),
    prisma.goodsReceipt.findMany({ where: { companyId }, select: { createdAt: true, lines: { select: { quantity: true, rejectedQty: true } } }, take: 200 }),
    prisma.purchaseReturn.aggregate({ where: { companyId }, _sum: { totalCredit: true }, _count: true }),
  ]);

  const monthSpend = r2(bills.filter((b) => b.billDate >= monthStart).reduce((s, b) => s + num(b.totalAmount), 0));
  const totalPurchases = r2(bills.reduce((s, b) => s + num(b.totalAmount), 0));
  const unpaidBills = bills.filter((b) => ['APPROVED', 'PARTIAL'].includes(b.status));
  const outstandingAp = r2(unpaidBills.reduce((s, b) => s + Math.max(0, num(b.totalAmount) - num(b.paidAmount)), 0));
  const overdueBills = unpaidBills.filter((b) => b.dueDate && b.dueDate < now);
  const overdueAmount = r2(overdueBills.reduce((s, b) => s + Math.max(0, num(b.totalAmount) - num(b.paidAmount)), 0));
  const dueSoonAmount = r2(unpaidBills.filter((b) => b.dueDate && b.dueDate >= now && b.dueDate <= next7Days).reduce((s, b) => s + Math.max(0, num(b.totalAmount) - num(b.paidAmount)), 0));
  const matchHolds = matches.filter((m) => m.status === 'VARIANCE_HOLD').length;
  const matchAccuracyPct = matches.length ? Math.round((matches.filter((m) => m.status === 'MATCHED').length / matches.length) * 100) : 100;

  let totalRec = 0;
  let totalRej = 0;
  for (const g of grns) {
    for (const l of g.lines) {
      totalRec += l.quantity + l.rejectedQty;
      totalRej += l.rejectedQty;
    }
  }
  const defectRatePct = totalRec > 0 ? Math.round((totalRej / totalRec) * 1000) / 10 : 0;

  // Spend by vendor & category
  const byVendor = new Map<string, { name: string; total: number; owed: number }>();
  const byCategory = new Map<string, number>();
  for (const b of bills) {
    const amt = num(b.totalAmount);
    const owed = ['APPROVED', 'PARTIAL'].includes(b.status) ? Math.max(0, amt - num(b.paidAmount)) : 0;
    const v = byVendor.get(b.supplierName) ?? { name: b.supplierName, total: 0, owed: 0 };
    v.total = r2(v.total + amt);
    v.owed = r2(v.owed + owed);
    byVendor.set(b.supplierName, v);
    byCategory.set(b.category, r2((byCategory.get(b.category) ?? 0) + amt));
  }

  return {
    kpis: {
      vendorsCount,
      openPrs,
      openPos,
      monthSpend,
      totalPurchases,
      outstandingAp,
      overdueCount: overdueBills.length,
      overdueAmount,
      dueSoonAmount,
      matchHolds,
      matchAccuracyPct,
      defectRatePct,
      vendorCreditsTotal: num(returns._sum.totalCredit),
      vendorCreditsCount: returns._count,
    },
    spendByVendor: [...byVendor.values()].sort((a, b) => b.total - a.total).slice(0, 10),
    spendByCategory: [...byCategory.entries()].map(([category, total]) => ({ category, total })).sort((a, b) => b.total - a.total),
  };
}

export async function getProcurementAiInsights(companyId: string) {
  const now = new Date();
  const [lowStock, overview, matchHolds, upcomingBills] = await Promise.all([
    prisma.product.findMany({
      where: { companyId, status: 'PUBLISHED', trackInventory: true, stockQty: { lte: 10 } },
      select: { id: true, sku: true, name: true, stockQty: true, lowStockThreshold: true, purchaseCost: true, unit: true },
      orderBy: { stockQty: 'asc' },
      take: 10,
    }),
    getProcurementOverview(companyId),
    prisma.threeWayMatch.findMany({ where: { companyId, status: 'VARIANCE_HOLD' }, take: 10 }),
    prisma.supplierBill.findMany({
      where: { companyId, status: { in: ['APPROVED', 'PARTIAL'] }, dueDate: { not: null } },
      select: { id: true, billNumber: true, supplierName: true, totalAmount: true, paidAmount: true, dueDate: true },
      orderBy: { dueDate: 'asc' },
      take: 15,
    }),
  ]);

  const reorderSuggestions = lowStock
    .filter((p) => p.stockQty <= Math.max(5, p.lowStockThreshold))
    .map((p) => {
      const target = Math.max(20, (p.lowStockThreshold || 10) * 3);
      const suggestedQty = Math.max(5, target - p.stockQty);
      const estCost = r2(suggestedQty * (p.purchaseCost ?? 0));
      return { productId: p.id, sku: p.sku, name: p.name, stockQty: p.stockQty, unit: p.unit, suggestedQty, estCost };
    });

  const paymentSchedule = upcomingBills.map((b) => {
    const balance = r2(Math.max(0, num(b.totalAmount) - num(b.paidAmount)));
    const daysUntilDue = b.dueDate ? Math.ceil((b.dueDate.getTime() - now.getTime()) / 86400_000) : 0;
    return {
      billId: b.id,
      billNumber: b.billNumber,
      supplierName: b.supplierName,
      balance,
      dueDate: b.dueDate?.toISOString().slice(0, 10) ?? null,
      daysUntilDue,
      priority: daysUntilDue < 0 ? 'OVERDUE' : daysUntilDue <= 7 ? 'DUE_SOON' : 'UPCOMING',
    };
  });

  // Top vendor concentration warning
  const topVendor = overview.spendByVendor[0];
  const concentrationPct = topVendor && overview.kpis.totalPurchases > 0 ? Math.round((topVendor.total / overview.kpis.totalPurchases) * 100) : 0;

  return {
    reorderSuggestions,
    paymentSchedule,
    matchHoldCount: matchHolds.length,
    concentration: topVendor ? { vendorName: topVendor.name, pct: concentrationPct, warning: concentrationPct >= 60 } : null,
    summary: overview.kpis,
  };
}
