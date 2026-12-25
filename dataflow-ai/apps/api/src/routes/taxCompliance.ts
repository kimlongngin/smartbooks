import { getTaxMode } from '../lib/taxMode';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { extname, join } from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import type { Prisma } from '@dataflow/database';
import { sanitizeExportCell } from '@dataflow/shared';
import { config } from '../config';
import { ah, audit, HttpError, prisma } from '../lib/core';
import { requireAuth } from '../middleware/auth';
import { requireCompany } from '../middleware/company';
import { assertWriteAllowed } from '../lib/subscriptions';
import {
  aggregateWorkspaceTaxSources,
  buildSmeTaxSnapshot,
  calculateCambodiaTaxEstimate,
  computeDueDate,
  GDT_API_STATUS,
  GDT_OFFICIAL_SERVICES,
  KH_TAX_RULES,
  type TaxValidationIssue,
} from '../lib/gdtTaxEngine';

const taxEvidenceDir = join(config.uploadDir, '..', 'tax-evidence');
mkdirSync(taxEvidenceDir, { recursive: true });

export const taxComplianceRouter = Router();
taxComplianceRouter.use(requireAuth, requireCompany('VIEWER'));

/** Official Cambodia GDT Service Directory & API Integration Status */
taxComplianceRouter.get(
  '/directory',
  ah(async (_req, res) => {
    res.json({
      apiStatus: GDT_API_STATUS,
      services: GDT_OFFICIAL_SERVICES,
      taxRules: Object.values(KH_TAX_RULES),
    });
  }),
);

/** Tax Dashboard Overview (clearly separates AutoBooks estimates from official GDT confirmations) */
taxComplianceRouter.get(
  '/overview',
  ah(async (req, res) => {
    const companyId = req.company!.id;
    const [company, returns, smeSnapshot] = await Promise.all([
      prisma.company.findUnique({
        where: { id: companyId },
        select: { id: true, name: true, displayName: true, taxIdentifier: true, registrationNumber: true, baseCurrency: true, fiscalYearStart: true },
      }),
      prisma.taxReturn.findMany({
        where: { companyId },
        include: { attachments: { orderBy: { createdAt: 'desc' } } },
        orderBy: [{ dueDate: 'desc' }, { updatedAt: 'desc' }],
        take: 50,
      }),
      buildSmeTaxSnapshot(companyId),
    ]);

    const now = new Date();
    const draftReturns = returns.filter((r) => ['DRAFT', 'VALIDATED', 'PENDING_REVIEW', 'APPROVED_FOR_FILING'].includes(r.status));
    const awaitingApproval = returns.filter((r) => r.status === 'PENDING_REVIEW').length;
    const filedCount = returns.filter((r) => r.status === 'FILED_CONFIRMED' || r.status === 'PAID_CONFIRMED').length;
    const paidCount = returns.filter((r) => r.paymentStatus === 'PAID').length;
    const totalValidationErrors = returns.reduce((acc, r) => {
      const issues = (r.validationIssues ?? []) as unknown as TaxValidationIssue[];
      return acc + issues.filter((i) => i.severity === 'ERROR').length;
    }, 0);
    const totalEstimatedDraftUsd = Math.round(draftReturns.reduce((acc, r) => acc + r.estimatedTotalTaxUsd, 0) * 100) / 100;
    const totalOfficialPaidKhr = returns.reduce((acc, r) => acc + Number(r.officialPaidAmountKhr ?? 0n), 0);

    const upcomingDeadlines = returns
      .filter((r) => r.status !== 'FILED_CONFIRMED' && r.status !== 'PAID_CONFIRMED')
      .map((r) => ({
        id: r.id,
        returnType: r.returnType,
        periodKey: r.periodKey,
        dueDate: r.dueDate,
        overdue: r.dueDate.getTime() < now.getTime(),
        status: r.status,
      }))
      .sort((a, b) => a.dueDate.getTime() - b.dueDate.getTime())
      .slice(0, 6);

    res.json({
      company,
      apiStatus: GDT_API_STATUS,
      services: GDT_OFFICIAL_SERVICES,
      metrics: {
        totalReturns: returns.length,
        draftEstimatedTaxUsd: totalEstimatedDraftUsd,
        awaitingApproval,
        validationErrors: totalValidationErrors,
        officiallyFiledCount: filedCount,
        officiallyPaidCount: paidCount,
        totalOfficialPaidKhr,
        overdueCount: upcomingDeadlines.filter((d) => d.overdue).length,
      },
      upcomingDeadlines,
      smeSnapshot,
      returns,
    });
  }),
);

/** Preview auto-aggregated Smart Forms & Dataset tax sources for a period */
taxComplianceRouter.get(
  '/sources/preview',
  ah(async (req, res) => {
    const companyId = req.company!.id;
    const periodKey = String(req.query.periodKey ?? new Date().toISOString().slice(0, 7));
    const sources = await aggregateWorkspaceTaxSources(companyId, periodKey);
    res.json(sources);
  }),
);

const prepareReturnSchema = z.object({
  returnType: z.enum(['MONTHLY_TAX', 'ANNUAL_TOI', 'VAT_RETURN', 'WHT_RETURN', 'TOS_PAYROLL']).default('MONTHLY_TAX'),
  periodKey: z.string().regex(/^\d{4}(-\d{2})?$/, 'Use YYYY-MM for monthly or YYYY for annual'),
  ruleVersionCode: z.string().default('KH_TAX_2026_V1'),
  nbcExchangeRate: z.number().int().min(1000).max(10000).default(4100),
  autoPullSources: z.boolean().default(true),
  grossSalesUsd: z.number().optional(),
  taxablePurchasesUsd: z.number().optional(),
  payrollExpenseUsd: z.number().optional(),
  whtBaseUsd: z.number().default(0),
});

/** Prepare or recalculate a draft Cambodia tax return */
taxComplianceRouter.post(
  '/returns',
  requireCompany('MEMBER'),
  ah(async (req, res) => {
    const companyId = req.company!.id;
    await assertWriteAllowed(companyId);
    const body = prepareReturnSchema.parse(req.body);

    const company = await prisma.company.findUnique({
      where: { id: companyId },
      select: { taxIdentifier: true },
    });

    const autoSources = body.autoPullSources ? await aggregateWorkspaceTaxSources(companyId, body.periodKey) : null;
    const taxMode = await getTaxMode(companyId);
    const grossSalesUsd = body.grossSalesUsd !== undefined ? body.grossSalesUsd : autoSources?.grossSalesUsd ?? 0;
    const taxablePurchasesUsd = body.taxablePurchasesUsd !== undefined ? body.taxablePurchasesUsd : autoSources?.taxablePurchasesUsd ?? 0;
    const payrollExpenseUsd = body.payrollExpenseUsd !== undefined ? body.payrollExpenseUsd : autoSources?.payrollExpenseUsd ?? 0;

    const calc = calculateCambodiaTaxEstimate({
      returnType: body.returnType,
      ruleVersionCode: body.ruleVersionCode,
      nbcExchangeRate: body.nbcExchangeRate,
      grossSalesUsd,
      taxablePurchasesUsd,
      payrollExpenseUsd,
      whtBaseUsd: body.whtBaseUsd,
      companyTin: company?.taxIdentifier,
      taxMode,
      // Typed-in sales are taken as all VAT sales; pulled sales leave out orders sold "no VAT"
      vatableSalesUsd: body.grossSalesUsd === undefined ? autoSources?.vatableSalesUsd : undefined,
    });

    const rule = KH_TAX_RULES[calc.ruleVersionCode] ?? KH_TAX_RULES.KH_TAX_2026_V1;
    const dueDate = computeDueDate(body.returnType, body.periodKey, rule);

    const existing = await prisma.taxReturn.findUnique({
      where: { companyId_returnType_periodKey: { companyId, returnType: body.returnType, periodKey: body.periodKey } },
    });
    if (existing && (existing.status === 'FILED_CONFIRMED' || existing.status === 'PAID_CONFIRMED')) {
      throw new HttpError(409, 'This period is already officially filed and locked. Create an amended return or review existing confirmation.');
    }

    const hasBlockingError = calc.validationIssues.some((i) => i.severity === 'ERROR');
    const nextStatus = hasBlockingError ? 'DRAFT' : 'VALIDATED';

    const taxReturn = await prisma.taxReturn.upsert({
      where: { companyId_returnType_periodKey: { companyId, returnType: body.returnType, periodKey: body.periodKey } },
      create: {
        companyId,
        createdById: req.user!.id,
        returnType: body.returnType,
        periodKey: body.periodKey,
        dueDate,
        ruleVersionCode: calc.ruleVersionCode,
        status: nextStatus,
        sourceSummary: (autoSources ?? { manual: true }) as Prisma.InputJsonValue,
        nbcExchangeRate: calc.nbcExchangeRate,
        grossSalesUsd: calc.grossSalesUsd,
        taxablePurchasesUsd: calc.taxablePurchasesUsd,
        payrollExpenseUsd: calc.payrollExpenseUsd,
        whtBaseUsd: calc.whtBaseUsd,
        outputVatUsd: calc.outputVatUsd,
        inputVatUsd: calc.inputVatUsd,
        netVatPayableUsd: calc.netVatPayableUsd,
        prepaymentToiUsd: calc.prepaymentToiUsd,
        whtPayableUsd: calc.whtPayableUsd,
        tosPayableUsd: calc.tosPayableUsd,
        estimatedTotalTaxUsd: calc.estimatedTotalTaxUsd,
        estimatedTotalTaxKhr: calc.estimatedTotalTaxKhr,
        validationIssues: calc.validationIssues as unknown as Prisma.InputJsonValue,
      },
      update: {
        ruleVersionCode: calc.ruleVersionCode,
        dueDate,
        status: nextStatus,
        sourceSummary: (autoSources ?? { manual: true }) as Prisma.InputJsonValue,
        nbcExchangeRate: calc.nbcExchangeRate,
        grossSalesUsd: calc.grossSalesUsd,
        taxablePurchasesUsd: calc.taxablePurchasesUsd,
        payrollExpenseUsd: calc.payrollExpenseUsd,
        whtBaseUsd: calc.whtBaseUsd,
        outputVatUsd: calc.outputVatUsd,
        inputVatUsd: calc.inputVatUsd,
        netVatPayableUsd: calc.netVatPayableUsd,
        prepaymentToiUsd: calc.prepaymentToiUsd,
        whtPayableUsd: calc.whtPayableUsd,
        tosPayableUsd: calc.tosPayableUsd,
        estimatedTotalTaxUsd: calc.estimatedTotalTaxUsd,
        estimatedTotalTaxKhr: calc.estimatedTotalTaxKhr,
        validationIssues: calc.validationIssues as unknown as Prisma.InputJsonValue,
      },
      include: { attachments: true },
    });

    await audit(req, 'tax.return_prepared', 'tax_return', taxReturn.id, {
      companyId,
      returnType: body.returnType,
      periodKey: body.periodKey,
      estimatedTotalTaxUsd: calc.estimatedTotalTaxUsd,
    });

    res.status(existing ? 200 : 201).json({ taxReturn });
  }),
);

/** Get single Tax Return detail */
taxComplianceRouter.get(
  '/returns/:id',
  ah(async (req, res) => {
    const companyId = req.company!.id;
    const taxReturn = await prisma.taxReturn.findFirst({
      where: { id: req.params.id, companyId },
      include: { attachments: { orderBy: { createdAt: 'desc' } } },
    });
    if (!taxReturn) throw new HttpError(404, 'Tax return not found');
    res.json({ taxReturn, services: GDT_OFFICIAL_SERVICES, apiStatus: GDT_API_STATUS });
  }),
);

/** Submit validated return for Accountant Review */
taxComplianceRouter.post(
  '/returns/:id/submit-review',
  requireCompany('MEMBER'),
  ah(async (req, res) => {
    const companyId = req.company!.id;
    const ret = await prisma.taxReturn.findFirst({ where: { id: req.params.id, companyId } });
    if (!ret) throw new HttpError(404, 'Tax return not found');
    const issues = (ret.validationIssues ?? []) as unknown as TaxValidationIssue[];
    if (issues.some((i) => i.severity === 'ERROR')) {
      throw new HttpError(422, 'Resolve all ERROR-level validation issues (such as missing company TIN) before requesting accountant review.');
    }
    const updated = await prisma.taxReturn.update({
      where: { id: ret.id },
      data: { status: 'PENDING_REVIEW' },
      include: { attachments: true },
    });
    await audit(req, 'tax.review_requested', 'tax_return', ret.id, { companyId, periodKey: ret.periodKey });
    res.json({ taxReturn: updated });
  }),
);

/** Accountant / Workspace Admin approves return for official GDT filing */
taxComplianceRouter.post(
  '/returns/:id/approve',
  requireCompany('ADMIN'),
  ah(async (req, res) => {
    const companyId = req.company!.id;
    const ret = await prisma.taxReturn.findFirst({ where: { id: req.params.id, companyId } });
    if (!ret) throw new HttpError(404, 'Tax return not found');
    const { reviewNotes } = z.object({ reviewNotes: z.string().trim().max(500).optional() }).parse(req.body ?? {});

    const updated = await prisma.taxReturn.update({
      where: { id: ret.id },
      data: {
        status: 'APPROVED_FOR_FILING',
        reviewedById: req.user!.id,
        reviewedByName: req.user!.name,
        reviewedAt: new Date(),
        reviewNotes: reviewNotes ?? 'Approved for official GDT e-Filing',
      },
      include: { attachments: true },
    });
    await audit(req, 'tax.return_approved', 'tax_return', ret.id, { companyId, periodKey: ret.periodKey });
    res.json({ taxReturn: updated });
  }),
);

/**
 * Audit-logs when an authorized user clicks to open an official GDT portal.
 * IMPORTANT: Never automatically labels the return as FILED!
 */
taxComplianceRouter.post(
  '/returns/:id/open-gdt',
  requireCompany('MEMBER'),
  ah(async (req, res) => {
    const companyId = req.company!.id;
    const ret = await prisma.taxReturn.findFirst({ where: { id: req.params.id, companyId } });
    if (!ret) throw new HttpError(404, 'Tax return not found');
    const { serviceId } = z.object({ serviceId: z.string().default('monthly-efiling') }).parse(req.body ?? {});
    const svc = GDT_OFFICIAL_SERVICES.find((s) => s.id === serviceId) ?? GDT_OFFICIAL_SERVICES[0];

    const updated = await prisma.taxReturn.update({
      where: { id: ret.id },
      data: {
        gdtPortalOpenedAt: new Date(),
        gdtPortalOpenedById: req.user!.id,
      },
      include: { attachments: true },
    });

    await audit(req, 'tax.gdt_portal_opened', 'tax_return', ret.id, {
      companyId,
      serviceId: svc.id,
      officialUrl: svc.url,
      note: 'User navigated to official GDT website; return status NOT changed to filed.',
    });

    res.json({
      taxReturn: updated,
      officialService: svc,
      notice: 'You are leaving AutoBooks for the Official GDT Website. Return remains unfiled until you record your official GDT confirmation reference.',
    });
  }),
);

/** Record Official GDT Filing Confirmation & Optional Payment Proof */
taxComplianceRouter.post(
  '/returns/:id/confirm-filing',
  requireCompany('ADMIN'),
  ah(async (req, res) => {
    const companyId = req.company!.id;
    const ret = await prisma.taxReturn.findFirst({ where: { id: req.params.id, companyId } });
    if (!ret) throw new HttpError(404, 'Tax return not found');

    const body = z
      .object({
        officialFilingRef: z.string().trim().min(3, 'Official GDT filing confirmation reference is required').max(120),
        officialFiledAt: z.string().optional(),
        paymentStatus: z.enum(['UNPAID', 'PARTIAL', 'PAID']).default('UNPAID'),
        officialPaymentRef: z.string().trim().max(120).optional().nullable(),
        officialPaidAmountKhr: z.number().int().min(0).optional().nullable(),
        filingNotes: z.string().trim().max(500).optional().nullable(),
      })
      .parse(req.body);

    const filedAt = body.officialFiledAt ? new Date(body.officialFiledAt) : new Date();
    const isPaid = body.paymentStatus === 'PAID';

    const updated = await prisma.taxReturn.update({
      where: { id: ret.id },
      data: {
        status: isPaid ? 'PAID_CONFIRMED' : 'FILED_CONFIRMED',
        paymentStatus: body.paymentStatus,
        officialFilingRef: body.officialFilingRef,
        officialFiledAt: filedAt,
        officialFiledById: req.user!.id,
        officialPaymentRef: body.officialPaymentRef ?? null,
        officialPaidAmountKhr: body.officialPaidAmountKhr !== undefined && body.officialPaidAmountKhr !== null ? BigInt(body.officialPaidAmountKhr) : null,
        officialPaidAt: isPaid ? new Date() : null,
        filingNotes: body.filingNotes ?? null,
      },
      include: { attachments: true },
    });

    await audit(req, 'tax.filing_confirmed', 'tax_return', ret.id, {
      companyId,
      periodKey: ret.periodKey,
      officialFilingRef: body.officialFilingRef,
      paymentStatus: body.paymentStatus,
    });

    res.json({ taxReturn: updated });
  }),
);

/** Upload Official GDT Filing Receipt / Payment Slip / Tax Certificate */
taxComplianceRouter.post(
  '/returns/:id/attachments',
  requireCompany('MEMBER'),
  ah(async (req, res) => {
    const companyId = req.company!.id;
    const ret = await prisma.taxReturn.findFirst({ where: { id: req.params.id, companyId } });
    if (!ret) throw new HttpError(404, 'Tax return not found');

    const upload = multer({
      storage: multer.diskStorage({
        destination: (_r, _f, cb) => cb(null, taxEvidenceDir),
        filename: (_r, f, cb) => cb(null, `${randomUUID()}${extname(f.originalname).toLowerCase()}`),
      }),
      limits: { fileSize: 15 * 1024 * 1024, files: 1 },
    }).single('file');

    await new Promise<void>((resolve, reject) => upload(req, res, (err: unknown) => (err ? reject(err) : resolve())));
    if (!req.file) throw new HttpError(400, 'No evidence file uploaded');

    const category = ['FILING_RECEIPT', 'PAYMENT_SLIP', 'TAX_CERTIFICATE', 'WORKING_PAPER'].includes(String(req.body?.category))
      ? String(req.body.category)
      : 'FILING_RECEIPT';

    const attachment = await prisma.taxEvidenceAttachment.create({
      data: {
        taxReturnId: ret.id,
        companyId,
        category,
        originalName: req.file.originalname.slice(0, 200),
        mimeType: req.file.mimetype,
        sizeBytes: req.file.size,
        storagePath: req.file.path,
        uploadedById: req.user!.id,
      },
    });

    await audit(req, 'tax.evidence_uploaded', 'tax_evidence_attachment', attachment.id, {
      companyId,
      taxReturnId: ret.id,
      category,
      originalName: attachment.originalName,
    });

    res.status(201).json({ attachment });
  }),
);

/** Export GDT-Ready Keying Sheet CSV (clearly labeled as AutoBooks Draft Estimate) */
taxComplianceRouter.get(
  '/returns/:id/keying-sheet',
  ah(async (req, res) => {
    const companyId = req.company!.id;
    const [company, ret] = await Promise.all([
      prisma.company.findUnique({ where: { id: companyId }, select: { name: true, taxIdentifier: true } }),
      prisma.taxReturn.findFirst({ where: { id: req.params.id, companyId } }),
    ]);
    if (!ret) throw new HttpError(404, 'Tax return not found');

    const rows = [
      ['Field', 'AutoBooks Calculated Estimate (USD)', 'AutoBooks Calculated Estimate (KHR)', 'Notes'],
      ['DISCLAIMER', 'DRAFT ESTIMATE ONLY', 'NOT AN OFFICIAL GDT RECEIPT', 'Submit via official tax.gov.kh portal'],
      ['Company Name', company?.name ?? '', '', ''],
      ['GDT TIN', company?.taxIdentifier ?? 'MISSING', '', ''],
      ['Return Type', ret.returnType, ret.periodKey, `Rule: ${ret.ruleVersionCode}`],
      ['NBC Exchange Rate', '1 USD', `${ret.nbcExchangeRate} KHR`, 'Verify against official GDT monthly rate'],
      ['Gross Sales', ret.grossSalesUsd.toFixed(2), String(Math.round(ret.grossSalesUsd * ret.nbcExchangeRate)), ''],
      ['Taxable Purchases', ret.taxablePurchasesUsd.toFixed(2), String(Math.round(ret.taxablePurchasesUsd * ret.nbcExchangeRate)), ''],
      ['Output VAT (10%)', ret.outputVatUsd.toFixed(2), String(Math.round(ret.outputVatUsd * ret.nbcExchangeRate)), ''],
      ['Input VAT (10%)', ret.inputVatUsd.toFixed(2), String(Math.round(ret.inputVatUsd * ret.nbcExchangeRate)), ''],
      ['Net VAT Payable', ret.netVatPayableUsd.toFixed(2), String(Math.round(ret.netVatPayableUsd * ret.nbcExchangeRate)), ''],
      ['Prepayment of ToI (1%) / ToI', ret.prepaymentToiUsd.toFixed(2), String(Math.round(ret.prepaymentToiUsd * ret.nbcExchangeRate)), ''],
      ['Withholding Tax (WHT)', ret.whtPayableUsd.toFixed(2), String(Math.round(ret.whtPayableUsd * ret.nbcExchangeRate)), ''],
      ['Tax on Salary (ToS)', ret.tosPayableUsd.toFixed(2), String(Math.round(ret.tosPayableUsd * ret.nbcExchangeRate)), ''],
      ['ESTIMATED TOTAL TAX DUE', ret.estimatedTotalTaxUsd.toFixed(2), String(ret.estimatedTotalTaxKhr), `Status: ${ret.status}`],
      ['Official GDT Filing Ref', ret.officialFilingRef ?? 'NOT YET FILED', '', ret.officialFiledAt ? ret.officialFiledAt.toISOString() : ''],
    ];

    const csv = rows.map((r) => r.map((c) => `"${String(sanitizeExportCell(c)).replace(/"/g, '""')}"`).join(',')).join('\n');
    res.setHeader('content-type', 'text/csv; charset=utf-8');
    res.setHeader('content-disposition', `attachment; filename="gdt-keying-sheet-${ret.returnType.toLowerCase()}-${ret.periodKey}.csv"`);
    res.send(csv);
  }),
);
