import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { recordOrderPayment } from '../lib/posCheckoutService';
import { paymentMethodFromLabel } from '../lib/moneyAccounts';
import type { Prisma as P } from '@dataflow/database';
import { prisma, ah, parse, HttpError, audit, notFound } from '../lib/core';
import { withQuota } from '../lib/subscriptions';
import { ensurePaymentLinkToken, publicWebUrl, resolvePaymentQr } from '../lib/payLinks';
import { enrollmentInvoicePayQr } from '../lib/educationEngine';
import { requireAuth, dashboardForUser } from '../middleware/auth';
import { resolveActiveCompany, assertCompanyRole } from '../middleware/company';
import { getCentralizedCompanyContext } from '../lib/companySettingsEngine';
import { assertModuleEntitlement, requireModuleGuard } from '../lib/entitlements';
import { recordShareCrmActivity } from '../lib/documentShareService';

/** School registration & tuition documents are the Education & Short Courses module, sold separately from Document Studio. */
const EDUCATION_DOC_TYPES = new Set(['SCHOOL_REGISTRATION', 'TUITION_RECEIPT']);
async function assertDocTypeEntitled(companyId: string, docType: string | null | undefined) {
  if (docType && EDUCATION_DOC_TYPES.has(docType)) await assertModuleEntitlement(companyId, 'education', 'WRITE');
}
import { loadDashboardFull, runAllWidgets } from '../lib/dashboards';
import { resolveSaleVatRate } from '../lib/taxMode';
import {
  assertValidDocReceiptPayment,
  ensureWorkspaceDocumentPresets,
  nextDocumentNumber,
  renderDocumentPdfBuffer,
  sanitizeLayout,
  triggerDocumentAutomation,
} from '../lib/documentStudioEngine';

export const documentStudioRouter = Router();
documentStudioRouter.use(requireAuth);

/** Invoices and receipts that Sales & Commerce creates; sellers work with these from the Sales pages. */
export const SALES_DOC_TYPES = ['INVOICE', 'POS_RECEIPT', 'QUOTATION'];
/** Course registrations and tuition receipts; people with Education access work with these from Short Courses. */
export const EDUCATION_DOC_TYPES_LIST = ['SCHOOL_REGISTRATION', 'TUITION_RECEIPT'];
const SALES_DOC_PATH = /^\/documents(\/[^/]+(\/(pdf|record-payment|void|print-log|issue))?)?$/;

/**
 * Document Studio users get the whole router. People with only Sales & Commerce access may still list, open,
 * print, take payment on and void sales invoices/receipts (nothing else), so the Sales pages work for sellers.
 */
export const documentsAccessGuard: RequestHandler = (req, res, next) => {
  requireModuleGuard('document_studio')(req, res, (studioErr?: unknown) => {
    if (!studioErr) return next();
    const salesPath = SALES_DOC_PATH.test(req.path) && !(req.method === 'POST' && req.path === '/documents');
    if (!salesPath) return next(studioErr);
    requireModuleGuard('sales_commerce')(req, res, (salesErr?: unknown) => {
      if (!salesErr) {
        res.locals.salesDocumentsOnly = true;
        res.locals.allowedDocTypes = SALES_DOC_TYPES;
        return next();
      }
      // Short courses: registration forms and tuition receipts
      requireModuleGuard('education')(req, res, (eduErr?: unknown) => {
        if (eduErr) return next(studioErr);
        res.locals.salesDocumentsOnly = true;
        res.locals.allowedDocTypes = EDUCATION_DOC_TYPES_LIST;
        next();
      });
    });
  });
};

// Sales-only access: a single document must be a sales invoice/receipt
documentStudioRouter.use('/documents/:id', async (req, res, next) => {
  if (!res.locals.salesDocumentsOnly) return next();
  try {
    const company = await resolveActiveCompany(req, { required: true });
    const doc = await prisma.generatedDocument.findFirst({ where: { id: req.params.id, companyId: company!.id }, select: { docType: true } });
    const allowed = (res.locals.allowedDocTypes as string[] | undefined) ?? SALES_DOC_TYPES;
    if (!doc || !allowed.includes(doc.docType)) return next(notFound('Document'));
    next();
  } catch (e) {
    next(e);
  }
});

async function loadCompanyMeta(companyId: string) {
  const c = await prisma.company.findUnique({
    where: { id: companyId },
    select: { id: true, name: true, displayName: true, taxIdentifier: true, phone: true, address: true, baseCurrency: true },
  });
  return {
    id: companyId,
    name: c?.displayName || c?.name || 'Workspace',
    taxIdentifier: c?.taxIdentifier ?? null,
    phone: c?.phone ?? '',
    address: c?.address ?? '',
    baseCurrency: c?.baseCurrency ?? 'USD',
  };
}

/** Overview KPIs, recent documents, print jobs, and template counts. */
documentStudioRouter.get(
  '/overview',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    await ensureWorkspaceDocumentPresets(company!.id, req.user!.id);

    const [totalTemplates, totalDocuments, issuedCount, paidCount, voidedCount, printJobsCount, activeAutomations, recentDocs, recentPrintJobs] =
      await Promise.all([
        prisma.documentTemplate.count({ where: { companyId: company!.id, status: { not: 'ARCHIVED' } } }),
        prisma.generatedDocument.count({ where: { companyId: company!.id } }),
        prisma.generatedDocument.count({ where: { companyId: company!.id, status: { in: ['ISSUED', 'DELIVERED'] } } }),
        prisma.generatedDocument.count({ where: { companyId: company!.id, paymentStatus: 'PAID' } }),
        prisma.generatedDocument.count({ where: { companyId: company!.id, status: 'VOIDED' } }),
        prisma.documentPrintJob.count({ where: { companyId: company!.id } }),
        prisma.documentAutomationRule.count({ where: { companyId: company!.id, isActive: true } }),
        prisma.generatedDocument.findMany({ where: { companyId: company!.id }, orderBy: { createdAt: 'desc' }, take: 8 }),
        prisma.documentPrintJob.findMany({
          where: { companyId: company!.id },
          orderBy: { createdAt: 'desc' },
          take: 8,
          include: { document: { select: { id: true, documentNumber: true, title: true, docType: true } } },
        }),
      ]);

    const compMeta = await loadCompanyMeta(company!.id);
    res.json({
      company: {
        id: compMeta.id,
        name: compMeta.name,
        taxIdentifier: compMeta.taxIdentifier,
        baseCurrency: compMeta.baseCurrency,
      },
      metrics: {
        totalTemplates,
        totalDocuments,
        issuedCount,
        paidCount,
        voidedCount,
        printJobsCount,
        activeAutomations,
      },
      recentDocs,
      recentPrintJobs,
    });
  }),
);

/** Dynamic Field Binding Registry (only exposes fields authorized for this workspace). */
documentStudioRouter.get(
  '/registry',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const [forms, dashboards, datasets] = await Promise.all([
      prisma.smartForm.findMany({
        where: { companyId: company!.id, status: 'PUBLISHED' },
        select: { id: true, name: true, category: true },
        orderBy: { updatedAt: 'desc' },
        take: 30,
      }),
      prisma.dashboard.findMany({
        where: { companyId: company!.id, deletedAt: null },
        select: { id: true, title: true, category: true, status: true },
        orderBy: { updatedAt: 'desc' },
        take: 30,
      }),
      prisma.dataset.findMany({
        where: { companyId: company!.id, status: 'READY' },
        select: { id: true, name: true, rowCount: true },
        orderBy: { updatedAt: 'desc' },
        take: 30,
      }),
    ]);

    res.json({
      groups: [
        {
          key: 'company',
          label: 'Company / Business',
          fields: ['{{company.name}}', '{{company.tin}}', '{{company.phone}}', '{{company.address}}', '{{company.currency}}'],
        },
        {
          key: 'customer',
          label: 'Customer',
          fields: ['{{customer.name}}', '{{customer.phone}}', '{{customer.email}}', '{{customer.address}}'],
        },
        {
          key: 'invoice',
          label: 'Invoice & Receipt',
          fields: ['{{invoice.number}}', '{{invoice.date}}', '{{invoice.due_date}}', '{{invoice.total}}', '{{invoice.currency}}', '{{payment.method}}', '{{payment.reference}}', '{{receipt.cashier}}', '{{receipt.branch}}'],
        },
        {
          key: 'student',
          label: 'School & Student',
          fields: ['{{student.name}}', '{{student.id}}', '{{student.grade}}', '{{student.registration_date}}', '{{student.guardian}}', '{{student.phone}}'],
        },
        {
          key: 'report',
          label: 'Dashboard & Reports',
          fields: ['{{report.title}}', '{{report.period}}', '{{report.dataset}}', '{{report.rows}}', '{{report.author}}'],
        },
      ],
      sources: { forms, dashboards, datasets },
    });
  }),
);

// ───────────────────────── Templates CRUD & Versioning ─────────────────────────

documentStudioRouter.get(
  '/templates',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    await ensureWorkspaceDocumentPresets(company!.id, req.user!.id);
    const docType = typeof req.query.docType === 'string' && req.query.docType ? req.query.docType : undefined;
    const status = typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined;
    const q = typeof req.query.q === 'string' && req.query.q.trim() ? req.query.q.trim() : undefined;

    const items = await prisma.documentTemplate.findMany({
      where: {
        companyId: company!.id,
        ...(docType ? { docType } : {}),
        ...(status ? { status } : { status: { not: 'ARCHIVED' } }),
        ...(q ? { OR: [{ name: { contains: q, mode: 'insensitive' } }, { category: { contains: q, mode: 'insensitive' } }] } : {}),
      },
      orderBy: [{ isSystemPreset: 'desc' }, { updatedAt: 'desc' }],
      include: { _count: { select: { documents: true, versions: true } } },
    });
    res.json({ items });
  }),
);

const templateBodySchema = z.object({
  name: z.string().trim().min(2).max(160),
  nameKm: z.string().trim().max(160).optional().nullable(),
  description: z.string().trim().max(500).optional().nullable(),
  docType: z.enum(['INVOICE', 'QUOTATION', 'POS_RECEIPT', 'SCHOOL_REGISTRATION', 'TUITION_RECEIPT', 'SMART_FORM_REPORT', 'DASHBOARD_REPORT', 'CERTIFICATE', 'CUSTOM']).default('INVOICE'),
  category: z.string().trim().max(60).default('Sales'),
  paperSize: z.enum(['A4', 'A5', 'LETTER', 'THERMAL_58MM', 'THERMAL_80MM', 'CUSTOM']).default('A4'),
  orientation: z.enum(['PORTRAIT', 'LANDSCAPE']).default('PORTRAIT'),
  customWidthMm: z.number().min(40).max(500).optional().nullable(),
  customHeightMm: z.number().min(40).max(1000).optional().nullable(),
  language: z.enum(['en', 'km', 'bilingual']).default('bilingual'),
  sourceType: z.enum(['MANUAL', 'SMART_FORM', 'DATASET', 'DASHBOARD']).default('MANUAL'),
  sourceId: z.string().uuid().optional().nullable(),
  status: z.enum(['DRAFT', 'PUBLISHED', 'ARCHIVED']).default('PUBLISHED'),
  layout: z.unknown().optional(),
  branding: z.record(z.unknown()).optional(),
  bindings: z.record(z.unknown()).optional(),
  changelog: z.string().trim().max(300).optional(),
});

documentStudioRouter.post(
  '/templates',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(templateBodySchema, req.body);
    await assertDocTypeEntitled(company!.id, body.docType);
    const cleanLayout = sanitizeLayout(body.layout);

    const template = await prisma.documentTemplate.create({
      data: {
        companyId: company!.id,
        createdById: req.user!.id,
        name: body.name,
        nameKm: body.nameKm ?? null,
        description: body.description ?? null,
        docType: body.docType,
        category: body.category,
        paperSize: body.paperSize,
        orientation: body.orientation,
        customWidthMm: body.customWidthMm ?? null,
        customHeightMm: body.customHeightMm ?? null,
        language: body.language,
        sourceType: body.sourceType,
        sourceId: body.sourceId ?? null,
        status: body.status,
        layout: cleanLayout as unknown as P.InputJsonValue,
        branding: (body.branding ?? {}) as P.InputJsonValue,
        bindings: (body.bindings ?? {}) as P.InputJsonValue,
        versions: {
          create: {
            version: 1,
            layout: cleanLayout as unknown as P.InputJsonValue,
            branding: (body.branding ?? {}) as P.InputJsonValue,
            bindings: (body.bindings ?? {}) as P.InputJsonValue,
            changelog: body.changelog ?? 'Created template',
            createdById: req.user!.id,
          },
        },
      },
    });
    await audit(req, 'doc_template.create', 'document_template', template.id, { companyId: company!.id, docType: template.docType });
    res.status(201).json({ template });
  }),
);

documentStudioRouter.get(
  '/templates/:id',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const template = await prisma.documentTemplate.findFirst({
      where: { id: req.params.id, companyId: company!.id },
      include: { versions: { orderBy: { version: 'desc' }, take: 15 } },
    });
    if (!template) throw notFound('Document template');
    res.json({ template });
  }),
);

documentStudioRouter.patch(
  '/templates/:id',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const existing = await prisma.documentTemplate.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!existing) throw notFound('Document template');

    const body = parse(templateBodySchema.partial(), req.body);
    await assertDocTypeEntitled(company!.id, body.docType ?? existing.docType);
    const cleanLayout = body.layout ? sanitizeLayout(body.layout) : sanitizeLayout(existing.layout);
    const nextVer = existing.currentVersion + 1;

    const template = await prisma.$transaction(async (tx) => {
      await tx.documentTemplateVersion.create({
        data: {
          templateId: existing.id,
          version: nextVer,
          layout: cleanLayout as unknown as P.InputJsonValue,
          branding: (body.branding ?? existing.branding ?? {}) as P.InputJsonValue,
          bindings: (body.bindings ?? existing.bindings ?? {}) as P.InputJsonValue,
          changelog: body.changelog ?? `Updated by ${req.user!.name}`,
          createdById: req.user!.id,
        },
      });
      return tx.documentTemplate.update({
        where: { id: existing.id },
        data: {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.nameKm !== undefined ? { nameKm: body.nameKm } : {}),
          ...(body.description !== undefined ? { description: body.description } : {}),
          ...(body.docType !== undefined ? { docType: body.docType } : {}),
          ...(body.category !== undefined ? { category: body.category } : {}),
          ...(body.paperSize !== undefined ? { paperSize: body.paperSize } : {}),
          ...(body.orientation !== undefined ? { orientation: body.orientation } : {}),
          ...(body.language !== undefined ? { language: body.language } : {}),
          ...(body.status !== undefined ? { status: body.status } : {}),
          layout: cleanLayout as unknown as P.InputJsonValue,
          ...(body.branding !== undefined ? { branding: body.branding as P.InputJsonValue } : {}),
          ...(body.bindings !== undefined ? { bindings: body.bindings as P.InputJsonValue } : {}),
          currentVersion: nextVer,
        },
      });
    });

    await audit(req, 'doc_template.update', 'document_template', template.id, { companyId: company!.id, version: nextVer });
    res.json({ template });
  }),
);

documentStudioRouter.post(
  '/templates/:id/duplicate',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const src = await prisma.documentTemplate.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!src) throw notFound('Document template');
    await assertDocTypeEntitled(company!.id, src.docType);

    const copy = await prisma.documentTemplate.create({
      data: {
        companyId: company!.id,
        createdById: req.user!.id,
        name: `${src.name} (Copy)`,
        nameKm: src.nameKm ? `${src.nameKm} (ចម្លង)` : null,
        description: src.description,
        docType: src.docType,
        category: src.category,
        paperSize: src.paperSize,
        orientation: src.orientation,
        language: src.language,
        layout: src.layout as P.InputJsonValue,
        branding: src.branding as P.InputJsonValue,
        bindings: src.bindings as P.InputJsonValue,
        status: 'DRAFT',
        versions: {
          create: {
            version: 1,
            layout: src.layout as P.InputJsonValue,
            changelog: `Duplicated from ${src.name}`,
            createdById: req.user!.id,
          },
        },
      },
    });
    res.status(201).json({ template: copy });
  }),
);

// ───────────────────────── Generated Documents & Lifecycle ─────────────────────────

documentStudioRouter.get(
  '/documents',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const docType = typeof req.query.docType === 'string' && req.query.docType ? req.query.docType : undefined;
    const status = typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined;
    const q = typeof req.query.q === 'string' && req.query.q.trim() ? req.query.q.trim() : undefined;

    const salesOnly = Boolean(res.locals.salesDocumentsOnly);
    const allowedTypes = (res.locals.allowedDocTypes as string[] | undefined) ?? SALES_DOC_TYPES;
    // ?docTypes=A,B lets a page ask only for the documents it shows (instead of the latest 100 of every kind)
    const docTypesParam = typeof req.query.docTypes === 'string' ? req.query.docTypes.split(',').map((t) => t.trim()).filter(Boolean).slice(0, 20) : [];
    if (salesOnly && docType && !allowedTypes.includes(docType)) return res.json({ items: [] });
    const items = await prisma.generatedDocument.findMany({
      where: {
        companyId: company!.id,
        ...(docType
          ? { docType }
          : docTypesParam.length
            ? { docType: { in: salesOnly ? docTypesParam.filter((t) => allowedTypes.includes(t)) : docTypesParam } }
            : salesOnly
              ? { docType: { in: allowedTypes } }
              : {}),
        ...(status ? { status } : {}),
        ...(q
          ? {
              OR: [
                { documentNumber: { contains: q, mode: 'insensitive' } },
                { title: { contains: q, mode: 'insensitive' } },
                { counterpartyName: { contains: q, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: { _count: { select: { printJobs: true } } },
    });
    res.json({ items });
  }),
);

const createDocumentSchema = z.object({
  templateId: z.string().uuid(),
  title: z.string().trim().min(1).max(200).optional(),
  issueImmediately: z.boolean().default(false),
  currency: z.enum(['USD', 'KHR']).default('USD'),
  counterpartyName: z.string().trim().max(160).optional().nullable(),
  counterpartyPhone: z.string().trim().max(60).optional().nullable(),
  counterpartyAddress: z.string().trim().max(300).optional().nullable(),
  dueDate: z.string().optional().nullable(),
  discountAmount: z.number().min(0).default(0),
  taxRatePct: z.number().min(0).max(50).default(10),
  paidAmount: z.number().min(0).default(0),
  paymentMethod: z.string().trim().max(60).optional().nullable(),
  paymentReference: z.string().trim().max(120).optional().nullable(),
  items: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(200),
        quantity: z.number().min(0).default(1),
        unit_price: z.number().min(0).default(0),
      }),
    )
    .default([]),
  extraData: z.record(z.unknown()).optional(),
  branchId: z.string().uuid().optional().nullable(),
  idempotencyKey: z.string().trim().max(120).optional(),
});

documentStudioRouter.post(
  '/documents',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(createDocumentSchema, req.body);
    body.taxRatePct = await resolveSaleVatRate(company!.id, body.taxRatePct);

    if (body.idempotencyKey) {
      const existing = await prisma.generatedDocument.findUnique({
        where: { companyId_idempotencyKey: { companyId: company!.id, idempotencyKey: body.idempotencyKey } },
      });
      if (existing) return res.json({ document: existing, deduplicated: true });
    }

    const template = await prisma.documentTemplate.findFirst({ where: { id: body.templateId, companyId: company!.id } });
    if (!template) throw notFound('Document template');
    await assertDocTypeEntitled(company!.id, template.docType);

    const settings = await prisma.documentStudioSetting.findUnique({ where: { companyId: company!.id } });
    const computedItems = body.items.map((it) => ({
      name: it.name,
      quantity: it.quantity,
      unit_price: it.unit_price,
      total: Number((it.quantity * it.unit_price).toFixed(2)),
    }));
    const subtotal = Number(computedItems.reduce((s, it) => s + it.total, 0).toFixed(2));
    const taxable = Math.max(0, subtotal - body.discountAmount);
    const taxAmount = Number(((taxable * body.taxRatePct) / 100).toFixed(2));
    const totalAmount = Number((taxable + taxAmount).toFixed(2));
    const paymentStatus =
      body.paidAmount <= 0 ? 'UNPAID' : body.paidAmount + 0.01 >= totalAmount ? 'PAID' : 'PARTIAL';

    // Strict financial rule: Receipts require recorded/verified payment!
    assertValidDocReceiptPayment(template.docType, paymentStatus, body.paidAmount);

    const prefixMap: Record<string, string | undefined> = {
      INVOICE: settings?.invoicePrefix,
      QUOTATION: 'QT',
      POS_RECEIPT: settings?.receiptPrefix,
      SCHOOL_REGISTRATION: settings?.schoolPrefix,
      TUITION_RECEIPT: 'TUI',
      DASHBOARD_REPORT: settings?.reportPrefix,
    };
    const docNumber = await nextDocumentNumber(company!.id, template.docType, prefixMap[template.docType]);
    const todayStr = new Date().toISOString().slice(0, 10);

    const [compMeta, centralCtx] = await Promise.all([
      loadCompanyMeta(company!.id),
      getCentralizedCompanyContext(company!.id, body.branchId ?? undefined),
    ]);
    const defPm = centralCtx.defaultPaymentMethod;
    const selBr = centralCtx.selectedBranch;
    const invPol = centralCtx.invoicePolicy;
    const snapshotData: Record<string, unknown> = {
      company: {
        name: compMeta.name,
        nameKm: centralCtx.branding?.nameKm ?? null,
        tin: compMeta.taxIdentifier || 'Not Set',
        phone: selBr?.phone || compMeta.phone,
        address: selBr?.address || compMeta.address,
        logoUrl: centralCtx.company?.logoUrl ?? null,
        signatureUrl: centralCtx.branding?.signatureUrl ?? null,
        stampUrl: centralCtx.branding?.stampUrl ?? null,
        primaryColor: centralCtx.branding?.primaryColor ?? '#4f46e5',
        currency: body.currency,
        exchangeRateKhr: settings?.exchangeRateKhr ?? 4100,
      },
      customer: {
        name: body.counterpartyName || 'Walk-in Customer',
        phone: body.counterpartyPhone || '',
        address: body.counterpartyAddress || '',
      },
      invoice: {
        number: docNumber,
        date: todayStr,
        due_date: body.dueDate || todayStr,
        total: `${body.currency === 'KHR' ? 'KHR ' : '$'}${totalAmount.toLocaleString(undefined, { minimumFractionDigits: 2 })}`,
        currency: body.currency,
      },
      payment: {
        method: body.paymentMethod || defPm?.accountDisplayName || (body.paidAmount > 0 ? 'Cash / KHQR' : 'Unpaid'),
        provider: defPm?.providerName ?? null,
        maskedAccountRef: defPm?.maskedAccountRef ?? null,
        staticQrUrl: defPm?.staticQrUrl ?? null,
        reference: body.paymentReference || '—',
        received: body.paidAmount,
        change: Math.max(0, Number((body.paidAmount - totalAmount).toFixed(2))),
      },
      receipt: {
        branch: selBr?.name || company!.displayName || company!.name,
        branchCode: selBr?.code ?? 'HQ',
        cashier: req.user!.name,
      },
      policy: invPol
        ? { policyType: invPol.policyType, version: invPol.version, title: invPol.title, contentEn: invPol.contentEn, contentKm: invPol.contentKm }
        : null,
      ...(body.extraData ?? {}),
      items: computedItems,
    };

    const doc = await withQuota(company!.id, 'documents', () => prisma.generatedDocument.create({
      data: {
        companyId: company!.id,
        templateId: template.id,
        templateVersion: template.currentVersion,
        documentNumber: docNumber,
        docType: template.docType,
        title: body.title || `${template.name} — ${docNumber}`,
        status: body.issueImmediately ? 'ISSUED' : 'DRAFT',
        paymentStatus,
        paperSize: template.paperSize,
        orientation: template.orientation,
        language: template.language,
        currency: body.currency,
        subtotal,
        discountAmount: body.discountAmount,
        taxAmount,
        totalAmount,
        paidAmount: body.paidAmount,
        paymentMethod: body.paymentMethod ?? null,
        paymentReference: body.paymentReference ?? null,
        counterpartyName: body.counterpartyName ?? null,
        sourceType: 'MANUAL',
        idempotencyKey: body.idempotencyKey ?? null,
        snapshotData: snapshotData as P.InputJsonValue,
        snapshotLayout: template.layout as P.InputJsonValue,
        snapshotBranding: template.branding as P.InputJsonValue,
        createdById: req.user!.id,
        createdByName: req.user!.name,
        issuedAt: body.issueImmediately ? new Date() : null,
        dueDate: body.dueDate ? new Date(body.dueDate) : null,
      },
    }));

    await audit(req, 'document.create', 'generated_document', doc.id, { companyId: company!.id, documentNumber: docNumber, docType: doc.docType });
    res.status(201).json({ document: doc });
  }),
);

documentStudioRouter.get(
  '/documents/:id',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const document = await prisma.generatedDocument.findFirst({
      where: { id: req.params.id, companyId: company!.id },
      include: { printJobs: { orderBy: { createdAt: 'desc' }, take: 20 } },
    });
    if (!document) throw notFound('Document');
    res.json({ document });
  }),
);

/**
 * "Scan to pay" for an unpaid sales invoice, worked out at print time so it always asks for what is still owed:
 * exact-amount KHQR to the shop's Bakong ID, else the shop's own bank QR image, else a QR that opens the pay page.
 * The pay-page link is printed too, so the customer can pay online and upload proof of payment.
 */
export async function salesInvoicePayQr(doc: { docType: string; sourceType: string | null; sourceId: string | null; companyId: string; documentNumber: string; status: string }) {
  if (doc.docType !== 'INVOICE' || doc.sourceType !== 'SALES_ORDER' || !doc.sourceId || doc.status === 'VOIDED') return null;
  const order = await prisma.salesOrder.findFirst({
    where: { id: doc.sourceId, companyId: doc.companyId },
    include: { company: { select: { name: true, displayName: true } } },
  });
  if (!order || order.status === 'CANCELLED') return null;
  const due = Math.max(0, Number((order.grandTotal - order.paidAmount).toFixed(2)));
  if (due <= 0) return null;
  const token = await ensurePaymentLinkToken(order.id);
  const url = `${publicWebUrl()}/pay/${token}`;
  const amount = order.currency === 'KHR' ? `${Math.round(due).toLocaleString('en-US')} KHR` : `$${due.toFixed(2)}`;
  const qr = await resolvePaymentQr(order, due, order.company.displayName || order.company.name, 30 * 24 * 3600 * 1000);
  if (qr.mode === 'DYNAMIC_KHQR') {
    return {
      qrText: qr.khqrPayload,
      title: 'Scan to pay / ស្កេនដើម្បីបង់ប្រាក់ (KHQR)',
      lines: [`Any Bakong bank app · ${qr.accountName} (${qr.bank})`, `Amount ${amount} is filled in · ref ${doc.documentNumber}`, `Pay online or send proof: ${url}`],
    };
  }
  if (qr.mode === 'STATIC_QR' && qr.staticQrPath) {
    return {
      imagePath: qr.staticQrPath,
      title: 'Scan to pay / ស្កេនដើម្បីបង់ប្រាក់',
      lines: [`${qr.accountName} (${qr.bank})`, `Please enter ${amount} and write ${doc.documentNumber} as the note`, `Send proof of payment: ${url}`],
    };
  }
  return {
    qrText: url,
    title: 'Scan to pay online / ស្កេនដើម្បីបង់ប្រាក់',
    lines: [`Amount due ${amount}`, 'Open with your phone camera to pay and send proof', url],
  };
}

documentStudioRouter.post(
  '/documents/:id/issue',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const existing = await prisma.generatedDocument.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!existing) throw notFound('Document');
    if (existing.status === 'VOIDED') throw new HttpError(409, 'Voided documents cannot be issued');

    const document = await prisma.generatedDocument.update({
      where: { id: existing.id },
      data: { status: 'ISSUED', issuedAt: existing.issuedAt ?? new Date() },
    });
    await audit(req, 'document.issue', 'generated_document', document.id, { companyId: company!.id, documentNumber: document.documentNumber });
    res.json({ document });
  }),
);

documentStudioRouter.post(
  '/documents/:id/record-payment',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const existing = await prisma.generatedDocument.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!existing) throw notFound('Document');
    if (existing.status === 'VOIDED') throw new HttpError(409, 'Cannot record payment on a voided document');
    if (existing.docType === 'QUOTATION') {
      throw new HttpError(409, 'A quotation is a price offer, not an invoice. Accept it in Smart CRM to create the sales order and invoice.');
    }

    const body = parse(
      z.object({
        amount: z.number().positive(),
        paymentMethod: z.string().trim().min(1).max(60),
        paymentReference: z.string().trim().max(120).optional().nullable(),
        generateReceipt: z.boolean().default(true),
        /** Cash / Bank account in the chart of accounts the money went into (e.g. 10120 ACLEDA). */
        ledgerAccountCode: z.string().trim().max(20).optional().nullable(),
        idempotencyKey: z.string().trim().min(8).max(120).optional().nullable(),
      }),
      req.body,
    );

    // An invoice made from a sale order (POS, quotation, CRM …): the payment belongs to the ORDER. Recording it there
    // updates what the customer owes (A/R list, statements), issues the receipt and posts Dr Cash/Bank · Cr A/R.
    const linkedOrder = await prisma.salesOrder.findFirst({
      where: { companyId: company!.id, invoiceDocumentId: existing.id },
      select: { id: true, orderNumber: true, grandTotal: true, paidAmount: true, status: true },
    });
    if (linkedOrder) {
      const balance = Number((linkedOrder.grandTotal - linkedOrder.paidAmount).toFixed(2));
      if (balance <= 0.004) throw new HttpError(409, `${existing.documentNumber} is already fully paid.`);
      if (body.amount > balance + 0.01) {
        throw new HttpError(409, `Amount $${body.amount.toFixed(2)} is more than what is still owed on ${existing.documentNumber} ($${balance.toFixed(2)}).`);
      }
      const result = await recordOrderPayment({
        companyId: company!.id,
        orderId: linkedOrder.id,
        amount: body.amount,
        method: paymentMethodFromLabel(body.paymentMethod),
        reference: body.paymentReference || existing.documentNumber,
        ledgerAccountCode: body.ledgerAccountCode ?? null,
        notes: `Recorded on invoice ${existing.documentNumber}`,
        idempotencyKey: body.idempotencyKey ?? null,
        actor: { id: req.user!.id, name: req.user!.name },
      });
      const document = await prisma.generatedDocument.update({
        where: { id: existing.id },
        data: { paymentMethod: body.paymentMethod, paymentReference: body.paymentReference ?? existing.paymentReference },
      });
      if (!result.duplicate) {
        await audit(req, 'commerce.payment_record', 'commerce_payment', result.payment.id, {
          companyId: company!.id,
          orderId: linkedOrder.id,
          documentId: existing.id,
          amount: body.amount,
        });
      }
      const link = await prisma.documentShareLink.findFirst({
        where: { companyId: company!.id, documentId: document.id },
        orderBy: { createdAt: 'desc' },
        select: { id: true, customerId: true, opportunityId: true },
      });
      if (link && !result.duplicate) {
        await recordShareCrmActivity({
          companyId: company!.id,
          customerId: link.customerId,
          opportunityId: link.opportunityId,
          eventKind: 'INVOICE_PAYMENT_VERIFIED',
          body: `Verified payment of ${document.currency} ${body.amount.toFixed(2)} recorded for invoice ${document.documentNumber} (${document.paymentStatus}).`,
          meta: { shareLinkId: link.id, documentId: document.id, amount: body.amount, paymentStatus: document.paymentStatus, generatedReceiptId: result.receiptDocumentId },
          actorId: req.user!.id,
          actorName: req.user!.name,
        });
      }
      res.json({ document, generatedReceiptId: result.receiptDocumentId, orderId: linkedOrder.id });
      return;
    }

    const newPaid = Number((existing.paidAmount + body.amount).toFixed(2));
    const paymentStatus = newPaid + 0.01 >= existing.totalAmount ? 'PAID' : 'PARTIAL';

    const document = await prisma.generatedDocument.update({
      where: { id: existing.id },
      data: {
        paidAmount: newPaid,
        paymentStatus,
        paymentMethod: body.paymentMethod,
        paymentReference: body.paymentReference ?? existing.paymentReference,
      },
    });

    // Trigger automation rules for PAYMENT_CONFIRMED (or generate receipt if requested)
    let generatedReceiptId: string | null = null;
    if (body.generateReceipt) {
      const receiptTpl = await prisma.documentTemplate.findFirst({
        where: { companyId: company!.id, docType: existing.docType === 'SCHOOL_REGISTRATION' ? 'TUITION_RECEIPT' : 'POS_RECEIPT', status: 'PUBLISHED' },
      });
      if (receiptTpl) {
        const rcpNo = await nextDocumentNumber(company!.id, receiptTpl.docType);
        const snap = (existing.snapshotData && typeof existing.snapshotData === 'object' ? existing.snapshotData : {}) as Record<string, unknown>;
        const rcp = await prisma.generatedDocument.create({
          data: {
            companyId: company!.id,
            templateId: receiptTpl.id,
            templateVersion: receiptTpl.currentVersion,
            documentNumber: rcpNo,
            docType: receiptTpl.docType,
            title: `Payment Receipt for ${existing.documentNumber}`,
            status: 'ISSUED',
            paymentStatus,
            paperSize: receiptTpl.paperSize,
            orientation: receiptTpl.orientation,
            language: receiptTpl.language,
            currency: existing.currency,
            subtotal: existing.subtotal,
            discountAmount: existing.discountAmount,
            taxAmount: existing.taxAmount,
            totalAmount: existing.totalAmount,
            paidAmount: body.amount,
            paymentMethod: body.paymentMethod,
            paymentReference: body.paymentReference ?? existing.documentNumber,
            counterpartyName: existing.counterpartyName,
            sourceType: 'INVOICE_PAYMENT',
            sourceId: existing.id,
            snapshotData: {
              ...snap,
              invoice: { ...((snap.invoice as object) ?? {}), number: rcpNo, date: new Date().toISOString().slice(0, 10) },
              payment: { method: body.paymentMethod, reference: body.paymentReference || existing.documentNumber, received: body.amount },
              receipt: {
                ...((snap.receipt as object) ?? {}),
                branch: company!.displayName || company!.name || 'Main Branch',
                cashier: req.user!.name || 'Cashier',
              },
            } as P.InputJsonValue,
            snapshotLayout: receiptTpl.layout as P.InputJsonValue,
            createdById: req.user!.id,
            createdByName: req.user!.name,
            issuedAt: new Date(),
          },
        });
        generatedReceiptId = rcp.id;
      }
    }

    await audit(req, 'document.record_payment', 'generated_document', document.id, {
      companyId: company!.id,
      amount: body.amount,
      paymentStatus,
      generatedReceiptId,
    });

    // If this invoice was shared via a customer link, log a verified payment event on the CRM timeline
    const sharedLink = await prisma.documentShareLink.findFirst({
      where: { companyId: company!.id, documentId: document.id },
      orderBy: { createdAt: 'desc' },
      select: { id: true, customerId: true, opportunityId: true },
    });
    if (sharedLink) {
      await recordShareCrmActivity({
        companyId: company!.id,
        customerId: sharedLink.customerId,
        opportunityId: sharedLink.opportunityId,
        eventKind: 'INVOICE_PAYMENT_VERIFIED',
        body: `Verified payment of ${document.currency} ${body.amount.toFixed(2)} recorded for invoice ${document.documentNumber} (${paymentStatus}).`,
        meta: { shareLinkId: sharedLink.id, documentId: document.id, amount: body.amount, paymentStatus, generatedReceiptId },
        actorId: req.user!.id,
        actorName: req.user!.name,
      });
    }

    res.json({ document, generatedReceiptId });
  }),
);

documentStudioRouter.post(
  '/documents/:id/void',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const existing = await prisma.generatedDocument.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!existing) throw notFound('Document');
    const body = parse(z.object({ reason: z.string().trim().min(3).max(300) }), req.body);

    const document = await prisma.generatedDocument.update({
      where: { id: existing.id },
      data: { status: 'VOIDED', voidedAt: new Date(), voidReason: body.reason },
    });
    await audit(req, 'document.void', 'generated_document', document.id, { companyId: company!.id, reason: body.reason });
    res.json({ document });
  }),
);

/** Server-side PDF export for any generated document (logs a DocumentPrintJob). */
documentStudioRouter.get(
  '/documents/:id/pdf',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const doc = await prisma.generatedDocument.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!doc) throw notFound('Document');

    const rawStyle = typeof req.query.style === 'string' ? req.query.style : 'modern';
    const style = (['modern', 'classic', 'corporate', 'minimal'].includes(rawStyle) ? rawStyle : 'modern') as 'modern' | 'classic' | 'corporate' | 'minimal';

    const payQr = (await salesInvoicePayQr(doc)) ?? (await enrollmentInvoicePayQr(doc));
    const pdfBuf = await renderDocumentPdfBuffer(doc, style, { payQr: payQr ?? undefined });
    await prisma.documentPrintJob.create({
      data: {
        companyId: company!.id,
        documentId: doc.id,
        requestedById: req.user!.id,
        requestedBy: req.user!.name,
        mode: 'PDF_EXPORT',
        paperSize: doc.paperSize,
        copies: 1,
        status: 'COMPLETED',
      },
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${doc.documentNumber}.pdf"`);
    res.send(pdfBuf);
  }),
);

documentStudioRouter.post(
  '/documents/:id/print-log',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const doc = await prisma.generatedDocument.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!doc) throw notFound('Document');
    const body = parse(
      z.object({
        mode: z.enum(['BROWSER_PRINT', 'PDF_EXPORT', 'THERMAL_ADAPTER']).default('BROWSER_PRINT'),
        copies: z.number().int().min(1).max(50).default(1),
        printerName: z.string().trim().max(120).optional(),
      }),
      req.body ?? {},
    );
    const job = await prisma.documentPrintJob.create({
      data: {
        companyId: company!.id,
        documentId: doc.id,
        requestedById: req.user!.id,
        requestedBy: req.user!.name,
        mode: body.mode,
        paperSize: doc.paperSize,
        copies: body.copies,
        printerName: body.printerName ?? null,
        status: 'COMPLETED',
      },
    });
    res.status(201).json({ printJob: job });
  }),
);

// ───────────────────────── Smart Forms & Dashboard Integrations ─────────────────────────

/** Generate a printable document directly from a Smart Form submission (preserving exact submission data). */
documentStudioRouter.post(
  '/from-smart-form/:submissionId',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const submission = await prisma.smartFormSubmission.findFirst({
      where: { id: req.params.submissionId, companyId: company!.id },
      include: { form: true },
    });
    if (!submission) throw notFound('Smart Form submission');

    const body = parse(z.object({ templateId: z.string().uuid().optional() }), req.body ?? {});
    const template = body.templateId
      ? await prisma.documentTemplate.findFirst({ where: { id: body.templateId, companyId: company!.id } })
      : await prisma.documentTemplate.findFirst({ where: { companyId: company!.id, status: 'PUBLISHED' }, orderBy: { createdAt: 'asc' } });
    if (!template) throw new HttpError(404, 'No document template found');

    const compMeta = await loadCompanyMeta(company!.id);
    const dataObj = (submission.values && typeof submission.values === 'object' ? submission.values : {}) as Record<string, unknown>;
    const docNumber = await nextDocumentNumber(company!.id, template.docType);
    const kvItems = Object.entries(dataObj).map(([k, v]) => ({
      name: k.replace(/_/g, ' '),
      quantity: 1,
      unit_price: typeof v === 'number' ? v : 0,
      total: typeof v === 'number' ? v : String(v ?? '—'),
    }));

    const doc = await withQuota(company!.id, 'documents', () => prisma.generatedDocument.create({
      data: {
        companyId: company!.id,
        templateId: template.id,
        templateVersion: template.currentVersion,
        documentNumber: docNumber,
        docType: template.docType,
        title: `${submission.form.name} — ${docNumber}`,
        status: 'ISSUED',
        paymentStatus: 'NOT_APPLICABLE',
        paperSize: template.paperSize,
        orientation: template.orientation,
        language: template.language,
        counterpartyName: String(dataObj.student_name ?? dataObj.customer_name ?? dataObj.name ?? submission.submitterName ?? ''),
        sourceType: 'SMART_FORM',
        sourceId: submission.id,
        snapshotData: {
          company: { name: compMeta.name, tin: compMeta.taxIdentifier || '' },
          invoice: { number: docNumber, date: submission.createdAt.toISOString().slice(0, 10) },
          student: {
            name: dataObj.student_name ?? dataObj.full_name ?? dataObj.name ?? '',
            id: dataObj.student_id ?? submission.id.slice(0, 8).toUpperCase(),
            grade: dataObj.grade ?? dataObj.class ?? '',
            registration_date: submission.createdAt.toISOString().slice(0, 10),
            guardian: dataObj.guardian_name ?? dataObj.parent_name ?? '',
          },
          form: dataObj,
          items: kvItems,
        } as P.InputJsonValue,
        snapshotLayout: template.layout as P.InputJsonValue,
        createdById: req.user!.id,
        createdByName: req.user!.name,
        issuedAt: new Date(),
      },
    }));
    await audit(req, 'document.from_smart_form', 'generated_document', doc.id, { companyId: company!.id, submissionId: submission.id });
    res.status(201).json({ document: doc });
  }),
);

/** Generate an A4 Portrait/Landscape Executive Report from an authorized Dashboard. */
documentStudioRouter.post(
  '/from-dashboard/:dashboardId',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    await dashboardForUser(req, req.params.dashboardId);
    const d = await loadDashboardFull(req.params.dashboardId);
    if (!d) throw notFound('Dashboard');

    const body = parse(
      z.object({
        orientation: z.enum(['PORTRAIT', 'LANDSCAPE']).default('LANDSCAPE'),
        periodLabel: z.string().trim().max(120).optional(),
      }),
      req.body ?? {},
    );

    await ensureWorkspaceDocumentPresets(company!.id, req.user!.id);
    const reportTpl = await prisma.documentTemplate.findFirst({
      where: { companyId: company!.id, docType: 'DASHBOARD_REPORT' },
    });

    const compMeta = await loadCompanyMeta(company!.id);
    const widgetResults = d.datasetId ? await runAllWidgets(d, {}) : {};
    const metricItems: { name: string; quantity: number; unit_price: string; total: string }[] = [];
    for (const w of d.widgets) {
      const r = widgetResults[w.key];
      const rd = r?.data as { kind?: string; value?: number | null } | undefined;
      if (rd?.kind === 'kpi') {
        metricItems.push({
          name: w.title,
          quantity: 1,
          unit_price: rd.value !== null && rd.value !== undefined ? rd.value.toLocaleString(undefined, { maximumFractionDigits: 2 }) : '—',
          total: 'KPI Live',
        });
      }
    }

    const docNumber = await nextDocumentNumber(company!.id, 'DASHBOARD_REPORT');
    const doc = await withQuota(company!.id, 'documents', () => prisma.generatedDocument.create({
      data: {
        companyId: company!.id,
        templateId: reportTpl?.id ?? null,
        templateVersion: reportTpl?.currentVersion ?? 1,
        documentNumber: docNumber,
        docType: 'DASHBOARD_REPORT',
        title: `${d.title} — Executive Report`,
        status: 'ISSUED',
        paymentStatus: 'NOT_APPLICABLE',
        paperSize: 'A4',
        orientation: body.orientation,
        language: 'bilingual',
        sourceType: 'DASHBOARD',
        sourceId: d.id,
        snapshotData: {
          company: { name: compMeta.name, tin: compMeta.taxIdentifier || '' },
          invoice: { number: docNumber, date: new Date().toISOString().slice(0, 10) },
          report: {
            title: d.title,
            period: body.periodLabel || 'All Time',
            dataset: d.dataset?.name ?? 'N/A',
            rows: String(d.dataset?.rowCount ?? 0),
            author: req.user!.name,
          },
          items: metricItems,
        } as P.InputJsonValue,
        snapshotLayout: (reportTpl?.layout ?? {}) as P.InputJsonValue,
        createdById: req.user!.id,
        createdByName: req.user!.name,
        issuedAt: new Date(),
      },
    }));
    await audit(req, 'document.from_dashboard', 'generated_document', doc.id, { companyId: company!.id, dashboardId: d.id });
    res.status(201).json({ document: doc });
  }),
);

// ───────────────────────── Print Queue, Automations & Settings ─────────────────────────

documentStudioRouter.get(
  '/print-queue',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const items = await prisma.documentPrintJob.findMany({
      where: { companyId: company!.id },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: { document: { select: { id: true, documentNumber: true, title: true, docType: true, status: true } } },
    });
    res.json({ items });
  }),
);

documentStudioRouter.get(
  '/automations',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const items = await prisma.documentAutomationRule.findMany({
      where: { companyId: company!.id },
      orderBy: { createdAt: 'desc' },
      include: { template: { select: { id: true, name: true, docType: true, paperSize: true } } },
    });
    res.json({ items });
  }),
);

documentStudioRouter.post(
  '/automations',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        name: z.string().trim().min(2).max(140),
        templateId: z.string().uuid(),
        triggerEvent: z.enum(['PAYMENT_CONFIRMED', 'INVOICE_ISSUED', 'STUDENT_REG_APPROVED', 'SMART_FORM_APPROVED', 'DASHBOARD_REPORT_APPROVED']),
        sourceId: z.string().uuid().optional().nullable(),
        autoIssue: z.boolean().default(true),
      }),
      req.body,
    );
    const tpl = await prisma.documentTemplate.findFirst({ where: { id: body.templateId, companyId: company!.id } });
    if (!tpl) throw notFound('Document template');
    await assertDocTypeEntitled(company!.id, tpl.docType);
    const rule = await prisma.documentAutomationRule.create({
      data: {
        companyId: company!.id,
        templateId: tpl.id,
        name: body.name,
        triggerEvent: body.triggerEvent,
        sourceId: body.sourceId ?? null,
        autoIssue: body.autoIssue,
      },
      include: { template: { select: { id: true, name: true, docType: true, paperSize: true } } },
    });
    res.status(201).json({ rule });
  }),
);

documentStudioRouter.post(
  '/automations/test-fire',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(z.object({ triggerEvent: z.string(), sourceId: z.string().min(1) }), req.body);
    const compMeta = await loadCompanyMeta(company!.id);
    const createdIds = await triggerDocumentAutomation(company!.id, body.triggerEvent, {
      sourceType: 'AUTOMATION_TEST',
      sourceId: body.sourceId,
      title: `Auto-generated (${body.triggerEvent})`,
      counterpartyName: 'Automated Event',
      snapshotData: {
        company: { name: compMeta.name, tin: compMeta.taxIdentifier || '' },
        invoice: { date: new Date().toISOString().slice(0, 10) },
      },
      createdById: req.user!.id,
      createdByName: req.user!.name,
    });
    res.json({ createdIds });
  }),
);

documentStudioRouter.delete(
  '/automations/:id',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    await prisma.documentAutomationRule.deleteMany({ where: { id: req.params.id, companyId: company!.id } });
    res.status(204).end();
  }),
);

documentStudioRouter.get(
  '/settings',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    await ensureWorkspaceDocumentPresets(company!.id, req.user!.id);
    const setting = await prisma.documentStudioSetting.findUnique({ where: { companyId: company!.id } });
    res.json({ setting });
  }),
);

documentStudioRouter.put(
  '/settings',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        defaultPaperSize: z.enum(['A4', 'A5', 'LETTER', 'THERMAL_58MM', 'THERMAL_80MM']).optional(),
        thermalWidthMm: z.number().int().refine((n) => n === 58 || n === 80).optional(),
        defaultLanguage: z.enum(['en', 'km', 'bilingual']).optional(),
        defaultCurrency: z.enum(['USD', 'KHR']).optional(),
        exchangeRateKhr: z.number().min(1000).max(10000).optional(),
        defaultTaxRatePct: z.number().min(0).max(50).optional(),
        invoicePrefix: z.string().trim().min(1).max(8).optional(),
        receiptPrefix: z.string().trim().min(1).max(8).optional(),
        schoolPrefix: z.string().trim().min(1).max(8).optional(),
        reportPrefix: z.string().trim().min(1).max(8).optional(),
        footerNoteEn: z.string().trim().max(300).optional().nullable(),
        footerNoteKm: z.string().trim().max(300).optional().nullable(),
        businessRegNo: z.string().trim().max(100).optional().nullable(),
        printerAdapterMode: z.enum(['BROWSER_AND_PDF', 'NETWORK_ESC_POS']).optional(),
      }),
      req.body,
    );
    const setting = await prisma.documentStudioSetting.upsert({
      where: { companyId: company!.id },
      create: { companyId: company!.id, ...body },
      update: body,
    });
    res.json({ setting });
  }),
);
