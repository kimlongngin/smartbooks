import { Router, type Request } from 'express';
import { z } from 'zod';
import { ah, parse, audit } from '../lib/core';
import { isAdmin, requireAuth } from '../middleware/auth';
import { assertCompanyRole, resolveActiveCompany } from '../middleware/company';
import {
  addVendorQuote,
  createApprovalRule,
  createPurchaseRequest,
  createRfq,
  createVendor,
  decideBankChangeRequest,
  decidePurchaseRequest,
  deleteApprovalRule,
  getProcurementSettings,
  getVendorDetail,
  listApprovalRules,
  listPurchaseRequests,
  listRfqs,
  listVendors,
  saveProcurementSettings,
  updateVendor,
  type ProcurementActor,
} from '../lib/procurementService';
import {
  awardQuoteToPo,
  convertRequestToPo,
  createProcurementBill,
  createPurchaseOrder,
  createPurchaseReturn,
  createVendorPayment,
  executeSmartPurchase,
  extractBillDraftFromText,
  getProcurementAiInsights,
  getProcurementOverview,
  listGoodsReceipts,
  listProcurementBills,
  listPurchaseOrders,
  listPurchaseReturns,
  listVendorPayments,
  overrideThreeWayMatch,
  receiveGoodsAgainstPo,
  runThreeWayMatch,
  updatePurchaseOrderStatus,
} from '../lib/procurementExecutionService';
import {
  billForReceivedItems,
  billTracker,
  billsToPay,
  enterBill,
  payBills,
  payablesByVendor,
  unbilledReceipts,
  vendorCenter,
  vendorTransactions,
} from '../lib/vendorFlow';

/**
 * Smart Procurement & Accounts Payable API mounted at /api/v1/procurement.
 * Enforces company isolation, RBAC, segregation of duties, and audit logging.
 */
export const procurementRouter = Router();
procurementRouter.use(requireAuth);

async function ctxOf(req: Request, minRole: 'VIEWER' | 'MEMBER' | 'ADMIN' = 'MEMBER') {
  const company = (await resolveActiveCompany(req, { required: true }))!;
  assertCompanyRole(req, company, minRole);
  const actor: ProcurementActor = {
    id: req.user!.id,
    name: req.user!.name,
    isManager: isAdmin(req) || company.role === 'OWNER' || company.role === 'ADMIN',
  };
  return { company, companyId: company.id, actor };
}

const optStr = (max = 300) => z.string().trim().max(max).optional().nullable();
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable();

/* ── Overview, Reports & AI Insights ── */
procurementRouter.get('/overview', ah(async (req, res) => {
  const { companyId } = await ctxOf(req, 'VIEWER');
  res.json(await getProcurementOverview(companyId));
}));

procurementRouter.get('/ai-insights', ah(async (req, res) => {
  const { companyId } = await ctxOf(req, 'VIEWER');
  res.json(await getProcurementAiInsights(companyId));
}));

/* ── Smart Purchase Wizard ── */
procurementRouter.post('/smart-purchase', ah(async (req, res) => {
  const { companyId, actor } = await ctxOf(req, 'MEMBER');
  const body = parse(
    z.object({
      purchaseType: z.enum(['INVENTORY', 'EXPENSE', 'SERVICE', 'FIXED_ASSET']),
      vendorId: z.string().uuid().optional().nullable(),
      vendorName: z.string().trim().min(1).max(160),
      warehouseId: z.string().uuid().optional().nullable(),
      paymentMode: z.enum(['IMMEDIATE', 'CREDIT', 'PARTIAL', 'ADVANCE']),
      paymentMethod: z.enum(['CASH', 'BANK_TRANSFER', 'KHQR', 'CHECK']).optional(),
      paidNowAmount: z.number().min(0).optional(),
      receiveNow: z.boolean().optional(),
      vendorInvoiceRef: optStr(100),
      taxRatePct: z.number().min(0).max(50).optional(),
      dueDate: ymd,
      notes: optStr(600),
      items: z
        .array(
          z.object({
            productId: z.string().uuid().optional().nullable(),
            sku: optStr(60),
            description: z.string().trim().min(1).max(200),
            quantity: z.number().int().min(1),
            unitPrice: z.number().min(0),
          }),
        )
        .min(1)
        .max(100),
    }),
    req.body,
  );
  const result = await executeSmartPurchase(companyId, body, actor);
  await audit(req, 'procurement.smart_purchase', 'purchase', result.bill?.id ?? result.po?.id ?? null, {
    companyId,
    flow: result.flow,
    purchaseType: body.purchaseType,
    vendorName: body.vendorName,
  });
  res.status(201).json(result);
}));

/* ── Vendors Master Data & Bank Change Approvals ── */
procurementRouter.get('/vendors', ah(async (req, res) => {
  const { companyId } = await ctxOf(req, 'VIEWER');
  const q = typeof req.query.q === 'string' ? req.query.q : undefined;
  const status = typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined;
  res.json({ items: await listVendors(companyId, q, status) });
}));

procurementRouter.get('/vendors/:id', ah(async (req, res) => {
  const { companyId } = await ctxOf(req, 'VIEWER');
  res.json(await getVendorDetail(companyId, req.params.id));
}));

procurementRouter.post('/vendors', ah(async (req, res) => {
  const { companyId, actor } = await ctxOf(req, 'MEMBER');
  const body = parse(
    z.object({
      vendorCode: optStr(40),
      companyName: z.string().trim().min(1).max(160),
      nameKm: optStr(160),
      contactPerson: optStr(120),
      phone: optStr(60),
      email: optStr(120),
      address: optStr(300),
      taxId: optStr(60),
      paymentTermsDays: z.number().int().min(0).max(365).optional(),
      currency: z.enum(['USD', 'KHR']).optional(),
      bankName: optStr(120),
      bankAccountName: optStr(120),
      bankAccountNumber: optStr(80),
      paymentQrData: optStr(500),
      openingBalance: z.number().min(0).optional(),
      creditLimit: z.number().min(0).optional(),
      defaultCategory: optStr(40),
      defaultExpenseAccountCode: optStr(20),
      leadTimeDays: z.number().int().min(0).max(180).optional(),
      notes: optStr(600),
    }),
    req.body,
  );
  const vendor = await createVendor(companyId, { ...body, defaultCategory: body.defaultCategory ?? undefined }, actor);
  await audit(req, 'procurement.vendor.create', 'vendor', vendor.id, { companyId, companyName: vendor.companyName });
  res.status(201).json({ vendor });
}));

procurementRouter.patch('/vendors/:id', ah(async (req, res) => {
  const { companyId, actor } = await ctxOf(req, 'MEMBER');
  const body = parse(
    z.object({
      companyName: z.string().trim().min(1).max(160).optional(),
      nameKm: optStr(160),
      contactPerson: optStr(120),
      phone: optStr(60),
      email: optStr(120),
      address: optStr(300),
      taxId: optStr(60),
      paymentTermsDays: z.number().int().min(0).max(365).optional(),
      bankName: optStr(120),
      bankAccountName: optStr(120),
      bankAccountNumber: optStr(80),
      paymentQrData: optStr(500),
      creditLimit: z.number().min(0).optional(),
      defaultCategory: z.string().trim().max(40).optional(),
      defaultExpenseAccountCode: optStr(20),
      leadTimeDays: z.number().int().min(0).max(180).optional(),
      status: z.enum(['ACTIVE', 'INACTIVE', 'BLOCKED']).optional(),
      notes: optStr(600),
      bankChangeReason: optStr(300),
    }),
    req.body,
  );
  const out = await updateVendor(companyId, req.params.id, body, actor);
  await audit(req, 'procurement.vendor.update', 'vendor', req.params.id, { companyId, bankRequestId: out.bankChangeRequest?.id ?? null });
  res.json(out);
}));

procurementRouter.post('/vendors/bank-requests/:id/decide', ah(async (req, res) => {
  const { companyId, actor } = await ctxOf(req, 'ADMIN');
  const body = parse(z.object({ approve: z.boolean() }), req.body);
  const result = await decideBankChangeRequest(companyId, req.params.id, body.approve, actor);
  await audit(req, 'procurement.vendor.bank_decide', 'vendor_bank_change_request', req.params.id, { companyId, approve: body.approve });
  res.json({ request: result });
}));

/* ── Purchase Requests & Approvals ── */
procurementRouter.get('/requests', ah(async (req, res) => {
  const { companyId } = await ctxOf(req, 'VIEWER');
  const status = typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined;
  res.json({ items: await listPurchaseRequests(companyId, status) });
}));

procurementRouter.post('/requests', ah(async (req, res) => {
  const { companyId, actor } = await ctxOf(req, 'MEMBER');
  const body = parse(
    z.object({
      purchaseType: z.enum(['INVENTORY', 'EXPENSE', 'SERVICE', 'FIXED_ASSET']).default('INVENTORY'),
      department: optStr(80),
      vendorId: z.string().uuid().optional().nullable(),
      vendorName: optStr(160),
      warehouseId: z.string().uuid().optional().nullable(),
      neededBy: ymd,
      notes: optStr(600),
      items: z
        .array(
          z.object({
            productId: z.string().uuid().optional().nullable(),
            description: z.string().trim().min(1).max(200),
            sku: optStr(60),
            unit: optStr(30),
            quantity: z.number().int().min(1),
            estimatedPrice: z.number().min(0),
          }),
        )
        .min(1)
        .max(100),
    }),
    req.body,
  );
  const pr = await createPurchaseRequest(
    companyId,
    { ...body, items: body.items.map((i) => ({ ...i, unit: i.unit ?? undefined })) },
    actor,
  );
  await audit(req, 'procurement.pr.create', 'purchase_request', pr.id, { companyId, requestNumber: pr.requestNumber });
  res.status(201).json({ request: pr });
}));

procurementRouter.post('/requests/:id/decide', ah(async (req, res) => {
  const { companyId, actor } = await ctxOf(req, 'ADMIN');
  const body = parse(z.object({ approve: z.boolean(), reason: optStr(300) }), req.body);
  const pr = await decidePurchaseRequest(companyId, req.params.id, body, actor);
  await audit(req, 'procurement.pr.decide', 'purchase_request', pr.id, { companyId, approve: body.approve });
  res.json({ request: pr });
}));

procurementRouter.post('/requests/:id/to-po', ah(async (req, res) => {
  const { companyId, actor } = await ctxOf(req, 'MEMBER');
  const body = parse(z.object({ vendorId: z.string().uuid().optional().nullable() }), req.body ?? {});
  const po = await convertRequestToPo(companyId, req.params.id, actor, body.vendorId);
  await audit(req, 'procurement.pr.to_po', 'purchase_order', po.id, { companyId, poNumber: po.poNumber });
  res.status(201).json({ purchaseOrder: po });
}));

/* ── Vendor Quotations (RFQ) ── */
procurementRouter.get('/rfqs', ah(async (req, res) => {
  const { companyId } = await ctxOf(req, 'VIEWER');
  res.json({ items: await listRfqs(companyId) });
}));

procurementRouter.post('/rfqs', ah(async (req, res) => {
  const { companyId, actor } = await ctxOf(req, 'MEMBER');
  const body = parse(z.object({ title: z.string().trim().min(1).max(200), purchaseRequestId: z.string().uuid().optional().nullable(), deadline: ymd, notes: optStr(600) }), req.body);
  const rfq = await createRfq(companyId, body, actor);
  res.status(201).json({ rfq });
}));

procurementRouter.post('/rfqs/:id/quotes', ah(async (req, res) => {
  const { companyId } = await ctxOf(req, 'MEMBER');
  const body = parse(
    z.object({
      vendorId: z.string().uuid(),
      discountAmount: z.number().min(0).optional(),
      taxAmount: z.number().min(0).optional(),
      deliveryFee: z.number().min(0).optional(),
      leadTimeDays: z.number().int().min(0).max(180).optional(),
      paymentTermsDays: z.number().int().min(0).max(365).optional(),
      qualityScore: z.number().min(1).max(5).optional(),
      notes: optStr(400),
      lines: z.array(z.object({ productId: z.string().uuid().optional().nullable(), description: z.string().trim().min(1).max(200), quantity: z.number().int().min(1), unitPrice: z.number().min(0) })).min(1),
    }),
    req.body,
  );
  const rfq = await addVendorQuote(companyId, req.params.id, body);
  res.status(201).json({ rfq });
}));

procurementRouter.post('/rfqs/:id/award/:quoteId', ah(async (req, res) => {
  const { companyId, actor } = await ctxOf(req, 'ADMIN');
  const po = await awardQuoteToPo(companyId, req.params.id, req.params.quoteId, actor);
  await audit(req, 'procurement.rfq.award', 'purchase_order', po.id, { companyId, rfqId: req.params.id, poNumber: po.poNumber });
  res.status(201).json({ purchaseOrder: po });
}));

/* ── Purchase Orders ── */
procurementRouter.get('/purchase-orders', ah(async (req, res) => {
  const { companyId } = await ctxOf(req, 'VIEWER');
  const status = typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined;
  const vendorId = typeof req.query.vendorId === 'string' && req.query.vendorId ? req.query.vendorId : undefined;
  res.json({ items: await listPurchaseOrders(companyId, status, vendorId) });
}));

procurementRouter.post('/purchase-orders', ah(async (req, res) => {
  const { companyId, actor } = await ctxOf(req, 'MEMBER');
  const body = parse(
    z.object({
      vendorId: z.string().uuid().optional().nullable(),
      vendorName: z.string().trim().min(1).max(160),
      warehouseId: z.string().uuid().optional().nullable(),
      purchaseType: z.enum(['INVENTORY', 'EXPENSE', 'SERVICE', 'FIXED_ASSET']).optional(),
      expectedDate: ymd,
      taxRatePct: z.number().min(0).max(50).optional(),
      deliveryFee: z.number().min(0).optional(),
      notes: optStr(600),
      items: z.array(z.object({ productId: z.string().uuid().optional().nullable(), sku: optStr(60), description: z.string().trim().min(1).max(200), unit: optStr(30), orderedQty: z.number().int().min(1), unitPrice: z.number().min(0) })).min(1),
    }),
    req.body,
  );
  const po = await createPurchaseOrder(companyId, { ...body, items: body.items.map((i) => ({ ...i, unit: i.unit ?? undefined })) }, actor);
  await audit(req, 'procurement.po.create', 'purchase_order', po.id, { companyId, poNumber: po.poNumber });
  res.status(201).json({ purchaseOrder: po });
}));

procurementRouter.patch('/purchase-orders/:id/status', ah(async (req, res) => {
  const { companyId, actor } = await ctxOf(req, 'MEMBER');
  const body = parse(z.object({ status: z.enum(['APPROVED', 'SENT', 'CLOSED', 'CANCELLED']) }), req.body);
  const po = await updatePurchaseOrderStatus(companyId, req.params.id, body.status, actor);
  await audit(req, 'procurement.po.status', 'purchase_order', po.id, { companyId, status: body.status });
  res.json({ purchaseOrder: po });
}));

/* ── Goods Receipts (GRN + GRNI) ── */
procurementRouter.get('/receipts', ah(async (req, res) => {
  const { companyId } = await ctxOf(req, 'VIEWER');
  res.json({ items: await listGoodsReceipts(companyId) });
}));

procurementRouter.post('/receipts', ah(async (req, res) => {
  const { companyId, actor } = await ctxOf(req, 'MEMBER');
  const body = parse(
    z.object({
      purchaseOrderId: z.string().uuid().optional().nullable(),
      vendorId: z.string().uuid().optional().nullable(),
      supplierName: optStr(160),
      warehouseId: z.string().uuid().optional().nullable(),
      notes: optStr(600),
      idempotencyKey: optStr(120),
      postGrni: z.boolean().optional(),
      lines: z
        .array(
          z.object({
            poLineId: z.string().uuid().optional().nullable(),
            productId: z.string().uuid(),
            quantity: z.number().int().min(0),
            rejectedQty: z.number().int().min(0).optional(),
            rejectReason: optStr(200),
            unitCost: z.number().min(0).optional().nullable(),
            batchNumber: optStr(60),
            serialNumber: optStr(80),
            expiryDate: ymd,
          }),
        )
        .min(1),
    }),
    req.body,
  );
  const receipt = await receiveGoodsAgainstPo(companyId, body, actor);
  await audit(req, 'procurement.grn.create', 'goods_receipt', receipt.id, { companyId, receiptNumber: receipt.receiptNumber });
  res.status(201).json({ receipt });
}));

/* ── Vendor Bills, OCR Draft & Three-Way Matching ── */
procurementRouter.get('/bills', ah(async (req, res) => {
  const { companyId } = await ctxOf(req, 'VIEWER');
  const status = typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined;
  const vendorId = typeof req.query.vendorId === 'string' && req.query.vendorId ? req.query.vendorId : undefined;
  res.json({ items: await listProcurementBills(companyId, status, vendorId) });
}));

procurementRouter.post('/bills', ah(async (req, res) => {
  const { companyId, actor } = await ctxOf(req, 'MEMBER');
  const body = parse(
    z.object({
      vendorId: z.string().uuid().optional().nullable(),
      supplierName: z.string().trim().min(1).max(160),
      supplierPhone: optStr(60),
      vendorInvoiceRef: optStr(100),
      purchaseOrderId: z.string().uuid().optional().nullable(),
      goodsReceiptId: z.string().uuid().optional().nullable(),
      purchaseType: z.enum(['INVENTORY', 'EXPENSE', 'SERVICE', 'FIXED_ASSET']).optional(),
      category: optStr(40),
      billDate: ymd,
      dueDate: ymd,
      taxRatePct: z.number().min(0).max(50).optional(),
      isRecurring: z.boolean().optional(),
      recurringFreq: optStr(20),
      notes: optStr(600),
      asDraft: z.boolean().optional(),
      lines: z.array(z.object({ poLineId: z.string().uuid().optional().nullable(), productId: z.string().uuid().optional().nullable(), description: z.string().trim().min(1).max(200), quantity: z.number().int().min(1), unitPrice: z.number().min(0) })).min(1),
    }),
    req.body,
  );
  const out = await createProcurementBill(companyId, { ...body, category: body.category ?? undefined }, actor);
  await audit(req, 'procurement.bill.create', 'supplier_bill', out.bill.id, { companyId, billNumber: out.bill.billNumber });
  res.status(201).json(out);
}));

procurementRouter.post('/bills/extract-draft', ah(async (req, res) => {
  await ctxOf(req, 'MEMBER');
  const body = parse(z.object({ rawText: z.string().trim().min(3).max(8000) }), req.body);
  res.json(await extractBillDraftFromText(body.rawText));
}));

procurementRouter.post('/bills/:id/match', ah(async (req, res) => {
  const { companyId } = await ctxOf(req, 'MEMBER');
  res.json({ match: await runThreeWayMatch(companyId, req.params.id) });
}));

procurementRouter.post('/bills/:id/match-override', ah(async (req, res) => {
  const { companyId, actor } = await ctxOf(req, 'ADMIN');
  const resOut = await overrideThreeWayMatch(companyId, req.params.id, actor);
  await audit(req, 'procurement.match.override', 'supplier_bill', req.params.id, { companyId });
  res.json(resOut);
}));

/* ── Vendor Payments (Single / Bulk / Advance) ── */
procurementRouter.get('/payments', ah(async (req, res) => {
  const { companyId } = await ctxOf(req, 'VIEWER');
  const vendorId = typeof req.query.vendorId === 'string' && req.query.vendorId ? req.query.vendorId : undefined;
  res.json({ items: await listVendorPayments(companyId, vendorId) });
}));

procurementRouter.post('/payments', ah(async (req, res) => {
  const { companyId, actor } = await ctxOf(req, 'ADMIN');
  const body = parse(
    z.object({
      vendorId: z.string().uuid().optional().nullable(),
      vendorName: z.string().trim().min(1).max(160),
      method: z.enum(['CASH', 'BANK_TRANSFER', 'KHQR', 'CHECK']).default('BANK_TRANSFER'),
      reference: optStr(120),
      paymentDate: ymd,
      amount: z.number().positive(),
      discountTaken: z.number().min(0).optional(),
      isAdvance: z.boolean().optional(),
      notes: optStr(400),
      idempotencyKey: optStr(120),
      allocations: z.array(z.object({ billId: z.string().uuid(), amount: z.number().positive() })).optional(),
    }),
    req.body,
  );
  const payment = await createVendorPayment(companyId, body, actor);
  await audit(req, 'procurement.payment.create', 'vendor_payment', payment.id, { companyId, paymentNumber: payment.paymentNumber, amount: body.amount });
  res.status(201).json({ payment });
}));

/* ── Purchase Returns & Vendor Credits ── */
procurementRouter.get('/returns', ah(async (req, res) => {
  const { companyId } = await ctxOf(req, 'VIEWER');
  res.json({ items: await listPurchaseReturns(companyId) });
}));

procurementRouter.post('/returns', ah(async (req, res) => {
  const { companyId, actor } = await ctxOf(req, 'MEMBER');
  const body = parse(
    z.object({
      vendorId: z.string().uuid().optional().nullable(),
      vendorName: z.string().trim().min(1).max(160),
      purchaseOrderId: z.string().uuid().optional().nullable(),
      billId: z.string().uuid().optional().nullable(),
      warehouseId: z.string().uuid().optional().nullable(),
      reason: optStr(400),
      taxRatePct: z.number().min(0).max(50).optional(),
      lines: z.array(z.object({ poLineId: z.string().uuid().optional().nullable(), productId: z.string().uuid().optional().nullable(), description: z.string().trim().min(1).max(200), quantity: z.number().int().min(1), unitCost: z.number().min(0) })).min(1),
    }),
    req.body,
  );
  const ret = await createPurchaseReturn(companyId, body, actor);
  await audit(req, 'procurement.return.create', 'purchase_return', ret.id, { companyId, returnNumber: ret.returnNumber });
  res.status(201).json({ purchaseReturn: ret });
}));

/* ── Settings & Approval Rules ── */
procurementRouter.get('/settings', ah(async (req, res) => {
  const { companyId } = await ctxOf(req, 'VIEWER');
  const [settings, rules] = await Promise.all([getProcurementSettings(companyId), listApprovalRules(companyId)]);
  res.json({ settings, rules });
}));

procurementRouter.put('/settings', ah(async (req, res) => {
  const { companyId, actor } = await ctxOf(req, 'ADMIN');
  const body = parse(
    z.object({
      requireApprovalAboveUsd: z.number().min(0).optional(),
      blockSelfApproval: z.boolean().optional(),
      qtyTolerancePct: z.number().min(0).max(100).optional(),
      priceTolerancePct: z.number().min(0).max(100).optional(),
      enableGrniPosting: z.boolean().optional(),
      requireBankChangeApproval: z.boolean().optional(),
      defaultPaymentTermsDays: z.number().int().min(0).max(365).optional(),
      rfqPriceWeight: z.number().int().min(0).max(100).optional(),
      rfqLeadTimeWeight: z.number().int().min(0).max(100).optional(),
      rfqTermsWeight: z.number().int().min(0).max(100).optional(),
      rfqHistoryWeight: z.number().int().min(0).max(100).optional(),
    }),
    req.body,
  );
  const settings = await saveProcurementSettings(companyId, body, actor);
  await audit(req, 'procurement.settings.update', 'procurement_settings', companyId, { companyId });
  res.json({ settings });
}));

procurementRouter.post('/approval-rules', ah(async (req, res) => {
  const { companyId } = await ctxOf(req, 'ADMIN');
  const body = parse(
    z.object({
      name: z.string().trim().min(1).max(120),
      purchaseType: z.enum(['INVENTORY', 'EXPENSE', 'SERVICE', 'FIXED_ASSET']).optional().nullable(),
      department: optStr(80),
      minAmountUsd: z.number().min(0).default(0),
      maxAmountUsd: z.number().min(0).optional().nullable(),
      approverRole: z.enum(['ADMIN', 'OWNER']).default('ADMIN'),
      level: z.number().int().min(1).max(5).default(1),
    }),
    req.body,
  );
  res.status(201).json({ rule: await createApprovalRule(companyId, body) });
}));

procurementRouter.delete('/approval-rules/:id', ah(async (req, res) => {
  const { companyId } = await ctxOf(req, 'ADMIN');
  res.json(await deleteApprovalRule(companyId, req.params.id));
}));

/* ── QuickBooks-style vendor flow: Vendor Center, Bill Tracker, Enter Bills / Write Checks, Receive Items and
      Enter Bill, Enter Bill for Received Items, Pay Bills, A/P reports ── */
const qstr = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const moneyOut = {
  method: z.enum(['CASH', 'BANK_TRANSFER', 'KHQR', 'CHECK']),
  ledgerAccountCode: optStr(20),
  reference: optStr(120),
};

procurementRouter.get('/vendor-center', ah(async (req, res) => {
  const { companyId } = await ctxOf(req, 'VIEWER');
  res.json(await vendorCenter(companyId, qstr(req.query.q)));
}));

procurementRouter.get('/vendors/:id/transactions', ah(async (req, res) => {
  const { companyId } = await ctxOf(req, 'VIEWER');
  res.json(await vendorTransactions(companyId, req.params.id));
}));

procurementRouter.get('/bill-tracker', ah(async (req, res) => {
  const { companyId } = await ctxOf(req, 'VIEWER');
  res.json(await billTracker(companyId));
}));

procurementRouter.post('/enter-bill', ah(async (req, res) => {
  const { companyId, actor } = await ctxOf(req, 'MEMBER');
  const body = parse(
    z.object({
      vendorId: z.string().uuid().optional().nullable(),
      supplierName: optStr(160),
      vendorInvoiceRef: optStr(100),
      billDate: ymd,
      dueDate: ymd,
      taxRatePct: z.number().min(0).max(50).optional(),
      notes: optStr(600),
      purchaseOrderId: z.string().uuid().optional().nullable(),
      warehouseId: z.string().uuid().optional().nullable(),
      expenseAccountCode: optStr(20),
      expenses: z.array(z.object({ accountCode: optStr(20), description: z.string().trim().min(1).max(200), amount: z.number().min(0) })).max(100).optional(),
      items: z
        .array(z.object({ poLineId: z.string().uuid().optional().nullable(), productId: z.string().uuid(), description: optStr(200), quantity: z.number().int().min(0), unitPrice: z.number().min(0) }))
        .max(200)
        .optional(),
      paidNow: z.object(moneyOut).optional().nullable(),
      idempotencyKey: optStr(120),
    }),
    req.body,
  );
  const out = await enterBill(companyId, body, actor);
  await audit(req, body.paidNow ? 'procurement.bill.write_check' : 'procurement.bill.enter', 'supplier_bill', out.bill.id, {
    companyId,
    billNumber: out.bill.billNumber,
    items: body.items?.length ?? 0,
    paymentId: out.payment?.id ?? null,
  });
  res.status(201).json(out);
}));

procurementRouter.get('/unbilled-receipts', ah(async (req, res) => {
  const { companyId } = await ctxOf(req, 'VIEWER');
  res.json({ items: await unbilledReceipts(companyId, qstr(req.query.vendorId)) });
}));

procurementRouter.post('/bills/for-received', ah(async (req, res) => {
  const { companyId, actor } = await ctxOf(req, 'MEMBER');
  const body = parse(
    z.object({
      vendorInvoiceRef: optStr(100),
      billDate: ymd,
      dueDate: ymd,
      taxRatePct: z.number().min(0).max(50).optional(),
      notes: optStr(600),
      lines: z.array(z.object({ goodsReceiptLineId: z.string().uuid(), quantity: z.number().int().min(0), unitPrice: z.number().min(0) })).min(1).max(300),
    }),
    req.body,
  );
  const out = await billForReceivedItems(companyId, body, actor);
  await audit(req, 'procurement.bill.for_received', 'supplier_bill', out.bill.id, { companyId, billNumber: out.bill.billNumber });
  res.status(201).json(out);
}));

procurementRouter.get('/bills-to-pay', ah(async (req, res) => {
  const { companyId } = await ctxOf(req, 'VIEWER');
  res.json({ items: await billsToPay(companyId, { vendorId: qstr(req.query.vendorId), dueBy: qstr(req.query.dueBy) }) });
}));

procurementRouter.post('/pay-bills', ah(async (req, res) => {
  const { companyId, actor } = await ctxOf(req, 'MEMBER');
  const body = parse(
    z.object({
      ...moneyOut,
      paymentDate: ymd,
      idempotencyKey: optStr(120),
      bills: z.array(z.object({ billId: z.string().uuid(), amount: z.number().min(0) })).min(1).max(200),
    }),
    req.body,
  );
  const out = await payBills(companyId, body, actor);
  for (const p of out.payments) {
    await audit(req, 'procurement.pay_bills', 'vendor_payment', p.id, { companyId, paymentNumber: p.paymentNumber, amount: p.amount });
  }
  res.status(201).json(out);
}));

procurementRouter.get('/reports/payables', ah(async (req, res) => {
  const { companyId } = await ctxOf(req, 'VIEWER');
  const { allVendors: _all, ...out } = await payablesByVendor(companyId);
  res.json(out);
}));

