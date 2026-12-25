import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { extname, join } from "node:path";
import { Router, type Request } from "express";
import multer from "multer";
import { z } from "zod";
import type { Prisma } from "@dataflow/database";
import { sanitizeExportCell } from "@dataflow/shared";
import { config } from "../config";
import { ah, audit, HttpError, paging, prisma } from "../lib/core";
import { requireAuth } from "../middleware/auth";
import { requireCompany } from "../middleware/company";
import {
  assertFeatureAllowed,
  assertWriteAllowed,
  reserveQuota,
} from "../lib/subscriptions";
import {
  detectReportingSpec,
  generateSmartFormFromPrompt,
  queryFormAnalytics,
  syncSubmissionToAnalytics,
  validateSubmissionValues,
  type CrossFieldRule,
  type FormFieldDef,
  type ValidationErrorItem,
} from "../lib/smartFormsEngine";

const formAttachmentsDir = join(config.uploadDir, "..", "form-attachments");
mkdirSync(formAttachmentsDir, { recursive: true });

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return `${base || "form"}-${randomUUID().slice(0, 6)}`;
}

export async function resolveUserFormCaps(
  formId: string,
  userId: string,
  companyRole: string | null | undefined,
  isSystemAdmin: boolean,
) {
  if (isSystemAdmin || companyRole === "OWNER" || companyRole === "ADMIN") {
    return {
      canCreate: true,
      canEdit: true,
      canSubmit: true,
      canApprove: true,
      canExport: true,
      canView: true,
    };
  }
  const perms = await prisma.smartFormPermission.findMany({
    where: { formId, OR: [{ userId }, { userId: null }] },
  });
  if (perms.length === 0) {
    // Default workspace MEMBER caps: submit & view; VIEWER: view only
    const isMember = companyRole === "MEMBER";
    return {
      canCreate: isMember,
      canEdit: isMember,
      canSubmit: isMember,
      canApprove: false,
      canExport: isMember,
      canView: true,
    };
  }
  return perms.reduce(
    (acc, p) => ({
      canCreate: acc.canCreate || p.canCreate,
      canEdit: acc.canEdit || p.canEdit,
      canSubmit: acc.canSubmit || p.canSubmit,
      canApprove: acc.canApprove || p.canApprove,
      canExport: acc.canExport || p.canExport,
      canView: acc.canView || p.canView,
    }),
    {
      canCreate: false,
      canEdit: false,
      canSubmit: false,
      canApprove: false,
      canExport: false,
      canView: false,
    },
  );
}

// ───────────────────────────── 1. Workspace Smart Forms Router ─────────────────────────────

export const smartFormsRouter = Router();
smartFormsRouter.use(requireAuth, requireCompany("VIEWER"));

/** Workspace Smart Forms Admin Overview */
smartFormsRouter.get(
  "/overview",
  ah(async (req, res) => {
    const companyId = req.company!.id;
    const [
      totalForms,
      publishedForms,
      draftForms,
      totalSubmissions,
      pendingApprovals,
      rejectedSubmissions,
      approvedSubmissions,
      dashboards,
      recentActions,
    ] = await Promise.all([
      prisma.smartForm.count({ where: { companyId } }),
      prisma.smartForm.count({ where: { companyId, status: "PUBLISHED" } }),
      prisma.smartForm.count({ where: { companyId, status: "DRAFT" } }),
      prisma.smartFormSubmission.count({
        where: { companyId, status: { not: "DRAFT" } },
      }),
      prisma.smartFormSubmission.count({
        where: { companyId, status: "PENDING_APPROVAL" },
      }),
      prisma.smartFormSubmission.count({
        where: { companyId, status: "REJECTED" },
      }),
      prisma.smartFormSubmission.count({
        where: { companyId, status: "APPROVED" },
      }),
      prisma.smartFormDashboardMapping.findMany({
        where: { companyId },
        include: {
          form: {
            select: { id: true, name: true, nameKm: true, status: true },
          },
        },
        orderBy: { updatedAt: "desc" },
        take: 10,
      }),
      prisma.smartFormApprovalAction.findMany({
        where: { submission: { companyId } },
        include: {
          submission: {
            select: {
              id: true,
              formId: true,
              form: { select: { name: true } },
            },
          },
        },
        orderBy: { createdAt: "desc" },
        take: 12,
      }),
    ]);

    const unsyncedApproved = await prisma.smartFormSubmission.count({
      where: { companyId, status: "APPROVED", etlSyncedAt: null },
    });

    res.json({
      metrics: {
        totalForms,
        publishedForms,
        draftForms,
        totalSubmissions,
        pendingApprovals,
        rejectedSubmissions,
        approvedSubmissions,
        dashboardsCount: dashboards.length,
        dataQualityIssues: rejectedSubmissions + unsyncedApproved,
      },
      dashboards,
      recentActivity: recentActions,
    });
  }),
);

/** Workspace Approval Inbox */
smartFormsRouter.get(
  "/approvals/inbox",
  ah(async (req, res) => {
    const companyId = req.company!.id;
    const status = String(req.query.status ?? "PENDING_APPROVAL");
    const items = await prisma.smartFormSubmission.findMany({
      where: {
        companyId,
        status:
          status === "ALL"
            ? { in: ["PENDING_APPROVAL", "APPROVED", "REJECTED"] }
            : (status as any),
      },
      include: {
        form: {
          select: { id: true, name: true, nameKm: true, category: true },
        },
        approvalActions: { orderBy: { createdAt: "desc" }, take: 5 },
      },
      orderBy: { submittedAt: "desc" },
      take: 100,
    });
    res.json({ items });
  }),
);

/** AI Form Schema Generator (returns draft for user review — never auto-publishes) */
smartFormsRouter.post(
  "/ai-generate",
  requireCompany("MEMBER"),
  ah(async (req, res) => {
    const companyId = req.company!.id;
    const { prompt } = z
      .object({ prompt: z.string().trim().min(5).max(1000) })
      .parse(req.body);
    await assertFeatureAllowed(companyId, "aiFormGeneration");
    await reserveQuota(companyId, "ai");
    const draft = await generateSmartFormFromPrompt(prompt);
    await audit(req, "smart_form.ai_generated", "smart_form", null, {
      companyId,
      provider: draft.provider,
      fieldCount: draft.fields.length,
    });
    res.json({ draft, requiresUserReview: true });
  }),
);

/** List workspace Smart Forms */
smartFormsRouter.get(
  "/",
  ah(async (req, res) => {
    const companyId = req.company!.id;
    const status = String(req.query.status ?? "").trim();
    const q = String(req.query.q ?? "").trim();
    const where: Prisma.SmartFormWhereInput = { companyId };
    if (status && ["DRAFT", "PUBLISHED", "ARCHIVED"].includes(status))
      where.status = status as any;
    if (q) {
      where.OR = [
        { name: { contains: q, mode: "insensitive" } },
        { description: { contains: q, mode: "insensitive" } },
        { category: { contains: q, mode: "insensitive" } },
      ];
    }

    const forms = await prisma.smartForm.findMany({
      where,
      include: {
        dashboardMapping: {
          select: {
            id: true,
            title: true,
            syncedRowCount: true,
            lastSyncedAt: true,
          },
        },
        _count: {
          select: { submissions: true, versions: true, approvalSteps: true },
        },
      },
      orderBy: { updatedAt: "desc" },
    });

    const pendingCounts = await prisma.smartFormSubmission.groupBy({
      by: ["formId"],
      where: { companyId, status: "PENDING_APPROVAL" },
      _count: true,
    });
    const pendingMap = Object.fromEntries(
      pendingCounts.map((p) => [p.formId, p._count]),
    );

    res.json({
      items: forms.map((f) => ({
        ...f,
        pendingApprovals: pendingMap[f.id] ?? 0,
      })),
    });
  }),
);

const createFormSchema = z.object({
  name: z.string().trim().min(2).max(120),
  nameKm: z.string().trim().max(120).optional().nullable(),
  description: z.string().trim().max(500).optional().nullable(),
  descriptionKm: z.string().trim().max(500).optional().nullable(),
  category: z.string().trim().max(60).default("General"),
  settings: z
    .object({
      approvalRequired: z.boolean().default(false),
      allowDrafts: z.boolean().default(true),
      allowPublicSubmit: z.boolean().default(false),
      reportingEnabled: z.boolean().default(true),
    })
    .default({}),
  fields: z.array(z.any()).default([]),
  rules: z.array(z.any()).default([]),
  approvalSteps: z
    .array(
      z.object({
        stepOrder: z.number().int().min(1),
        name: z.string().min(1).max(80),
        approverRole: z
          .enum([
            "FORM_OWNER",
            "FORM_DESIGNER",
            "DATA_ENTRY",
            "REVIEWER",
            "DASHBOARD_VIEWER",
            "WORKSPACE_ADMIN",
          ])
          .default("REVIEWER"),
        approverUserId: z.string().uuid().optional().nullable(),
      }),
    )
    .default([]),
});

/** Create Smart Form (enforces maxForms subscription quota) */
smartFormsRouter.post(
  "/",
  requireCompany("MEMBER"),
  ah(async (req, res) => {
    const companyId = req.company!.id;
    const { entitlements } = await assertWriteAllowed(companyId);
    const body = createFormSchema.parse(req.body);

    if (entitlements.maxForms >= 0) {
      const currentCount = await prisma.smartForm.count({
        where: { companyId, status: { not: "ARCHIVED" } },
      });
      if (currentCount >= entitlements.maxForms) {
        throw new HttpError(
          402,
          `Smart Forms limit reached (${currentCount}/${entitlements.maxForms}). Upgrade your plan to create more forms.`,
        );
      }
    }
    if (body.settings.approvalRequired || body.approvalSteps.length > 0) {
      await assertFeatureAllowed(companyId, "formApprovalWorkflows");
    }
    if (body.settings.allowPublicSubmit) {
      await assertFeatureAllowed(companyId, "publicFormAccess");
    }

    const form = await prisma.smartForm.create({
      data: {
        companyId,
        ownerId: req.user!.id,
        slug: slugify(body.name),
        name: body.name,
        nameKm: body.nameKm ?? null,
        description: body.description ?? null,
        descriptionKm: body.descriptionKm ?? null,
        category: body.category,
        status: "DRAFT",
        settings: body.settings as Prisma.InputJsonValue,
        draftSchema: body.fields as Prisma.InputJsonValue,
        draftRules: body.rules as Prisma.InputJsonValue,
        approvalSteps: body.approvalSteps.length
          ? {
              create: body.approvalSteps.map((s) => ({
                stepOrder: s.stepOrder,
                name: s.name,
                approverRole: s.approverRole,
                approverUserId: s.approverUserId ?? null,
              })),
            }
          : undefined,
        permissions: {
          create: [
            {
              userId: req.user!.id,
              role: "FORM_OWNER",
              canCreate: true,
              canEdit: true,
              canSubmit: true,
              canApprove: true,
              canExport: true,
              canView: true,
            },
          ],
        },
      },
      include: {
        approvalSteps: { orderBy: { stepOrder: "asc" } },
        permissions: true,
      },
    });

    await audit(req, "smart_form.created", "smart_form", form.id, {
      companyId,
      name: form.name,
    });
    res.status(201).json({ form });
  }),
);

/** Duplicate Smart Form */
smartFormsRouter.post(
  "/:id/duplicate",
  requireCompany("MEMBER"),
  ah(async (req, res) => {
    const companyId = req.company!.id;
    const { entitlements } = await assertWriteAllowed(companyId);
    const src = await prisma.smartForm.findFirst({
      where: { id: req.params.id, companyId },
      include: { approvalSteps: { orderBy: { stepOrder: "asc" } } },
    });
    if (!src) throw new HttpError(404, "Form not found");

    if (entitlements.maxForms >= 0) {
      const currentCount = await prisma.smartForm.count({
        where: { companyId, status: { not: "ARCHIVED" } },
      });
      if (currentCount >= entitlements.maxForms) {
        throw new HttpError(
          402,
          `Smart Forms limit reached (${currentCount}/${entitlements.maxForms}).`,
        );
      }
    }

    const copy = await prisma.smartForm.create({
      data: {
        companyId,
        ownerId: req.user!.id,
        slug: slugify(`${src.name}-copy`),
        name: `${src.name} (Copy)`,
        nameKm: src.nameKm ? `${src.nameKm} (ច្បាប់ចម្លង)` : null,
        description: src.description,
        descriptionKm: src.descriptionKm,
        category: src.category,
        status: "DRAFT",
        settings: src.settings as Prisma.InputJsonValue,
        draftSchema: src.draftSchema as Prisma.InputJsonValue,
        draftRules: src.draftRules as Prisma.InputJsonValue,
        approvalSteps: src.approvalSteps.length
          ? {
              create: src.approvalSteps.map((s) => ({
                stepOrder: s.stepOrder,
                name: s.name,
                approverRole: s.approverRole,
                approverUserId: s.approverUserId,
              })),
            }
          : undefined,
      },
    });
    res.status(201).json({ form: copy });
  }),
);

/** Get single Smart Form detail */
smartFormsRouter.get(
  "/:id",
  ah(async (req, res) => {
    const companyId = req.company!.id;
    const form = await prisma.smartForm.findFirst({
      where: { id: req.params.id, companyId },
      include: {
        versions: { orderBy: { version: "desc" }, take: 20 },
        approvalSteps: { orderBy: { stepOrder: "asc" } },
        permissions: true,
        dashboardMapping: true,
        _count: { select: { submissions: true } },
      },
    });
    if (!form) throw new HttpError(404, "Form not found");
    const datasets = await prisma.dataset.findMany({
      where: { companyId },
      select: { id: true, name: true },
      orderBy: { createdAt: "desc" },
      take: 30,
    });
    const caps = await resolveUserFormCaps(
      form.id,
      req.user!.id,
      req.company!.role,
      req.user!.role === "ADMIN",
    );
    res.json({ form, datasets, capabilities: caps });
  }),
);

/** Update Smart Form Draft / Settings / Approval Steps / Permissions */
smartFormsRouter.patch(
  "/:id",
  requireCompany("MEMBER"),
  ah(async (req, res) => {
    const companyId = req.company!.id;
    await assertWriteAllowed(companyId);
    const existing = await prisma.smartForm.findFirst({
      where: { id: req.params.id, companyId },
    });
    if (!existing) throw new HttpError(404, "Form not found");

    const caps = await resolveUserFormCaps(
      existing.id,
      req.user!.id,
      req.company!.role,
      req.user!.role === "ADMIN",
    );
    if (!caps.canEdit)
      throw new HttpError(403, "You do not have permission to edit this form");

    const body = z
      .object({
        name: z.string().trim().min(2).max(120).optional(),
        nameKm: z.string().trim().max(120).optional().nullable(),
        description: z.string().trim().max(500).optional().nullable(),
        descriptionKm: z.string().trim().max(500).optional().nullable(),
        category: z.string().trim().max(60).optional(),
        settings: z.record(z.any()).optional(),
        draftSchema: z.array(z.any()).optional(),
        draftRules: z.array(z.any()).optional(),
        approvalSteps: z
          .array(
            z.object({
              stepOrder: z.number().int().min(1),
              name: z.string().min(1).max(80),
              approverRole: z.enum([
                "FORM_OWNER",
                "FORM_DESIGNER",
                "DATA_ENTRY",
                "REVIEWER",
                "DASHBOARD_VIEWER",
                "WORKSPACE_ADMIN",
              ]),
              approverUserId: z.string().uuid().optional().nullable(),
            }),
          )
          .optional(),
        permissions: z
          .array(
            z.object({
              userId: z.string().uuid().optional().nullable(),
              role: z.enum([
                "FORM_OWNER",
                "FORM_DESIGNER",
                "DATA_ENTRY",
                "REVIEWER",
                "DASHBOARD_VIEWER",
                "WORKSPACE_ADMIN",
              ]),
              canCreate: z.boolean(),
              canEdit: z.boolean(),
              canSubmit: z.boolean(),
              canApprove: z.boolean(),
              canExport: z.boolean(),
              canView: z.boolean(),
            }),
          )
          .optional(),
      })
      .parse(req.body);

    if (
      body.settings?.approvalRequired ||
      (body.approvalSteps && body.approvalSteps.length > 0)
    ) {
      await assertFeatureAllowed(companyId, "formApprovalWorkflows");
    }
    if (body.settings?.allowPublicSubmit) {
      await assertFeatureAllowed(companyId, "publicFormAccess");
    }

    const updated = await prisma.$transaction(async (tx) => {
      if (body.approvalSteps) {
        await tx.smartFormApprovalStep.deleteMany({
          where: { formId: existing.id },
        });
        if (body.approvalSteps.length) {
          await tx.smartFormApprovalStep.createMany({
            data: body.approvalSteps.map((s) => ({
              formId: existing.id,
              stepOrder: s.stepOrder,
              name: s.name,
              approverRole: s.approverRole,
              approverUserId: s.approverUserId ?? null,
            })),
          });
        }
      }
      if (body.permissions) {
        await tx.smartFormPermission.deleteMany({
          where: { formId: existing.id },
        });
        if (body.permissions.length) {
          await tx.smartFormPermission.createMany({
            data: body.permissions.map((p) => ({
              formId: existing.id,
              ...p,
              userId: p.userId ?? null,
            })),
          });
        }
      }
      return tx.smartForm.update({
        where: { id: existing.id },
        data: {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.nameKm !== undefined ? { nameKm: body.nameKm } : {}),
          ...(body.description !== undefined
            ? { description: body.description }
            : {}),
          ...(body.descriptionKm !== undefined
            ? { descriptionKm: body.descriptionKm }
            : {}),
          ...(body.category !== undefined ? { category: body.category } : {}),
          ...(body.settings !== undefined
            ? { settings: body.settings as Prisma.InputJsonValue }
            : {}),
          ...(body.draftSchema !== undefined
            ? { draftSchema: body.draftSchema as Prisma.InputJsonValue }
            : {}),
          ...(body.draftRules !== undefined
            ? { draftRules: body.draftRules as Prisma.InputJsonValue }
            : {}),
        },
        include: {
          approvalSteps: { orderBy: { stepOrder: "asc" } },
          permissions: true,
          dashboardMapping: true,
        },
      });
    });

    res.json({ form: updated });
  }),
);

/** Publish immutable SmartFormVersion + auto-configure Dashboard Mapping */
smartFormsRouter.post(
  "/:id/publish",
  requireCompany("MEMBER"),
  ah(async (req, res) => {
    const companyId = req.company!.id;
    await assertWriteAllowed(companyId);
    const form = await prisma.smartForm.findFirst({
      where: { id: req.params.id, companyId },
      include: { versions: { orderBy: { version: "desc" }, take: 1 } },
    });
    if (!form) throw new HttpError(404, "Form not found");

    const fields = (form.draftSchema ?? []) as unknown as FormFieldDef[];
    if (!Array.isArray(fields) || fields.length === 0) {
      throw new HttpError(
        400,
        "Add at least one field before publishing the form",
      );
    }

    const { changelog } = z
      .object({ changelog: z.string().max(300).optional() })
      .parse(req.body ?? {});
    const nextVersionNum = (form.versions[0]?.version ?? 0) + 1;
    const reportingSpec = detectReportingSpec(fields);

    const published = await prisma.$transaction(async (tx) => {
      const version = await tx.smartFormVersion.create({
        data: {
          formId: form.id,
          version: nextVersionNum,
          schema: fields as unknown as Prisma.InputJsonValue,
          rules: form.draftRules as Prisma.InputJsonValue,
          reportingSpec: reportingSpec as unknown as Prisma.InputJsonValue,
          changelog: changelog ?? `Version ${nextVersionNum}`,
          publishedById: req.user!.id,
        },
      });

      await tx.smartFormField.createMany({
        data: fields.map((f, idx) => ({
          formId: form.id,
          versionId: version.id,
          fieldKey: f.fieldKey,
          label: f.label,
          labelKm: f.labelKm ?? null,
          description: f.description ?? null,
          fieldType: f.fieldType,
          position: idx,
          required: Boolean(f.required),
          defaultValue: (f.defaultValue ?? undefined) as
            Prisma.InputJsonValue | undefined,
          options: (f.options ?? []) as unknown as Prisma.InputJsonValue,
          validation: (f.validation ?? {}) as unknown as Prisma.InputJsonValue,
          conditionalLogic: (f.conditionalLogic ??
            {}) as unknown as Prisma.InputJsonValue,
          calculationFormula: f.calculationFormula ?? null,
          lookupDatasetId: f.lookupDatasetId ?? null,
          lookupField: f.lookupField ?? null,
          isDimension: Boolean(f.isDimension),
          isMeasure: Boolean(f.isMeasure),
          sectionKey: f.sectionKey ?? null,
        })),
      });

      const updatedForm = await tx.smartForm.update({
        where: { id: form.id },
        data: { status: "PUBLISHED", currentVersionId: version.id },
      });

      const mapping = await tx.smartFormDashboardMapping.upsert({
        where: { formId: form.id },
        create: {
          formId: form.id,
          companyId,
          title: `${form.name} Analytics`,
          dimensions:
            reportingSpec.dimensions as unknown as Prisma.InputJsonValue,
          measures: reportingSpec.measures as unknown as Prisma.InputJsonValue,
          dateFieldKey: reportingSpec.dateFieldKey,
          kpis: reportingSpec.kpis as unknown as Prisma.InputJsonValue,
          charts: reportingSpec.charts as unknown as Prisma.InputJsonValue,
        },
        update: {
          title: `${form.name} Analytics`,
          dimensions:
            reportingSpec.dimensions as unknown as Prisma.InputJsonValue,
          measures: reportingSpec.measures as unknown as Prisma.InputJsonValue,
          dateFieldKey: reportingSpec.dateFieldKey,
          kpis: reportingSpec.kpis as unknown as Prisma.InputJsonValue,
          charts: reportingSpec.charts as unknown as Prisma.InputJsonValue,
        },
      });

      return { form: updatedForm, version, mapping };
    });

    await audit(req, "smart_form.published", "smart_form", form.id, {
      companyId,
      version: nextVersionNum,
    });
    res.json(published);
  }),
);

/** Archive Smart Form */
smartFormsRouter.post(
  "/:id/archive",
  requireCompany("MEMBER"),
  ah(async (req, res) => {
    const companyId = req.company!.id;
    const form = await prisma.smartForm.findFirst({
      where: { id: req.params.id, companyId },
    });
    if (!form) throw new HttpError(404, "Form not found");
    const updated = await prisma.smartForm.update({
      where: { id: form.id },
      data: { status: "ARCHIVED" },
    });
    res.json({ form: updated });
  }),
);

// ───────────────────────────── Submissions, Bulk Import & Export ─────────────────────────────

smartFormsRouter.get(
  "/:id/submissions",
  ah(async (req, res) => {
    const companyId = req.company!.id;
    const form = await prisma.smartForm.findFirst({
      where: { id: req.params.id, companyId },
    });
    if (!form) throw new HttpError(404, "Form not found");

    const { skip, take, page, pageSize } = paging(req.query);
    const status = String(req.query.status ?? "").trim();
    const dateFrom = String(req.query.dateFrom ?? "").trim();
    const dateTo = String(req.query.dateTo ?? "").trim();

    const where: Prisma.SmartFormSubmissionWhereInput = {
      companyId,
      formId: form.id,
    };
    if (status) where.status = status as any;
    if (dateFrom || dateTo) {
      where.createdAt = {
        ...(dateFrom ? { gte: new Date(dateFrom) } : {}),
        ...(dateTo ? { lte: new Date(`${dateTo}T23:59:59.999Z`) } : {}),
      };
    }

    const [items, total] = await Promise.all([
      prisma.smartFormSubmission.findMany({
        where,
        include: {
          version: { select: { version: true } },
          attachments: true,
          approvalActions: { orderBy: { createdAt: "desc" }, take: 5 },
        },
        orderBy: { createdAt: "desc" },
        skip,
        take,
      }),
      prisma.smartFormSubmission.count({ where }),
    ]);

    res.json({ items, total, page, pageSize });
  }),
);

smartFormsRouter.post(
  "/:id/submissions",
  requireCompany("MEMBER"),
  ah(async (req, res) => {
    const { values, isDraft } = z
      .object({
        values: z.record(z.any()).default({}),
        isDraft: z.boolean().default(false),
      })
      .parse(req.body);
    const out = await submitSmartForm(req, {
      formId: String(req.params.id),
      values,
      isDraft,
    });
    if ("validationErrors" in out)
      return res
        .status(422)
        .json({
          error: "Validation failed",
          validationErrors: out.validationErrors,
        });
    res.status(201).json({ submission: out.submission });
  }),
);

/**
 * Validates and saves one submission of a published form as the signed-in person (web and mobile use this).
 * Returns the validation errors instead of saving when the values do not pass.
 */
export async function submitSmartForm(
  req: Request,
  params: {
    formId: string;
    values: Record<string, unknown>;
    isDraft: boolean;
    draftId?: string;
  },
): Promise<
  | {
      submission: Prisma.SmartFormSubmissionGetPayload<{
        include: { approvalActions: true };
      }>;
    }
  | { validationErrors: ValidationErrorItem[] }
> {
  const companyId = req.company!.id;
  const { values, isDraft } = params;
  await assertWriteAllowed(companyId);

  const form = await prisma.smartForm.findFirst({
    where: { id: params.formId, companyId },
    include: { approvalSteps: { orderBy: { stepOrder: "asc" } } },
  });
  if (!form) throw new HttpError(404, "Form not found");
  if (form.status !== "PUBLISHED" || !form.currentVersionId) {
    throw new HttpError(
      400,
      "Form must be published before accepting submissions",
    );
  }

  const caps = await resolveUserFormCaps(
    form.id,
    req.user!.id,
    req.company!.role,
    req.user!.role === "ADMIN",
  );
  if (!caps.canSubmit)
    throw new HttpError(403, "You do not have permission to submit this form");

  const version = await prisma.smartFormVersion.findUnique({
    where: { id: form.currentVersionId },
  });
  if (!version) throw new HttpError(404, "Published form version not found");

  const fields = (version.schema ?? []) as unknown as FormFieldDef[];
  const rules = (version.rules ?? []) as unknown as CrossFieldRule[];

  const validation = await validateSubmissionValues({
    fields,
    rules,
    rawValues: values,
    isDraft,
    checkUnique: async (fieldKey, val) => {
      const existing = await prisma.smartFormSubmission.findFirst({
        where: {
          companyId,
          formId: form.id,
          status: { notIn: ["DRAFT", "REJECTED", "ARCHIVED"] },
          values: { path: [fieldKey], equals: val as Prisma.InputJsonValue },
        },
        select: { id: true },
      });
      return Boolean(existing);
    },
  });

  // Continuing a saved draft: only my own draft of this form, and it must still be a draft.
  const draft = params.draftId
    ? await prisma.smartFormSubmission.findFirst({
        where: {
          id: params.draftId,
          companyId,
          formId: form.id,
          submittedById: req.user!.id,
        },
        select: { id: true, status: true },
      })
    : null;
  if (params.draftId && !draft) throw new HttpError(404, "Draft not found");
  if (draft && draft.status !== "DRAFT")
    throw new HttpError(409, "This draft was already sent");

  if (!validation.valid) return { validationErrors: validation.errors };

  if (!isDraft) {
    await reserveQuota(companyId, "form_submissions");
  }

  const settings = (form.settings ?? {}) as { approvalRequired?: boolean };
  const needsApproval =
    !isDraft &&
    (Boolean(settings.approvalRequired) || form.approvalSteps.length > 0);
  const nextStatus = isDraft
    ? "DRAFT"
    : needsApproval
      ? "PENDING_APPROVAL"
      : "SUBMITTED";
  const now = new Date();

  const submission = draft
    ? await prisma.smartFormSubmission.update({
        where: { id: draft.id },
        data: {
          versionId: version.id,
          status: nextStatus,
          values: validation.sanitizedValues as Prisma.InputJsonValue,
          computedValues: validation.computedValues as Prisma.InputJsonValue,
          currentStepOrder: needsApproval ? 1 : 0,
          submittedAt: isDraft ? null : now,
          approvalActions: isDraft
            ? undefined
            : {
                create: {
                  actorId: req.user!.id,
                  actorName: req.user!.name,
                  action: "SUBMITTED",
                },
              },
        },
        include: { approvalActions: true },
      })
    : await prisma.smartFormSubmission.create({
        data: {
          formId: form.id,
          versionId: version.id,
          companyId,
          submittedById: req.user!.id,
          submitterName: req.user!.name,
          status: nextStatus,
          values: validation.sanitizedValues as Prisma.InputJsonValue,
          computedValues: validation.computedValues as Prisma.InputJsonValue,
          currentStepOrder: needsApproval ? 1 : 0,
          submittedAt: isDraft ? null : now,
          approvalActions: {
            create: {
              actorId: req.user!.id,
              actorName: req.user!.name,
              action: isDraft ? "CREATED" : "SUBMITTED",
            },
          },
        },
        include: { approvalActions: true },
      });

  if (nextStatus === "SUBMITTED") {
    await syncSubmissionToAnalytics(submission.id);
  }

  await audit(
    req,
    "smart_form.submitted",
    "smart_form_submission",
    submission.id,
    { companyId, formId: form.id, status: nextStatus },
  );
  return { submission };
}

/** Bulk JSON/CSV rows import into a published form */
smartFormsRouter.post(
  "/:id/submissions/bulk",
  requireCompany("MEMBER"),
  ah(async (req, res) => {
    const companyId = req.company!.id;
    await assertWriteAllowed(companyId);
    const form = await prisma.smartForm.findFirst({
      where: { id: req.params.id, companyId },
      include: { approvalSteps: { orderBy: { stepOrder: "asc" } } },
    });
    if (!form || !form.currentVersionId || form.status !== "PUBLISHED") {
      throw new HttpError(400, "Form must be published for bulk import");
    }
    const version = await prisma.smartFormVersion.findUnique({
      where: { id: form.currentVersionId },
    });
    if (!version) throw new HttpError(404, "Version not found");

    const { rows } = z
      .object({ rows: z.array(z.record(z.any())).min(1).max(200) })
      .parse(req.body);
    const fields = (version.schema ?? []) as unknown as FormFieldDef[];
    const rules = (version.rules ?? []) as unknown as CrossFieldRule[];
    const settings = (form.settings ?? {}) as { approvalRequired?: boolean };
    const needsApproval =
      Boolean(settings.approvalRequired) || form.approvalSteps.length > 0;
    const status = needsApproval ? "PENDING_APPROVAL" : "SUBMITTED";

    let imported = 0;
    const failed: {
      rowIndex: number;
      errors: { fieldKey: string; message: string }[];
    }[] = [];

    for (let i = 0; i < rows.length; i++) {
      const check = await validateSubmissionValues({
        fields,
        rules,
        rawValues: rows[i],
        isDraft: false,
      });
      if (!check.valid) {
        failed.push({ rowIndex: i + 1, errors: check.errors });
        continue;
      }
      await reserveQuota(companyId, "form_submissions");
      const sub = await prisma.smartFormSubmission.create({
        data: {
          formId: form.id,
          versionId: version.id,
          companyId,
          submittedById: req.user!.id,
          submitterName: req.user!.name,
          status,
          values: check.sanitizedValues as Prisma.InputJsonValue,
          computedValues: check.computedValues as Prisma.InputJsonValue,
          submittedAt: new Date(),
        },
      });
      if (status === "SUBMITTED") await syncSubmissionToAnalytics(sub.id);
      imported++;
    }

    res.json({ imported, failedCount: failed.length, failed });
  }),
);

/** Export submissions as CSV (formula-injection safe) */
smartFormsRouter.get(
  "/:id/submissions/export",
  ah(async (req, res) => {
    const companyId = req.company!.id;
    const form = await prisma.smartForm.findFirst({
      where: { id: req.params.id, companyId },
    });
    if (!form) throw new HttpError(404, "Form not found");

    const caps = await resolveUserFormCaps(
      form.id,
      req.user!.id,
      req.company!.role,
      req.user!.role === "ADMIN",
    );
    if (!caps.canExport) throw new HttpError(403, "Export permission denied");

    const version = form.currentVersionId
      ? await prisma.smartFormVersion.findUnique({
          where: { id: form.currentVersionId },
        })
      : null;
    const fields = (
      (version?.schema ?? form.draftSchema ?? []) as unknown as FormFieldDef[]
    ).filter((f) => f.fieldType !== "CONDITIONAL_SECTION");
    const subs = await prisma.smartFormSubmission.findMany({
      where: { companyId, formId: form.id },
      orderBy: { createdAt: "desc" },
      take: 2000,
    });

    const headers = [
      "id",
      "status",
      "submitter",
      "submitted_at",
      ...fields.map((f) => f.fieldKey),
    ];
    const csvRows = [
      headers.map((h) => `"${h.replace(/"/g, '""')}"`).join(","),
      ...subs.map((s) => {
        const vals = {
          ...((s.values as Record<string, unknown>) ?? {}),
          ...((s.computedValues as Record<string, unknown>) ?? {}),
        };
        const row = [
          s.id,
          s.status,
          s.submitterName ?? "",
          s.submittedAt?.toISOString() ?? s.createdAt.toISOString(),
          ...fields.map((f) => {
            const v = vals[f.fieldKey];
            return v === null || v === undefined
              ? ""
              : typeof v === "object"
                ? JSON.stringify(v)
                : String(v);
          }),
        ];
        return row
          .map((c) => `"${String(sanitizeExportCell(c)).replace(/"/g, '""')}"`)
          .join(",");
      }),
    ];

    res.setHeader("content-type", "text/csv; charset=utf-8");
    res.setHeader(
      "content-disposition",
      `attachment; filename="${form.slug}-submissions.csv"`,
    );
    res.send(csvRows.join("\n"));
  }),
);

/** Upload attachment for FILE/IMAGE field */
smartFormsRouter.post(
  "/:id/submissions/:subId/attachments",
  requireCompany("MEMBER"),
  ah(async (req, res) => {
    const companyId = req.company!.id;
    const { entitlements } = await assertWriteAllowed(companyId);
    const sub = await prisma.smartFormSubmission.findFirst({
      where: { id: req.params.subId, formId: req.params.id, companyId },
    });
    if (!sub) throw new HttpError(404, "Submission not found");

    const upload = multer({
      storage: multer.diskStorage({
        destination: (_r, _f, cb) => cb(null, formAttachmentsDir),
        filename: (_r, f, cb) =>
          cb(null, `${randomUUID()}${extname(f.originalname).toLowerCase()}`),
      }),
      limits: {
        fileSize: Math.min(25, entitlements.maxFileSizeMb) * 1024 * 1024,
        files: 1,
      },
    }).single("file");

    await new Promise<void>((resolve, reject) =>
      upload(req, res, (err: unknown) => (err ? reject(err) : resolve())),
    );
    if (!req.file) throw new HttpError(400, "No file uploaded");

    const fieldKey = String(req.body?.fieldKey ?? "attachment").slice(0, 80);
    const attachment = await prisma.smartFormAttachment.create({
      data: {
        submissionId: sub.id,
        companyId,
        fieldKey,
        originalName: req.file.originalname.slice(0, 200),
        mimeType: req.file.mimetype,
        sizeBytes: req.file.size,
        storagePath: req.file.path,
      },
    });
    res.status(201).json({ attachment });
  }),
);

/** Approve or Reject a Pending Submission (triggers idempotent ETL sync on APPROVE) */
smartFormsRouter.post(
  "/:id/submissions/:subId/review",
  requireCompany("MEMBER"),
  ah(async (req, res) => {
    const companyId = req.company!.id;
    const sub = await prisma.smartFormSubmission.findFirst({
      where: { id: req.params.subId, formId: req.params.id, companyId },
      include: {
        form: { include: { approvalSteps: { orderBy: { stepOrder: "asc" } } } },
      },
    });
    if (!sub) throw new HttpError(404, "Submission not found");

    const caps = await resolveUserFormCaps(
      sub.formId,
      req.user!.id,
      req.company!.role,
      req.user!.role === "ADMIN",
    );
    if (!caps.canApprove)
      throw new HttpError(
        403,
        "You do not have approval permission for this form",
      );

    if (sub.status !== "PENDING_APPROVAL") {
      throw new HttpError(409, `Submission is already ${sub.status}`);
    }

    const { action, comment } = z
      .object({
        action: z.enum(["APPROVE", "REJECT"]),
        comment: z.string().trim().max(500).optional(),
      })
      .parse(req.body);

    const now = new Date();
    const totalSteps = sub.form.approvalSteps.length;
    const currentStep =
      sub.form.approvalSteps.find(
        (s) => s.stepOrder === sub.currentStepOrder,
      ) ?? null;

    if (action === "REJECT") {
      const updated = await prisma.smartFormSubmission.update({
        where: { id: sub.id },
        data: {
          status: "REJECTED",
          rejectedAt: now,
          rejectionReason: comment || "Rejected by reviewer",
          approvalActions: {
            create: {
              stepId: currentStep?.id ?? null,
              actorId: req.user!.id,
              actorName: req.user!.name,
              action: "REJECTED",
              comment: comment || "Rejected",
            },
          },
        },
        include: { approvalActions: true },
      });
      await audit(req, "smart_form.rejected", "smart_form_submission", sub.id, {
        companyId,
        formId: sub.formId,
      });
      return res.json({ submission: updated });
    }

    const isFinalStep = totalSteps <= 1 || sub.currentStepOrder >= totalSteps;
    const updated = await prisma.smartFormSubmission.update({
      where: { id: sub.id },
      data: {
        status: isFinalStep ? "APPROVED" : "PENDING_APPROVAL",
        currentStepOrder: isFinalStep
          ? sub.currentStepOrder
          : sub.currentStepOrder + 1,
        approvedAt: isFinalStep ? now : null,
        approvalActions: {
          create: {
            stepId: currentStep?.id ?? null,
            actorId: req.user!.id,
            actorName: req.user!.name,
            action: "APPROVED",
            comment: comment || "Approved",
          },
        },
      },
      include: { approvalActions: true },
    });

    let etl = { synced: false };
    if (isFinalStep) {
      etl = await syncSubmissionToAnalytics(sub.id);
    }

    await audit(req, "smart_form.approved", "smart_form_submission", sub.id, {
      companyId,
      formId: sub.formId,
      final: isFinalStep,
      etlSynced: etl.synced,
    });
    res.json({ submission: updated, etl });
  }),
);

// ───────────────────────────── Automatic Form Analytics & Dashboard Customization ─────────────────────────────

smartFormsRouter.get(
  "/:id/analytics",
  ah(async (req, res) => {
    const companyId = req.company!.id;
    const form = await prisma.smartForm.findFirst({
      where: { id: req.params.id, companyId },
    });
    if (!form) throw new HttpError(404, "Form not found");

    const analytics = await queryFormAnalytics({
      companyId,
      formId: form.id,
      dateFrom: req.query.dateFrom ? String(req.query.dateFrom) : undefined,
      dateTo: req.query.dateTo ? String(req.query.dateTo) : undefined,
      dimensionKey: req.query.dimensionKey
        ? String(req.query.dimensionKey)
        : undefined,
      dimensionValue: req.query.dimensionValue
        ? String(req.query.dimensionValue)
        : undefined,
    });
    res.json({
      form: {
        id: form.id,
        name: form.name,
        nameKm: form.nameKm,
        status: form.status,
      },
      ...analytics,
    });
  }),
);

smartFormsRouter.patch(
  "/:id/analytics",
  requireCompany("MEMBER"),
  ah(async (req, res) => {
    const companyId = req.company!.id;
    const form = await prisma.smartForm.findFirst({
      where: { id: req.params.id, companyId },
    });
    if (!form) throw new HttpError(404, "Form not found");

    const body = z
      .object({
        title: z.string().trim().min(2).max(120).optional(),
        kpis: z.array(z.any()).optional(),
        charts: z.array(z.any()).optional(),
        autoRefresh: z.boolean().optional(),
      })
      .parse(req.body);

    const mapping = await prisma.smartFormDashboardMapping.update({
      where: { formId: form.id },
      data: {
        ...(body.title !== undefined ? { title: body.title } : {}),
        ...(body.kpis !== undefined
          ? { kpis: body.kpis as Prisma.InputJsonValue }
          : {}),
        ...(body.charts !== undefined
          ? { charts: body.charts as Prisma.InputJsonValue }
          : {}),
        ...(body.autoRefresh !== undefined
          ? { autoRefresh: body.autoRefresh }
          : {}),
      },
    });
    res.json({ mapping });
  }),
);

smartFormsRouter.post(
  "/:id/analytics/sync",
  requireCompany("MEMBER"),
  ah(async (req, res) => {
    const companyId = req.company!.id;
    const form = await prisma.smartForm.findFirst({
      where: { id: req.params.id, companyId },
    });
    if (!form) throw new HttpError(404, "Form not found");

    const subs = await prisma.smartFormSubmission.findMany({
      where: {
        companyId,
        formId: form.id,
        status: { in: ["SUBMITTED", "APPROVED"] },
      },
      select: { id: true },
    });
    let synced = 0;
    for (const s of subs) {
      const r = await syncSubmissionToAnalytics(s.id);
      if (r.synced) synced++;
    }
    res.json({ synced, totalChecked: subs.length });
  }),
);

// ───────────────────────────── 2. Platform Admin Governance Router (No Private Tenant Data) ─────────────────────────────

export const adminSmartFormsRouter = Router();

adminSmartFormsRouter.get(
  "/overview",
  ah(async (_req, res) => {
    const [
      totalForms,
      publishedForms,
      totalSubmissions,
      pendingApprovals,
      rejectedSubmissions,
      totalDashboards,
      workspaces,
    ] = await Promise.all([
      prisma.smartForm.count(),
      prisma.smartForm.count({ where: { status: "PUBLISHED" } }),
      prisma.smartFormSubmission.count({ where: { status: { not: "DRAFT" } } }),
      prisma.smartFormSubmission.count({
        where: { status: "PENDING_APPROVAL" },
      }),
      prisma.smartFormSubmission.count({ where: { status: "REJECTED" } }),
      prisma.smartFormDashboardMapping.count(),
      prisma.company.findMany({
        where: { smartForms: { some: {} } },
        select: {
          id: true,
          name: true,
          slug: true,
          _count: { select: { smartForms: true, smartFormSubmissions: true } },
        },
        orderBy: { createdAt: "desc" },
        take: 50,
      }),
    ]);

    res.json({
      governance: {
        totalForms,
        publishedForms,
        totalSubmissions,
        pendingApprovals,
        rejectedSubmissions,
        totalDashboards,
        activeWorkspaces: workspaces.length,
        privacyNotice:
          "Platform administrators view aggregate form governance counts only; private tenant submission payloads are isolated per workspace.",
      },
      workspaces,
    });
  }),
);
