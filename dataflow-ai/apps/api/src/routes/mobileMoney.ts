import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import type { Prisma as P } from '@dataflow/database';
import { prisma, ah, parse, HttpError, audit } from '../lib/core';
import { resolveActiveCompany, assertCompanyRole } from '../middleware/company';
import { ensureWorkspaceAccountingSetup } from '../lib/accountingEngine';
import { checkReceiptUrl, detectImageExt, loadReceipt, readReceipt, receiptReaderStatus, saveReceipt } from '../lib/receipts';
import { approveSupplierBill, billJson, createSupplierBill, paySupplierBill } from '../lib/supplierBills';

/**
 * Phone money screens.
 *  /mobile/money/receipts …  any signed-in member (expenses and staff claims both attach receipts)
 *  /mobile/money/…           Accounting & Finance: expenses with receipt photos, supplier bills to approve and pay
 */
export const mobileReceiptsRouter = Router();
export const mobileMoneyRouter = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024, files: 1, fields: 4 },
  fileFilter: (_req, file, cb) => {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype) && file.mimetype !== 'application/octet-stream') {
      return cb(new HttpError(415, 'Send a JPEG, PNG or WebP photo of the receipt.'));
    }
    cb(null, true);
  },
}).single('file');

mobileReceiptsRouter.get(
  '/reader',
  ah(async (_req, res) => {
    res.json(await receiptReaderStatus());
  }),
);

/** Keep a receipt photo and, when asked, read it with AI. */
mobileReceiptsRouter.post(
  '/',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    await new Promise<void>((resolve, reject) => upload(req, res, (err: unknown) => (err ? reject(err) : resolve())));
    const f = req.file;
    if (!f?.buffer) throw new HttpError(400, 'No photo (multipart field "file").');
    const ext = detectImageExt(f.buffer);
    if (!ext) throw new HttpError(422, 'This is not a JPEG, PNG or WebP photo.');
    const saved = await saveReceipt(company!.id, f.buffer, ext);
    const wantRead = String(req.body?.read ?? '1') !== '0';
    const read = wantRead ? await readReceipt(company!.id, f.buffer, ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg') : null;
    const reader = await receiptReaderStatus();
    res.status(201).json({ receiptUrl: saved.url, read, reader });
  }),
);

mobileReceiptsRouter.get(
  '/:file',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const got = await loadReceipt(company!.id, req.params.file);
    if (!got) throw new HttpError(404, 'Receipt not found');
    res.setHeader('Content-Type', got.mime);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.send(got.bytes);
  }),
);

// ───────────────────────── Expenses & supplier bills ─────────────────────────

const isManager = (role: string | null | undefined) => role === 'OWNER' || role === 'ADMIN';

mobileMoneyRouter.get(
  '/bills',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    await ensureWorkspaceAccountingSetup(company!.id);
    const view = z.enum(['WAITING', 'UNPAID', 'PAID', 'ALL']).catch('UNPAID').parse(req.query.view ?? 'UNPAID');
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : '';
    const statusWhere: Record<typeof view, P.SupplierBillWhereInput> = {
      WAITING: { status: 'DRAFT' },
      UNPAID: { status: { in: ['APPROVED', 'PARTIAL'] } },
      PAID: { status: 'PAID' },
      ALL: { status: { not: 'VOIDED' } },
    };
    const where: P.SupplierBillWhereInput = {
      companyId: company!.id,
      ...statusWhere[view],
      ...(q ? { OR: [{ supplierName: { contains: q, mode: 'insensitive' } }, { billNumber: { contains: q, mode: 'insensitive' } }] } : {}),
    };
    const today = new Date();
    const [items, waiting, unpaid, overdue, accounts] = await Promise.all([
      prisma.supplierBill.findMany({
        where,
        orderBy: view === 'UNPAID' ? [{ dueDate: { sort: 'asc', nulls: 'last' } }, { billDate: 'asc' }] : { createdAt: 'desc' },
        take: 80,
        include: { expenseAccount: { select: { id: true, code: true, name: true, nameKm: true } } },
      }),
      prisma.supplierBill.aggregate({ where: { companyId: company!.id, status: 'DRAFT' }, _count: true, _sum: { totalAmount: true } }),
      prisma.supplierBill.aggregate({ where: { companyId: company!.id, status: { in: ['APPROVED', 'PARTIAL'] } }, _count: true, _sum: { totalAmount: true, paidAmount: true } }),
      prisma.supplierBill.count({ where: { companyId: company!.id, status: { in: ['APPROVED', 'PARTIAL'] }, dueDate: { lt: today } } }),
      prisma.chartOfAccount.findMany({
        where: { companyId: company!.id, accountType: 'EXPENSE', isActive: true },
        orderBy: { code: 'asc' },
        select: { id: true, code: true, name: true, nameKm: true },
      }),
    ]);
    res.json({
      canApprove: isManager(company!.role),
      reader: await receiptReaderStatus(),
      counts: {
        waiting: waiting._count,
        waitingAmount: Number(waiting._sum.totalAmount ?? 0),
        unpaid: unpaid._count,
        unpaidAmount: Math.round((Number(unpaid._sum.totalAmount ?? 0) - Number(unpaid._sum.paidAmount ?? 0)) * 100) / 100,
        overdue,
      },
      accounts,
      items: items.map((b) => ({ ...billJson(b), overdue: !!b.dueDate && b.dueDate < today && b.status !== 'PAID' })),
    });
  }),
);

/**
 * Record an expense (a supplier bill) from the phone. Owners/admins post it straight to the books and can
 * mark it paid; other staff send it for approval.
 */
mobileMoneyRouter.post(
  '/expenses',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        supplierName: z.string().trim().min(1, 'Who was paid?').max(160),
        supplierPhone: z.string().trim().max(60).optional().nullable(),
        billDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
        dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
        category: z.enum(['EXPENSE', 'INVENTORY', 'UTILITY', 'RENT', 'SERVICE']).default('EXPENSE'),
        expenseAccountId: z.string().uuid().optional().nullable(),
        subtotal: z.number().positive().max(10_000_000),
        taxAmount: z.number().min(0).max(10_000_000).default(0),
        notes: z.string().trim().max(500).optional().nullable(),
        receiptUrl: z.string().max(300).optional().nullable(),
        receiptRead: z.record(z.unknown()).optional().nullable(),
        paidNow: z.enum(['CASH', 'BANK_TRANSFER', 'KHQR']).optional().nullable(),
      }),
      req.body,
    );
    const actor = { id: req.user!.id, name: req.user!.name };
    const manager = isManager(company!.role);
    const receiptUrl = await checkReceiptUrl(company!.id, body.receiptUrl);
    let bill = await createSupplierBill(company!.id, actor, {
      supplierName: body.supplierName,
      supplierPhone: body.supplierPhone,
      billDate: body.billDate ? `${body.billDate}T12:00:00Z` : null,
      dueDate: body.dueDate ? `${body.dueDate}T12:00:00Z` : null,
      category: body.category,
      expenseAccountId: body.expenseAccountId,
      subtotal: body.subtotal,
      taxAmount: body.taxAmount,
      notes: [body.notes, !manager && body.paidNow ? `Paid by staff (${body.paidNow.replace('_', ' ').toLowerCase()})` : null].filter(Boolean).join('\n') || null,
      receiptUrl,
      receiptRead: (body.receiptRead as P.InputJsonValue) ?? null,
      approve: manager,
    });
    let paid = false;
    if (manager && body.paidNow) {
      await paySupplierBill(company!.id, bill.id, actor, { method: body.paidNow, reference: 'Recorded on phone' });
      bill = await prisma.supplierBill.findUniqueOrThrow({ where: { id: bill.id }, include: { expenseAccount: true } });
      paid = true;
    }
    await audit(req, 'accounting.expense_mobile', 'supplier_bill', bill.id, { companyId: company!.id, total: Number(bill.totalAmount), approved: manager, paid });
    res.status(201).json({ bill: billJson(bill), waitingApproval: !manager, paid });
  }),
);

/** Approve and pay in one tap (owner/admin). */
mobileMoneyRouter.post(
  '/bills/:id/approve-pay',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const body = parse(z.object({ method: z.enum(['CASH', 'BANK_TRANSFER', 'KHQR']), reference: z.string().trim().max(120).optional().nullable() }), req.body);
    const actor = { id: req.user!.id, name: req.user!.name };
    await approveSupplierBill(company!.id, req.params.id, actor);
    const { bill } = await paySupplierBill(company!.id, req.params.id, actor, { method: body.method, reference: body.reference });
    res.json({ bill: billJson(bill) });
  }),
);
