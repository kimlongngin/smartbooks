import { Router } from 'express';
import { assertPlanCount } from '../lib/planLimits';
import { COMPANY_ASSETS_DIR } from '../lib/payLinks';
import multer from 'multer';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { z } from 'zod';
import { config } from '../config';
import { prisma, ah, parse, HttpError, notFound } from '../lib/core';
import { requireAuth } from '../middleware/auth';
import { resolveActiveCompany, assertCompanyRole } from '../middleware/company';
import {
  getCentralizedCompanyContext,
  logCompanySettingsAudit,
  sanitizeAndMaskAccountRef,
  syncOnboardingProgress,
  ONBOARDING_STEPS,
  type OnboardingStepKey,
} from '../lib/companySettingsEngine';

const assetsBaseDir = COMPANY_ASSETS_DIR;
mkdirSync(assetsBaseDir, { recursive: true });

const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const assetUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 3 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_IMAGE_MIMES.has(file.mimetype)) cb(null, true);
    else cb(new HttpError(400, 'Only PNG, JPEG, or WebP images up to 3 MB are allowed'));
  },
});

function saveCompanyAsset(companyId: string, prefix: string, file: Express.Multer.File) {
  const dir = join(assetsBaseDir, companyId);
  mkdirSync(dir, { recursive: true });
  const ext = extname(file.originalname).toLowerCase() || (file.mimetype === 'image/png' ? '.png' : '.jpg');
  const safeExt = ['.png', '.jpg', '.jpeg', '.webp'].includes(ext) ? ext : '.png';
  const filename = `${prefix}-${randomUUID().slice(0, 10)}${safeExt}`;
  writeFileSync(join(dir, filename), file.buffer);
  return { filename, url: `/api/v1/public/company-assets/${companyId}/${filename}` };
}

/** Public static asset server for company logos, signatures, stamps, and static QR images */
export const publicCompanyAssetsRouter = Router();
publicCompanyAssetsRouter.get('/:companyId/:filename', (req, res) => {
  const safeCompany = req.params.companyId.replace(/[^a-zA-Z0-9-]/g, '');
  const safeFile = req.params.filename.replace(/[^a-zA-Z0-9._-]/g, '');
  const fullPath = join(assetsBaseDir, safeCompany, safeFile);
  if (!existsSync(fullPath)) return res.status(404).end();
  const ext = extname(safeFile).toLowerCase();
  const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
  res.setHeader('Content-Type', mime);
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.send(readFileSync(fullPath));
});

/** Authenticated Centralized Company Setup & Settings Router */
export const companySettingsRouter = Router();
companySettingsRouter.use(requireAuth);

/** Full Centralized Settings Overview (Profile, Branding, Branches, Payment Methods, Policies, Onboarding, Audit) */
companySettingsRouter.get(
  '/overview',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN'); // Company Setup is an Owner/Admin area
    const branchId = typeof req.query.branchId === 'string' ? req.query.branchId : undefined;
    const [ctx, auditTrail] = await Promise.all([
      getCentralizedCompanyContext(company!.id, branchId),
      prisma.companySettingsAudit.findMany({
        where: { companyId: company!.id },
        orderBy: { createdAt: 'desc' },
        take: 30,
      }),
    ]);
    res.json({
      ...ctx,
      myRole: company!.role,
      canManage: company!.role === 'OWNER' || company!.role === 'ADMIN',
      auditTrail,
    });
  }),
);

/** Update Company Profile (Legal/Display/Khmer Name, Category, Reg #, TIN, Contacts, Address) */
companySettingsRouter.patch(
  '/profile',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const body = parse(
      z.object({
        name: z.string().trim().min(1).max(160).optional(),
        displayName: z.string().trim().max(160).optional().nullable(),
        nameKm: z.string().trim().max(200).optional().nullable(),
        industry: z.string().trim().max(120).optional().nullable(),
        companyType: z.string().trim().max(80).optional().nullable(),
        registrationNumber: z.string().trim().max(120).optional().nullable(),
        taxIdentifier: z.string().trim().max(120).optional().nullable(),
        email: z.string().trim().email().optional().nullable().or(z.literal('')),
        phone: z.string().trim().max(60).optional().nullable(),
        website: z.string().trim().max(200).optional().nullable(),
        address: z.string().trim().max(300).optional().nullable(),
        city: z.string().trim().max(100).optional().nullable(),
        province: z.string().trim().max(100).optional().nullable(),
        country: z.string().trim().max(100).optional().nullable(),
        description: z.string().trim().max(1000).optional().nullable(),
        baseCurrency: z.enum(['USD', 'KHR']).optional(),
        preferredLanguage: z.enum(['en', 'km', 'bilingual']).optional(),
      }),
      req.body,
    );

    const { nameKm, ...companyFields } = body;
    const updated = await prisma.company.update({
      where: { id: company!.id },
      data: {
        ...companyFields,
        ...(body.email === '' ? { email: null } : {}),
      },
    });

    if (nameKm !== undefined) {
      await prisma.companyBranding.upsert({
        where: { companyId: company!.id },
        create: { companyId: company!.id, nameKm },
        update: { nameKm },
      });
    }

    const onboarding = await syncOnboardingProgress(company!.id, 'company_info');
    await logCompanySettingsAudit({
      companyId: company!.id,
      section: 'PROFILE',
      action: 'PROFILE_UPDATED',
      entityId: company!.id,
      actorId: req.user!.id,
      actorName: req.user!.name,
      afterJson: body,
    });

    res.json({ company: updated, onboarding });
  }),
);

/** Update Branding Colors & Notes */
companySettingsRouter.patch(
  '/branding',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const body = parse(
      z.object({
        nameKm: z.string().trim().max(200).optional().nullable(),
        primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
        secondaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
        accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
        invoiceHeaderNote: z.string().trim().max(300).optional().nullable(),
      }),
      req.body,
    );

    const branding = await prisma.companyBranding.upsert({
      where: { companyId: company!.id },
      create: { companyId: company!.id, ...body },
      update: body,
    });
    const onboarding = await syncOnboardingProgress(company!.id, 'branding');
    await logCompanySettingsAudit({
      companyId: company!.id,
      section: 'BRANDING',
      action: 'BRANDING_UPDATED',
      entityId: branding.id,
      actorId: req.user!.id,
      actorName: req.user!.name,
      afterJson: body,
    });
    res.json({ branding, onboarding });
  }),
);

/** Upload Branding Image (logo | altLogo | signature | stamp) */
companySettingsRouter.post(
  '/branding/upload',
  assetUpload.single('file'),
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    if (!req.file) throw new HttpError(400, 'Image file is required');
    const assetType = String(req.body?.assetType || 'logo');
    if (!['logo', 'altLogo', 'signature', 'stamp'].includes(assetType)) {
      throw new HttpError(400, 'assetType must be logo, altLogo, signature, or stamp');
    }

    const saved = saveCompanyAsset(company!.id, assetType, req.file);
    if (assetType === 'logo') {
      await prisma.company.update({ where: { id: company!.id }, data: { logoUrl: saved.url } });
    } else {
      const col = assetType === 'altLogo' ? 'altLogoUrl' : assetType === 'signature' ? 'signatureUrl' : 'stampUrl';
      await prisma.companyBranding.upsert({
        where: { companyId: company!.id },
        create: { companyId: company!.id, [col]: saved.url },
        update: { [col]: saved.url },
      });
    }

    const onboarding = await syncOnboardingProgress(company!.id, 'branding');
    await logCompanySettingsAudit({
      companyId: company!.id,
      section: 'BRANDING',
      action: `UPLOAD_${assetType.toUpperCase()}`,
      actorId: req.user!.id,
      actorName: req.user!.name,
      afterJson: { assetType, url: saved.url },
    });

    res.status(201).json({ assetType, url: saved.url, onboarding });
  }),
);

// ───────────────────────── Branches ─────────────────────────

const branchSchema = z.object({
  code: z.string().trim().min(1).max(24),
  name: z.string().trim().min(1).max(120),
  nameKm: z.string().trim().max(160).optional().nullable(),
  isHeadOffice: z.boolean().default(false),
  phone: z.string().trim().max(60).optional().nullable(),
  email: z.string().trim().email().optional().nullable().or(z.literal('')),
  address: z.string().trim().max(300).optional().nullable(),
  city: z.string().trim().max(100).optional().nullable(),
  province: z.string().trim().max(100).optional().nullable(),
  country: z.string().trim().max(100).optional().nullable(),
  isActive: z.boolean().default(true),
});

companySettingsRouter.post(
  '/branches',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const body = parse(branchSchema, req.body);
    await assertPlanCount(company!.id, 'branches');

    if (body.isHeadOffice) {
      await prisma.companyBranch.updateMany({ where: { companyId: company!.id }, data: { isHeadOffice: false } });
    }
    const branch = await prisma.companyBranch.create({
      data: { companyId: company!.id, ...body, email: body.email || null },
    });
    const onboarding = await syncOnboardingProgress(company!.id, 'branches');
    await logCompanySettingsAudit({
      companyId: company!.id,
      section: 'BRANCH',
      action: 'BRANCH_CREATED',
      entityId: branch.id,
      actorId: req.user!.id,
      actorName: req.user!.name,
      afterJson: { code: branch.code, name: branch.name },
    });
    res.status(201).json({ branch, onboarding });
  }),
);

companySettingsRouter.patch(
  '/branches/:id',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const existing = await prisma.companyBranch.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!existing) throw notFound('Branch');
    const body = parse(branchSchema.partial(), req.body);

    if (body.isHeadOffice) {
      await prisma.companyBranch.updateMany({ where: { companyId: company!.id }, data: { isHeadOffice: false } });
    }
    const branch = await prisma.companyBranch.update({
      where: { id: existing.id },
      data: { ...body, ...(body.email === '' ? { email: null } : {}) },
    });
    await logCompanySettingsAudit({
      companyId: company!.id,
      section: 'BRANCH',
      action: 'BRANCH_UPDATED',
      entityId: branch.id,
      actorId: req.user!.id,
      actorName: req.user!.name,
      afterJson: body,
    });
    res.json({ branch });
  }),
);

// ───────────────────────── Multiple SME Payment Methods & Static QR Codes ─────────────────────────

const paymentMethodSchema = z.object({
  branchId: z.string().uuid().optional().nullable(),
  methodType: z.enum(['BAKONG_KHQR', 'BANK_TRANSFER', 'CASH', 'CARD_PROVIDER', 'OTHER']).default('BAKONG_KHQR'),
  providerName: z.string().trim().min(1).max(120),
  accountDisplayName: z.string().trim().min(1).max(160),
  accountOwnerName: z.string().trim().max(160).optional().nullable(),
  accountRef: z.string().trim().max(80).optional().nullable(),
  currency: z.enum(['USD', 'KHR']).default('USD'),
  isPrimary: z.boolean().default(false),
  isDefaultForInvoices: z.boolean().default(false),
  isActive: z.boolean().default(true),
  sortOrder: z.number().int().min(0).default(0),
  verificationCapability: z.enum(['STATIC_QR_MANUAL', 'PROVIDER_VERIFIED_DYNAMIC']).default('STATIC_QR_MANUAL'),
  providerCredentialRef: z.string().trim().max(120).optional().nullable(),
  // Public Bakong receiving ID (e.g. "myshop@aclb"); lets order payment links show an exact-amount KHQR.
  bakongAccountId: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9._-]{2,40}@[A-Za-z0-9]{2,16}$/, 'Bakong ID looks like name@bank, e.g. myshop@aclb')
    .optional()
    .nullable()
    .or(z.literal('').transform(() => null)),
  notes: z.string().trim().max(300).optional().nullable(),
});

companySettingsRouter.post(
  '/payment-methods',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const body = parse(paymentMethodSchema, req.body);

    if (body.branchId) {
      const br = await prisma.companyBranch.findFirst({ where: { id: body.branchId, companyId: company!.id } });
      if (!br) throw notFound('Branch');
    }

    const maskedAccountRef = sanitizeAndMaskAccountRef(body.accountRef);
    if (body.isDefaultForInvoices) {
      await prisma.companyPaymentMethod.updateMany({ where: { companyId: company!.id }, data: { isDefaultForInvoices: false } });
    }
    if (body.isPrimary) {
      await prisma.companyPaymentMethod.updateMany({ where: { companyId: company!.id, branchId: body.branchId ?? null }, data: { isPrimary: false } });
    }

    const { accountRef: _ignored, ...rest } = body;
    const method = await prisma.companyPaymentMethod.create({
      data: {
        companyId: company!.id,
        ...rest,
        branchId: body.branchId ?? null,
        maskedAccountRef,
      },
      include: { branch: { select: { id: true, code: true, name: true } } },
    });

    const onboarding = await syncOnboardingProgress(company!.id, 'payment_methods');
    await logCompanySettingsAudit({
      companyId: company!.id,
      section: 'PAYMENT_METHOD',
      action: 'PAYMENT_METHOD_CREATED',
      entityId: method.id,
      actorId: req.user!.id,
      actorName: req.user!.name,
      afterJson: { providerName: method.providerName, methodType: method.methodType, maskedAccountRef },
    });
    res.status(201).json({ paymentMethod: method, onboarding });
  }),
);

companySettingsRouter.patch(
  '/payment-methods/:id',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const existing = await prisma.companyPaymentMethod.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!existing) throw notFound('Payment method');
    const body = parse(paymentMethodSchema.partial(), req.body);

    const maskedAccountRef = body.accountRef !== undefined ? sanitizeAndMaskAccountRef(body.accountRef) : undefined;
    if (body.isDefaultForInvoices) {
      await prisma.companyPaymentMethod.updateMany({ where: { companyId: company!.id }, data: { isDefaultForInvoices: false } });
    }
    if (body.isPrimary) {
      await prisma.companyPaymentMethod.updateMany({
        where: { companyId: company!.id, branchId: body.branchId !== undefined ? body.branchId : existing.branchId },
        data: { isPrimary: false },
      });
    }

    const { accountRef: _ignored, ...rest } = body;
    const method = await prisma.companyPaymentMethod.update({
      where: { id: existing.id },
      data: {
        ...rest,
        ...(maskedAccountRef !== undefined ? { maskedAccountRef } : {}),
      },
      include: { branch: { select: { id: true, code: true, name: true } } },
    });
    await logCompanySettingsAudit({
      companyId: company!.id,
      section: 'PAYMENT_METHOD',
      action: 'PAYMENT_METHOD_UPDATED',
      entityId: method.id,
      actorId: req.user!.id,
      actorName: req.user!.name,
      afterJson: { isActive: method.isActive, isDefaultForInvoices: method.isDefaultForInvoices, isPrimary: method.isPrimary },
    });
    res.json({ paymentMethod: method });
  }),
);

companySettingsRouter.post(
  '/payment-methods/:id/qr-upload',
  assetUpload.single('file'),
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const existing = await prisma.companyPaymentMethod.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!existing) throw notFound('Payment method');
    if (!req.file) throw new HttpError(400, 'QR image file is required');

    const saved = saveCompanyAsset(company!.id, `qr-${existing.id.slice(0, 6)}`, req.file);
    const method = await prisma.companyPaymentMethod.update({
      where: { id: existing.id },
      data: { staticQrUrl: saved.url },
    });
    await logCompanySettingsAudit({
      companyId: company!.id,
      section: 'PAYMENT_METHOD',
      action: 'QR_UPLOADED',
      entityId: method.id,
      actorId: req.user!.id,
      actorName: req.user!.name,
      afterJson: { staticQrUrl: saved.url },
    });
    res.status(201).json({ paymentMethod: method, url: saved.url });
  }),
);

// ───────────────────────── Versioned Bilingual Business Policies ─────────────────────────

const policySchema = z.object({
  policyType: z.enum(['SALES_TERMS', 'PAYMENT_TERMS', 'RETURN_REFUND', 'DELIVERY', 'CANCELLATION', 'INVOICE_NOTES', 'INVENTORY', 'OTHER']),
  title: z.string().trim().min(2).max(160),
  titleKm: z.string().trim().max(200).optional().nullable(),
  contentEn: z.string().trim().min(2).max(4000),
  contentKm: z.string().trim().max(4000).optional().nullable(),
  effectiveFrom: z.string().optional(),
});

companySettingsRouter.post(
  '/policies',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const body = parse(policySchema, req.body);

    const latest = await prisma.companyPolicy.findFirst({
      where: { companyId: company!.id, policyType: body.policyType },
      orderBy: { version: 'desc' },
    });
    const nextVersion = (latest?.version ?? 0) + 1;

    // Deactivate older active versions of the same policyType so version history is preserved
    await prisma.companyPolicy.updateMany({
      where: { companyId: company!.id, policyType: body.policyType, isActive: true },
      data: { isActive: false },
    });

    const policy = await prisma.companyPolicy.create({
      data: {
        companyId: company!.id,
        policyType: body.policyType,
        title: body.title,
        titleKm: body.titleKm ?? null,
        contentEn: body.contentEn,
        contentKm: body.contentKm ?? null,
        version: nextVersion,
        effectiveFrom: body.effectiveFrom ? new Date(body.effectiveFrom) : new Date(),
        isActive: true,
        updatedByName: req.user!.name,
      },
    });

    const onboarding = await syncOnboardingProgress(company!.id, 'policies');
    await logCompanySettingsAudit({
      companyId: company!.id,
      section: 'POLICY',
      action: `POLICY_V${nextVersion}_PUBLISHED`,
      entityId: policy.id,
      actorId: req.user!.id,
      actorName: req.user!.name,
      afterJson: { policyType: policy.policyType, version: nextVersion, title: policy.title },
    });
    res.status(201).json({ policy, onboarding });
  }),
);

// ───────────────────────── Document Settings Bridge & Onboarding Progress ─────────────────────────

companySettingsRouter.patch(
  '/document-settings',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const body = parse(
      z.object({
        defaultPaperSize: z.enum(['A4', 'A5', 'THERMAL_80MM', 'THERMAL_58MM']).optional(),
        thermalWidthMm: z.number().int().optional(),
        defaultLanguage: z.enum(['en', 'km', 'bilingual']).optional(),
        defaultCurrency: z.enum(['USD', 'KHR']).optional(),
        exchangeRateKhr: z.number().positive().optional(),
        defaultTaxRatePct: z.number().min(0).max(50).optional(),
        invoicePrefix: z.string().trim().min(1).max(12).optional(),
        receiptPrefix: z.string().trim().min(1).max(12).optional(),
        schoolPrefix: z.string().trim().min(1).max(12).optional(),
        reportPrefix: z.string().trim().min(1).max(12).optional(),
        footerNoteEn: z.string().trim().max(500).optional().nullable(),
        footerNoteKm: z.string().trim().max(500).optional().nullable(),
      }),
      req.body,
    );

    const docSettings = await prisma.documentStudioSetting.upsert({
      where: { companyId: company!.id },
      create: { companyId: company!.id, ...body },
      update: body,
    });
    await logCompanySettingsAudit({
      companyId: company!.id,
      section: 'DOCUMENTS',
      action: 'DOCUMENT_SETTINGS_UPDATED',
      entityId: docSettings.id,
      actorId: req.user!.id,
      actorName: req.user!.name,
      afterJson: body,
    });
    res.json({ docSettings });
  }),
);

companySettingsRouter.patch(
  '/onboarding',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const body = parse(
      z.object({
        currentStep: z.number().int().min(1).max(7).optional(),
        completedStep: z.enum(ONBOARDING_STEPS).optional(),
        markCompleted: z.boolean().optional(),
      }),
      req.body,
    );

    const onboarding = await syncOnboardingProgress(
      company!.id,
      body.completedStep as OnboardingStepKey | undefined,
      body.currentStep,
      body.markCompleted,
    );
    await logCompanySettingsAudit({
      companyId: company!.id,
      section: 'ONBOARDING',
      action: body.markCompleted ? 'ONBOARDING_COMPLETED' : 'ONBOARDING_STEP_SAVED',
      actorId: req.user!.id,
      actorName: req.user!.name,
      afterJson: { currentStep: onboarding.currentStep, completionPct: onboarding.completionPct, isCompleted: onboarding.isCompleted },
    });
    res.json({ onboarding });
  }),
);
