import type { Prisma } from '@dataflow/database';
import { prisma, HttpError } from './core';
import { nextDocumentNumber } from './documentStudioEngine';

export interface ProcurementActor {
  id: string;
  name: string;
  isManager: boolean;
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown) => (v == null ? 0 : Number(v));

/* ───────────────────────── Settings & Approval Rules ───────────────────────── */

export async function getProcurementSettings(companyId: string) {
  const row = await prisma.procurementSettings.findUnique({ where: { companyId } });
  if (row) {
    return {
      requireApprovalAboveUsd: num(row.requireApprovalAboveUsd),
      blockSelfApproval: row.blockSelfApproval,
      qtyTolerancePct: row.qtyTolerancePct,
      priceTolerancePct: row.priceTolerancePct,
      enableGrniPosting: row.enableGrniPosting,
      requireBankChangeApproval: row.requireBankChangeApproval,
      defaultPaymentTermsDays: row.defaultPaymentTermsDays,
      rfqPriceWeight: row.rfqPriceWeight,
      rfqLeadTimeWeight: row.rfqLeadTimeWeight,
      rfqTermsWeight: row.rfqTermsWeight,
      rfqHistoryWeight: row.rfqHistoryWeight,
      updatedByName: row.updatedByName,
      updatedAt: row.updatedAt.toISOString(),
    };
  }
  return {
    requireApprovalAboveUsd: 500,
    blockSelfApproval: true,
    qtyTolerancePct: 2.0,
    priceTolerancePct: 2.0,
    enableGrniPosting: true,
    requireBankChangeApproval: true,
    defaultPaymentTermsDays: 30,
    rfqPriceWeight: 40,
    rfqLeadTimeWeight: 25,
    rfqTermsWeight: 15,
    rfqHistoryWeight: 20,
    updatedByName: null,
    updatedAt: null,
  };
}

export async function saveProcurementSettings(
  companyId: string,
  input: Partial<{
    requireApprovalAboveUsd: number;
    blockSelfApproval: boolean;
    qtyTolerancePct: number;
    priceTolerancePct: number;
    enableGrniPosting: boolean;
    requireBankChangeApproval: boolean;
    defaultPaymentTermsDays: number;
    rfqPriceWeight: number;
    rfqLeadTimeWeight: number;
    rfqTermsWeight: number;
    rfqHistoryWeight: number;
  }>,
  actor: ProcurementActor,
) {
  await prisma.procurementSettings.upsert({
    where: { companyId },
    create: { companyId, ...input, updatedByName: actor.name },
    update: { ...input, updatedByName: actor.name },
  });
  return getProcurementSettings(companyId);
}

export async function listApprovalRules(companyId: string) {
  const rows = await prisma.procurementApprovalRule.findMany({
    where: { companyId },
    orderBy: [{ level: 'asc' }, { minAmountUsd: 'asc' }],
  });
  return rows.map((r) => ({
    ...r,
    minAmountUsd: num(r.minAmountUsd),
    maxAmountUsd: r.maxAmountUsd == null ? null : num(r.maxAmountUsd),
  }));
}

export async function createApprovalRule(
  companyId: string,
  input: {
    name: string;
    purchaseType?: string | null;
    department?: string | null;
    minAmountUsd: number;
    maxAmountUsd?: number | null;
    approverRole: string;
    level: number;
  },
) {
  const created = await prisma.procurementApprovalRule.create({
    data: {
      companyId,
      name: input.name.trim(),
      purchaseType: input.purchaseType || null,
      department: input.department?.trim() || null,
      minAmountUsd: input.minAmountUsd,
      maxAmountUsd: input.maxAmountUsd ?? null,
      approverRole: input.approverRole,
      level: input.level,
    },
  });
  return { ...created, minAmountUsd: num(created.minAmountUsd), maxAmountUsd: created.maxAmountUsd == null ? null : num(created.maxAmountUsd) };
}

export async function deleteApprovalRule(companyId: string, id: string) {
  const existing = await prisma.procurementApprovalRule.findFirst({ where: { companyId, id } });
  if (!existing) throw new HttpError(404, 'Approval rule not found');
  await prisma.procurementApprovalRule.delete({ where: { id } });
  return { ok: true };
}

/** Determines whether a purchase of (amount, type, department) requires manager approval. */
export async function needsProcurementApproval(companyId: string, amountUsd: number, purchaseType: string, department?: string | null) {
  const [settings, rules] = await Promise.all([
    getProcurementSettings(companyId),
    prisma.procurementApprovalRule.findMany({ where: { companyId, active: true }, orderBy: { level: 'asc' } }),
  ]);
  const matched = rules.filter((r) => {
    if (r.purchaseType && r.purchaseType !== purchaseType) return false;
    if (r.department && department && r.department.toLowerCase() !== department.toLowerCase()) return false;
    if (amountUsd < num(r.minAmountUsd)) return false;
    if (r.maxAmountUsd != null && amountUsd > num(r.maxAmountUsd)) return false;
    return true;
  });
  if (matched.length > 0) return { required: true, rules: matched.map((m) => m.name) };
  if (amountUsd >= settings.requireApprovalAboveUsd) {
    return { required: true, rules: [`Above $${settings.requireApprovalAboveUsd} threshold`] };
  }
  return { required: false, rules: [] };
}

/* ───────────────────────── Vendor Master Data ───────────────────────── */

export async function listVendors(companyId: string, q?: string, status?: string) {
  const search = q?.trim();
  const [vendors, bills, pos, grns] = await Promise.all([
    prisma.vendor.findMany({
      where: {
        companyId,
        ...(status ? { status } : {}),
        ...(search
          ? {
              OR: [
                { companyName: { contains: search, mode: 'insensitive' } },
                { vendorCode: { contains: search, mode: 'insensitive' } },
                { contactPerson: { contains: search, mode: 'insensitive' } },
                { phone: { contains: search } },
              ],
            }
          : {}),
      },
      orderBy: [{ status: 'asc' }, { companyName: 'asc' }],
    }),
    prisma.supplierBill.findMany({
      where: { companyId, status: { not: 'VOIDED' } },
      select: { vendorId: true, supplierName: true, totalAmount: true, paidAmount: true, status: true, dueDate: true },
    }),
    prisma.purchaseOrder.findMany({
      where: { companyId, status: { not: 'CANCELLED' } },
      select: { id: true, vendorId: true, expectedDate: true, status: true },
    }),
    prisma.goodsReceipt.findMany({
      where: { companyId },
      select: { vendorId: true, purchaseOrderId: true, confirmedAt: true, createdAt: true, lines: { select: { quantity: true, rejectedQty: true } } },
    }),
  ]);

  const now = new Date();
  const poExpected = new Map(pos.map((p) => [p.id, p.expectedDate]));

  return vendors.map((v) => {
    const vBills = bills.filter((b) => b.vendorId === v.id || (!b.vendorId && b.supplierName.toLowerCase() === v.companyName.toLowerCase()));
    const totalPurchases = r2(vBills.reduce((s, b) => s + num(b.totalAmount), 0));
    const outstanding = r2(
      num(v.openingBalance) +
        vBills
          .filter((b) => ['APPROVED', 'PARTIAL'].includes(b.status))
          .reduce((s, b) => s + Math.max(0, num(b.totalAmount) - num(b.paidAmount)), 0),
    );
    const overdue = r2(
      vBills
        .filter((b) => ['APPROVED', 'PARTIAL'].includes(b.status) && b.dueDate && b.dueDate < now)
        .reduce((s, b) => s + Math.max(0, num(b.totalAmount) - num(b.paidAmount)), 0),
    );
    const vGrns = grns.filter((g) => g.vendorId === v.id);
    let onTimeCount = 0;
    let timedGrns = 0;
    let totalQty = 0;
    let rejectedQty = 0;
    for (const g of vGrns) {
      const exp = g.purchaseOrderId ? poExpected.get(g.purchaseOrderId) : null;
      if (exp) {
        timedGrns += 1;
        if ((g.confirmedAt ?? g.createdAt) <= exp) onTimeCount += 1;
      }
      for (const l of g.lines) {
        totalQty += l.quantity + l.rejectedQty;
        rejectedQty += l.rejectedQty;
      }
    }
    const onTimeRatePct = timedGrns > 0 ? Math.round((onTimeCount / timedGrns) * 100) : 100;
    const defectRatePct = totalQty > 0 ? Math.round((rejectedQty / totalQty) * 1000) / 10 : 0;

    return {
      ...v,
      openingBalance: num(v.openingBalance),
      creditLimit: num(v.creditLimit),
      metrics: {
        totalPurchases,
        outstanding,
        overdue,
        billCount: vBills.length,
        poCount: pos.filter((p) => p.vendorId === v.id).length,
        onTimeRatePct,
        defectRatePct,
      },
    };
  });
}

export async function getVendorDetail(companyId: string, vendorId: string) {
  const vendor = await prisma.vendor.findFirst({ where: { companyId, id: vendorId } });
  if (!vendor) throw new HttpError(404, 'Vendor not found');
  const [bills, pos, payments, returns, bankRequests] = await Promise.all([
    prisma.supplierBill.findMany({
      where: { companyId, OR: [{ vendorId }, { vendorId: null, supplierName: { equals: vendor.companyName, mode: 'insensitive' } }] },
      orderBy: { billDate: 'desc' },
      take: 50,
    }),
    prisma.purchaseOrder.findMany({ where: { companyId, vendorId }, orderBy: { orderDate: 'desc' }, take: 30, include: { lines: true } }),
    prisma.vendorPayment.findMany({ where: { companyId, vendorId }, orderBy: { paymentDate: 'desc' }, take: 30 }),
    prisma.purchaseReturn.findMany({ where: { companyId, vendorId }, orderBy: { returnDate: 'desc' }, take: 20 }),
    prisma.vendorBankChangeRequest.findMany({ where: { companyId, vendorId }, orderBy: { createdAt: 'desc' }, take: 10 }),
  ]);
  return {
    vendor: { ...vendor, openingBalance: num(vendor.openingBalance), creditLimit: num(vendor.creditLimit) },
    bills: bills.map((b) => ({ ...b, subtotal: num(b.subtotal), taxAmount: num(b.taxAmount), totalAmount: num(b.totalAmount), paidAmount: num(b.paidAmount), disputedAmount: num(b.disputedAmount) })),
    purchaseOrders: pos.map((p) => ({ ...p, subtotal: num(p.subtotal), taxAmount: num(p.taxAmount), deliveryFee: num(p.deliveryFee), totalAmount: num(p.totalAmount) })),
    payments: payments.map((p) => ({ ...p, amount: num(p.amount), discountTaken: num(p.discountTaken), unappliedAmount: num(p.unappliedAmount) })),
    returns: returns.map((r) => ({ ...r, subtotal: num(r.subtotal), taxAmount: num(r.taxAmount), totalCredit: num(r.totalCredit), appliedAmount: num(r.appliedAmount) })),
    bankRequests,
  };
}

export async function createVendor(
  companyId: string,
  input: {
    vendorCode?: string | null;
    companyName: string;
    nameKm?: string | null;
    contactPerson?: string | null;
    phone?: string | null;
    email?: string | null;
    address?: string | null;
    taxId?: string | null;
    paymentTermsDays?: number;
    currency?: string;
    bankName?: string | null;
    bankAccountName?: string | null;
    bankAccountNumber?: string | null;
    paymentQrData?: string | null;
    openingBalance?: number;
    creditLimit?: number;
    defaultCategory?: string;
    defaultExpenseAccountCode?: string | null;
    leadTimeDays?: number;
    notes?: string | null;
  },
  actor: ProcurementActor,
) {
  const code =
    input.vendorCode?.trim().toUpperCase() ||
    (await nextDocumentNumber(companyId, 'VENDOR', 'VND'));
  const created = await prisma.vendor.create({
    data: {
      companyId,
      vendorCode: code,
      companyName: input.companyName.trim(),
      nameKm: input.nameKm?.trim() || null,
      contactPerson: input.contactPerson?.trim() || null,
      phone: input.phone?.trim() || null,
      email: input.email?.trim() || null,
      address: input.address?.trim() || null,
      taxId: input.taxId?.trim() || null,
      paymentTermsDays: input.paymentTermsDays ?? 30,
      currency: input.currency ?? 'USD',
      bankName: input.bankName?.trim() || null,
      bankAccountName: input.bankAccountName?.trim() || null,
      bankAccountNumber: input.bankAccountNumber?.trim() || null,
      paymentQrData: input.paymentQrData?.trim() || null,
      openingBalance: input.openingBalance ?? 0,
      creditLimit: input.creditLimit ?? 0,
      defaultCategory: input.defaultCategory ?? 'EXPENSE',
      defaultExpenseAccountCode: input.defaultExpenseAccountCode?.trim() || null,
      leadTimeDays: input.leadTimeDays ?? 3,
      notes: input.notes?.trim() || null,
      createdById: actor.id,
      createdByName: actor.name,
    },
  });
  return { ...created, openingBalance: num(created.openingBalance), creditLimit: num(created.creditLimit) };
}

export async function updateVendor(
  companyId: string,
  vendorId: string,
  input: Partial<{
    companyName: string;
    nameKm: string | null;
    contactPerson: string | null;
    phone: string | null;
    email: string | null;
    address: string | null;
    taxId: string | null;
    paymentTermsDays: number;
    currency: string;
    bankName: string | null;
    bankAccountName: string | null;
    bankAccountNumber: string | null;
    paymentQrData: string | null;
    openingBalance: number;
    creditLimit: number;
    defaultCategory: string;
    defaultExpenseAccountCode: string | null;
    leadTimeDays: number;
    status: string;
    notes: string | null;
    bankChangeReason: string | null;
  }>,
  actor: ProcurementActor,
) {
  const existing = await prisma.vendor.findFirst({ where: { companyId, id: vendorId } });
  if (!existing) throw new HttpError(404, 'Vendor not found');

  const bankChanged =
    (input.bankName !== undefined && input.bankName !== existing.bankName) ||
    (input.bankAccountName !== undefined && input.bankAccountName !== existing.bankAccountName) ||
    (input.bankAccountNumber !== undefined && input.bankAccountNumber !== existing.bankAccountNumber) ||
    (input.paymentQrData !== undefined && input.paymentQrData !== existing.paymentQrData);

  const settings = await getProcurementSettings(companyId);
  let bankChangeRequest = null;
  const { bankChangeReason, bankName, bankAccountName, bankAccountNumber, paymentQrData, ...safeFields } = input;

  if (bankChanged && settings.requireBankChangeApproval && !actor.isManager) {
    bankChangeRequest = await prisma.vendorBankChangeRequest.create({
      data: {
        companyId,
        vendorId,
        bankName: bankName ?? existing.bankName,
        bankAccountName: bankAccountName ?? existing.bankAccountName,
        bankAccountNo: bankAccountNumber ?? existing.bankAccountNumber,
        paymentQrData: paymentQrData ?? existing.paymentQrData,
        reason: bankChangeReason?.trim() || 'Requested bank detail update',
        requestedById: actor.id,
        requestedByName: actor.name,
      },
    });
  }

  const updated = await prisma.vendor.update({
    where: { id: vendorId },
    data: {
      ...safeFields,
      ...(!bankChangeRequest
        ? {
            ...(bankName !== undefined ? { bankName } : {}),
            ...(bankAccountName !== undefined ? { bankAccountName } : {}),
            ...(bankAccountNumber !== undefined ? { bankAccountNumber } : {}),
            ...(paymentQrData !== undefined ? { paymentQrData } : {}),
          }
        : {}),
    },
  });

  return {
    vendor: { ...updated, openingBalance: num(updated.openingBalance), creditLimit: num(updated.creditLimit) },
    bankChangeRequest,
  };
}

export async function decideBankChangeRequest(companyId: string, requestId: string, approve: boolean, actor: ProcurementActor) {
  if (!actor.isManager) throw new HttpError(403, 'Manager permission required to approve vendor bank changes');
  const reqRow = await prisma.vendorBankChangeRequest.findFirst({ where: { companyId, id: requestId } });
  if (!reqRow) throw new HttpError(404, 'Bank change request not found');
  if (reqRow.status !== 'PENDING') throw new HttpError(409, 'Request already decided');
  const settings = await getProcurementSettings(companyId);
  if (settings.blockSelfApproval && reqRow.requestedById === actor.id) {
    throw new HttpError(403, 'Segregation of duties: you cannot approve your own bank detail change request');
  }
  const updatedReq = await prisma.$transaction(async (tx) => {
    if (approve) {
      await tx.vendor.update({
        where: { id: reqRow.vendorId },
        data: {
          bankName: reqRow.bankName,
          bankAccountName: reqRow.bankAccountName,
          bankAccountNumber: reqRow.bankAccountNo,
          paymentQrData: reqRow.paymentQrData,
        },
      });
    }
    return tx.vendorBankChangeRequest.update({
      where: { id: requestId },
      data: { status: approve ? 'APPROVED' : 'REJECTED', decidedById: actor.id, decidedByName: actor.name, decidedAt: new Date() },
    });
  });
  return updatedReq;
}

/* ───────────────────────── Purchase Requests & Approvals ───────────────────────── */

export async function listPurchaseRequests(companyId: string, status?: string) {
  const rows = await prisma.purchaseRequest.findMany({
    where: { companyId, ...(status ? { status } : {}) },
    include: { lines: true },
    orderBy: { createdAt: 'desc' },
    take: 150,
  });
  return rows.map((r) => ({
    ...r,
    estimatedTotal: num(r.estimatedTotal),
    lines: r.lines.map((l) => ({ ...l, estimatedPrice: num(l.estimatedPrice), lineTotal: num(l.lineTotal) })),
  }));
}

export async function createPurchaseRequest(
  companyId: string,
  input: {
    purchaseType: string;
    department?: string | null;
    vendorId?: string | null;
    vendorName?: string | null;
    warehouseId?: string | null;
    neededBy?: string | null;
    notes?: string | null;
    items: { productId?: string | null; description: string; sku?: string | null; unit?: string; quantity: number; estimatedPrice: number }[];
  },
  actor: ProcurementActor,
) {
  const reqNumber = await nextDocumentNumber(companyId, 'PR', 'PR');
  let vendorName = input.vendorName?.trim() || null;
  if (input.vendorId && !vendorName) {
    const v = await prisma.vendor.findFirst({ where: { companyId, id: input.vendorId }, select: { companyName: true } });
    vendorName = v?.companyName ?? null;
  }
  const estimatedTotal = r2(input.items.reduce((s, i) => s + i.quantity * i.estimatedPrice, 0));
  const check = await needsProcurementApproval(companyId, estimatedTotal, input.purchaseType, input.department);
  const autoApprove = !check.required && actor.isManager;

  const created = await prisma.purchaseRequest.create({
    data: {
      companyId,
      requestNumber: reqNumber,
      purchaseType: input.purchaseType,
      department: input.department?.trim() || null,
      vendorId: input.vendorId || null,
      vendorName,
      warehouseId: input.warehouseId || null,
      neededBy: input.neededBy ? new Date(`${input.neededBy}T00:00:00.000Z`) : null,
      estimatedTotal,
      status: autoApprove ? 'APPROVED' : 'PENDING',
      notes: input.notes?.trim() || null,
      requesterId: actor.id,
      requesterName: actor.name,
      approverId: autoApprove ? actor.id : null,
      approverName: autoApprove ? actor.name : null,
      approvedAt: autoApprove ? new Date() : null,
      approvalHistory: [
        {
          action: autoApprove ? 'AUTO_APPROVED' : 'SUBMITTED',
          actorName: actor.name,
          at: new Date().toISOString(),
          note: check.rules.length ? `Approval rules: ${check.rules.join(', ')}` : 'Submitted for review',
        },
      ] as Prisma.InputJsonValue,
      lines: {
        create: input.items.map((i) => ({
          productId: i.productId || null,
          description: i.description.trim(),
          sku: i.sku?.trim() || null,
          unit: i.unit?.trim() || 'pcs',
          quantity: i.quantity,
          estimatedPrice: i.estimatedPrice,
          lineTotal: r2(i.quantity * i.estimatedPrice),
        })),
      },
    },
    include: { lines: true },
  });
  return {
    ...created,
    estimatedTotal: num(created.estimatedTotal),
    lines: created.lines.map((l) => ({ ...l, estimatedPrice: num(l.estimatedPrice), lineTotal: num(l.lineTotal) })),
  };
}

export async function decidePurchaseRequest(
  companyId: string,
  requestId: string,
  decision: { approve: boolean; reason?: string | null },
  actor: ProcurementActor,
) {
  if (!actor.isManager) throw new HttpError(403, 'Manager permission required to approve purchase requests');
  const pr = await prisma.purchaseRequest.findFirst({ where: { companyId, id: requestId }, include: { lines: true } });
  if (!pr) throw new HttpError(404, 'Purchase request not found');
  if (pr.status !== 'PENDING' && pr.status !== 'DRAFT') throw new HttpError(409, `Purchase request is already ${pr.status}`);

  const settings = await getProcurementSettings(companyId);
  if (decision.approve && settings.blockSelfApproval && pr.requesterId === actor.id) {
    throw new HttpError(403, 'Segregation of duties: you cannot approve your own purchase request');
  }

  const prevHistory = Array.isArray(pr.approvalHistory) ? (pr.approvalHistory as Record<string, unknown>[]) : [];
  const nextHistory = [
    ...prevHistory,
    {
      action: decision.approve ? 'APPROVED' : 'REJECTED',
      actorName: actor.name,
      at: new Date().toISOString(),
      note: decision.reason?.trim() || null,
    },
  ];

  const updated = await prisma.purchaseRequest.update({
    where: { id: requestId },
    data: {
      status: decision.approve ? 'APPROVED' : 'REJECTED',
      rejectReason: decision.approve ? null : decision.reason?.trim() || 'Rejected by manager',
      approverId: actor.id,
      approverName: actor.name,
      approvedAt: new Date(),
      approvalHistory: nextHistory as Prisma.InputJsonValue,
    },
    include: { lines: true },
  });
  return {
    ...updated,
    estimatedTotal: num(updated.estimatedTotal),
    lines: updated.lines.map((l) => ({ ...l, estimatedPrice: num(l.estimatedPrice), lineTotal: num(l.lineTotal) })),
  };
}

/* ───────────────────────── Vendor Quotations (RFQ & Weighted Scoring) ───────────────────────── */

export async function listRfqs(companyId: string) {
  const rows = await prisma.vendorRfq.findMany({
    where: { companyId },
    include: { quotes: { include: { lines: true }, orderBy: { weightedScore: 'desc' } } },
    orderBy: { createdAt: 'desc' },
    take: 80,
  });
  return rows.map((r) => ({
    ...r,
    quotes: r.quotes.map((q) => ({
      ...q,
      subtotal: num(q.subtotal),
      discountAmount: num(q.discountAmount),
      taxAmount: num(q.taxAmount),
      deliveryFee: num(q.deliveryFee),
      totalAmount: num(q.totalAmount),
      lines: q.lines.map((l) => ({ ...l, unitPrice: num(l.unitPrice), lineTotal: num(l.lineTotal) })),
    })),
  }));
}

export async function createRfq(
  companyId: string,
  input: { title: string; purchaseRequestId?: string | null; deadline?: string | null; notes?: string | null },
  actor: ProcurementActor,
) {
  const rfqNumber = await nextDocumentNumber(companyId, 'RFQ', 'RFQ');
  return prisma.vendorRfq.create({
    data: {
      companyId,
      rfqNumber,
      title: input.title.trim(),
      purchaseRequestId: input.purchaseRequestId || null,
      deadline: input.deadline ? new Date(`${input.deadline}T00:00:00.000Z`) : null,
      notes: input.notes?.trim() || null,
      createdByName: actor.name,
    },
    include: { quotes: { include: { lines: true } } },
  });
}

async function recomputeRfqScores(companyId: string, rfqId: string) {
  const [settings, quotes] = await Promise.all([
    getProcurementSettings(companyId),
    prisma.vendorQuote.findMany({ where: { companyId, rfqId } }),
  ]);
  if (!quotes.length) return;

  const totals = quotes.map((q) => Math.max(0.01, num(q.totalAmount)));
  const minPrice = Math.min(...totals);
  const leads = quotes.map((q) => Math.max(1, q.leadTimeDays));
  const minLead = Math.min(...leads);
  const maxTerms = Math.max(1, ...quotes.map((q) => q.paymentTermsDays));
  const totalWeight = Math.max(1, settings.rfqPriceWeight + settings.rfqLeadTimeWeight + settings.rfqTermsWeight + settings.rfqHistoryWeight);

  for (const q of quotes) {
    const priceScore = (minPrice / Math.max(0.01, num(q.totalAmount))) * 100;
    const leadScore = (minLead / Math.max(1, q.leadTimeDays)) * 100;
    const termsScore = (Math.max(0, q.paymentTermsDays) / maxTerms) * 100;
    const qualityScore = Math.min(100, Math.max(0, (q.qualityScore / 5) * 100));
    const weighted =
      (priceScore * settings.rfqPriceWeight +
        leadScore * settings.rfqLeadTimeWeight +
        termsScore * settings.rfqTermsWeight +
        qualityScore * settings.rfqHistoryWeight) /
      totalWeight;
    await prisma.vendorQuote.update({ where: { id: q.id }, data: { weightedScore: Math.round(weighted * 10) / 10 } });
  }
}

export async function addVendorQuote(
  companyId: string,
  rfqId: string,
  input: {
    vendorId: string;
    discountAmount?: number;
    taxAmount?: number;
    deliveryFee?: number;
    leadTimeDays?: number;
    paymentTermsDays?: number;
    qualityScore?: number;
    notes?: string | null;
    lines: { productId?: string | null; description: string; quantity: number; unitPrice: number }[];
  },
) {
  const [rfq, vendor] = await Promise.all([
    prisma.vendorRfq.findFirst({ where: { companyId, id: rfqId } }),
    prisma.vendor.findFirst({ where: { companyId, id: input.vendorId } }),
  ]);
  if (!rfq) throw new HttpError(404, 'RFQ not found');
  if (!vendor) throw new HttpError(404, 'Vendor not found');

  const subtotal = r2(input.lines.reduce((s, l) => s + l.quantity * l.unitPrice, 0));
  const discount = r2(input.discountAmount ?? 0);
  const tax = r2(input.taxAmount ?? 0);
  const delivery = r2(input.deliveryFee ?? 0);
  const totalAmount = r2(Math.max(0, subtotal - discount + tax + delivery));

  await prisma.vendorQuote.create({
    data: {
      rfqId,
      companyId,
      vendorId: vendor.id,
      vendorName: vendor.companyName,
      subtotal,
      discountAmount: discount,
      taxAmount: tax,
      deliveryFee: delivery,
      totalAmount,
      leadTimeDays: input.leadTimeDays ?? vendor.leadTimeDays ?? 3,
      paymentTermsDays: input.paymentTermsDays ?? vendor.paymentTermsDays ?? 30,
      qualityScore: input.qualityScore ?? vendor.rating ?? 4.0,
      notes: input.notes?.trim() || null,
      lines: {
        create: input.lines.map((l) => ({
          productId: l.productId || null,
          description: l.description.trim(),
          quantity: l.quantity,
          unitPrice: l.unitPrice,
          lineTotal: r2(l.quantity * l.unitPrice),
        })),
      },
    },
  });
  await prisma.vendorRfq.update({ where: { id: rfqId }, data: { status: 'EVALUATING' } });
  await recomputeRfqScores(companyId, rfqId);
  const all = await listRfqs(companyId);
  return all.find((r) => r.id === rfqId)!;
}
