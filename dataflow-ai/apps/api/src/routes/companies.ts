import { Router, type Request } from 'express';
import argon2 from 'argon2';
import multer from 'multer';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { extname, join } from 'node:path';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import {
  createCompanySchema,
  updateCompanySchema,
  inviteMemberSchema,
  updateMemberSchema,
  hasCompanyRole,
  type CompanyRole,
} from '@dataflow/shared';
import { config } from '../config';
import { assertCountLimit, startWorkspaceTrial } from '../lib/subscriptions';
import { MODULE_CODES, resolveWorkspaceEntitlements } from '../lib/entitlements';
import { prisma, ah, parse, HttpError, audit, notFound, forbidden } from '../lib/core';
import { requireAuth, isAdmin, sha256 } from '../middleware/auth';
import { resolveActiveCompany, assertCompanyRole, assertBusinessSeat, serializeCompany, isUuid } from '../middleware/company';

export const companiesRouter = Router();
companiesRouter.use(requireAuth);

const logoBaseDir = join(config.uploadDir, '..', 'logos');
mkdirSync(logoBaseDir, { recursive: true });

function toSlug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'company'
  );
}

async function uniqueSlug(base: string): Promise<string> {
  const clean = toSlug(base);
  const exists = await prisma.company.findUnique({ where: { slug: clean }, select: { id: true } });
  if (!exists) return clean;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${clean}-${i}`;
    if (!(await prisma.company.findUnique({ where: { slug: candidate }, select: { id: true } }))) return candidate;
  }
  return `${clean}-${Date.now().toString(36)}`;
}

/** Validates image magic bytes (PNG, JPEG, WebP). */
function verifyImageMagic(buf: Buffer): 'png' | 'jpg' | 'webp' | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}

// ───────────────────────── List Companies ─────────────────────────

companiesRouter.get(
  '/',
  ah(async (req, res) => {
    const q = parse(
      z.object({
        scope: z.enum(['mine', 'all']).optional(),
        includeArchived: z.coerce.boolean().default(false),
        q: z.string().max(120).optional(),
      }),
      req.query,
    );
    const globalAdmin = isAdmin(req);
    const pref = await prisma.userPreference.findUnique({ where: { userId: req.user!.id } });

    if (q.scope === 'all' && globalAdmin) {
      const companies = await prisma.company.findMany({
        where: {
          ...(q.includeArchived ? {} : { status: { not: 'ARCHIVED' } }),
          ...(q.q ? { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { industry: { contains: q.q, mode: 'insensitive' } }] } : {}),
        },
        orderBy: { createdAt: 'desc' },
        include: {
          _count: { select: { members: { where: { status: 'ACTIVE' } }, datasets: true, dashboards: true, uploadedFiles: true, etlJobs: true } },
          members: { where: { userId: req.user!.id, status: 'ACTIVE' }, select: { role: true } },
        },
      });
      return res.json({
        items: companies.map((c) => ({
          ...serializeCompany(c, (c.members[0]?.role as CompanyRole | undefined) ?? null, true),
          myRole: (c.members[0]?.role as CompanyRole | undefined) ?? null,
          counts: c._count,
        })),
        lastCompanyId: pref?.lastCompanyId ?? null,
      });
    }

    const memberships = await prisma.companyMember.findMany({
      where: {
        userId: req.user!.id,
        status: 'ACTIVE',
        company: {
          ...(q.includeArchived ? {} : { status: { not: 'ARCHIVED' } }),
          ...(q.q ? { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { industry: { contains: q.q, mode: 'insensitive' } }] } : {}),
        },
      },
      orderBy: [{ joinedAt: 'asc' }],
      include: {
        company: {
          include: {
            _count: { select: { members: { where: { status: 'ACTIVE' } }, datasets: true, dashboards: true, uploadedFiles: true, etlJobs: true } },
            etlJobs: { orderBy: { createdAt: 'desc' }, take: 1, select: { createdAt: true } },
          },
        },
      },
    });

    const items = memberships.map((m) => ({
      ...serializeCompany(m.company, m.role as CompanyRole, globalAdmin),
      myRole: m.role as CompanyRole,
      joinedAt: m.joinedAt,
      counts: m.company._count,
      lastActivityAt: m.company.etlJobs[0]?.createdAt ?? m.company.updatedAt,
    }));

    res.json({ items, lastCompanyId: pref?.lastCompanyId ?? items[0]?.id ?? null });
  }),
);

// ───────────────────────── Create Company (Idempotent) ─────────────────────────

companiesRouter.post(
  '/',
  ah(async (req, res) => {
    const body = parse(createCompanySchema, req.body);
    const uid = req.user!.id;

    // Duplicate-submission protection via client-supplied idempotencyKey
    if (body.idempotencyKey) {
      const existing = await prisma.company.findUnique({ where: { idempotencyKey: body.idempotencyKey } });
      if (existing) {
        if (existing.createdById !== uid && !isAdmin(req)) {
          throw new HttpError(409, 'Idempotency key already used');
        }
        return res.status(200).json({ company: serializeCompany(existing, 'OWNER', isAdmin(req)), deduplicated: true });
      }
    }

    const slug = await uniqueSlug(body.name);
    const company = await prisma.$transaction(async (tx) => {
      const created = await tx.company.create({
        data: {
          name: body.name,
          displayName: body.displayName ?? body.name,
          slug,
          description: body.description ?? null,
          industry: body.industry ?? null,
          companyType: body.companyType ?? null,
          registrationNumber: body.registrationNumber ?? null,
          taxIdentifier: body.taxIdentifier ?? null,
          email: body.email ?? null,
          phone: body.phone ?? null,
          website: body.website ?? null,
          address: body.address ?? null,
          city: body.city ?? null,
          province: body.province ?? null,
          postalCode: body.postalCode ?? null,
          country: body.country ?? null,
          baseCurrency: body.baseCurrency,
          timezone: body.timezone,
          dateFormat: body.dateFormat,
          numberFormat: body.numberFormat,
          fiscalYearStart: body.fiscalYearStart,
          preferredLanguage: body.preferredLanguage,
          idempotencyKey: body.idempotencyKey ?? null,
          createdById: uid,
          members: {
            create: { userId: uid, role: 'OWNER', status: 'ACTIVE' },
          },
        },
      });
      await tx.userPreference.upsert({
        where: { userId: uid },
        update: { lastCompanyId: created.id },
        create: { userId: uid, lastCompanyId: created.id },
      });
      return created;
    });

    await startWorkspaceTrial(company.id);

    await audit(req, 'company.create', 'company', company.id, { name: company.name, slug: company.slug, companyId: company.id });
    res.status(201).json({ company: serializeCompany(company, 'OWNER', isAdmin(req)), myRole: 'OWNER' });
  }),
);

// ───────────────────────── Get / Update / Archive Company ─────────────────────────

companiesRouter.get(
  '/:id',
  ah(async (req, res) => {
    const ctx = await resolveActiveCompany(req, { explicitCompanyId: req.params.id, required: true, allowArchived: isAdmin(req) });
    assertCompanyRole(req, ctx!, 'ADMIN'); // company profile & settings are Owner/Admin pages
    const company = await prisma.company.findUnique({
      where: { id: ctx!.id },
      include: {
        createdBy: { select: { id: true, name: true, email: true } },
        _count: { select: { members: { where: { status: 'ACTIVE' } }, datasets: true, dashboards: true, uploadedFiles: true, etlJobs: true } },
      },
    });
    if (!company) throw notFound('Company');
    res.json({
      company: serializeCompany(company, ctx!.role, isAdmin(req)),
      myRole: ctx!.role,
      canEdit: isAdmin(req) || hasCompanyRole(ctx!.role, 'ADMIN'),
      canDelete: isAdmin(req) || ctx!.role === 'OWNER',
    });
  }),
);

companiesRouter.patch(
  '/:id',
  ah(async (req, res) => {
    const ctx = await resolveActiveCompany(req, { explicitCompanyId: req.params.id, required: true, allowArchived: isAdmin(req) });
    assertCompanyRole(req, ctx!, 'ADMIN');
    const body = parse(updateCompanySchema, req.body);
    if (body.status && !isAdmin(req) && ctx!.role !== 'OWNER') {
      throw forbidden('Only the company owner or a platform administrator can change company status');
    }
    const updated = await prisma.company.update({
      where: { id: ctx!.id },
      data: {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.displayName !== undefined ? { displayName: body.displayName } : {}),
        ...(body.description !== undefined ? { description: body.description } : {}),
        ...(body.industry !== undefined ? { industry: body.industry } : {}),
        ...(body.companyType !== undefined ? { companyType: body.companyType } : {}),
        ...(body.registrationNumber !== undefined ? { registrationNumber: body.registrationNumber } : {}),
        ...(body.taxIdentifier !== undefined ? { taxIdentifier: body.taxIdentifier } : {}),
        ...(body.email !== undefined ? { email: body.email } : {}),
        ...(body.phone !== undefined ? { phone: body.phone } : {}),
        ...(body.website !== undefined ? { website: body.website } : {}),
        ...(body.address !== undefined ? { address: body.address } : {}),
        ...(body.city !== undefined ? { city: body.city } : {}),
        ...(body.province !== undefined ? { province: body.province } : {}),
        ...(body.postalCode !== undefined ? { postalCode: body.postalCode } : {}),
        ...(body.country !== undefined ? { country: body.country } : {}),
        ...(body.baseCurrency !== undefined ? { baseCurrency: body.baseCurrency } : {}),
        ...(body.timezone !== undefined ? { timezone: body.timezone } : {}),
        ...(body.dateFormat !== undefined ? { dateFormat: body.dateFormat } : {}),
        ...(body.numberFormat !== undefined ? { numberFormat: body.numberFormat } : {}),
        ...(body.fiscalYearStart !== undefined ? { fiscalYearStart: body.fiscalYearStart } : {}),
        ...(body.preferredLanguage !== undefined ? { preferredLanguage: body.preferredLanguage } : {}),
        ...(body.status !== undefined ? { status: body.status, deletedAt: body.status === 'ARCHIVED' ? new Date() : null } : {}),
      },
    });
    await audit(req, 'company.update', 'company', updated.id, { fields: Object.keys(body), companyId: updated.id });
    res.json({ company: serializeCompany(updated, ctx!.role, isAdmin(req)) });
  }),
);

/** Soft-archives the company (data retained per policy; active ETL jobs must finish first). */
companiesRouter.delete(
  '/:id',
  ah(async (req, res) => {
    const ctx = await resolveActiveCompany(req, { explicitCompanyId: req.params.id, required: true });
    assertCompanyRole(req, ctx!, 'OWNER');
    const activeJobs = await prisma.etlJob.count({ where: { companyId: ctx!.id, status: { in: ['QUEUED', 'RUNNING'] } } });
    if (activeJobs > 0) {
      throw new HttpError(409, 'Wait for active ETL jobs to complete or cancel them before archiving this company');
    }
    await prisma.$transaction([
      prisma.company.update({ where: { id: ctx!.id }, data: { status: 'ARCHIVED', deletedAt: new Date() } }),
      prisma.userPreference.updateMany({ where: { lastCompanyId: ctx!.id }, data: { lastCompanyId: null } }),
    ]);
    await audit(req, 'company.archive', 'company', ctx!.id, { companyId: ctx!.id, policy: 'soft_archive_data_retained' });
    res.status(204).end();
  }),
);

// ───────────────────────── Company Logo Upload & Stream ─────────────────────────

companiesRouter.post(
  '/:id/logo',
  ah(async (req, res) => {
    const ctx = await resolveActiveCompany(req, { explicitCompanyId: req.params.id, required: true });
    assertCompanyRole(req, ctx!, 'ADMIN');
    const dir = join(logoBaseDir, ctx!.id);
    mkdirSync(dir, { recursive: true });
    const upload = multer({
      storage: multer.diskStorage({
        destination: (_r, _f, cb) => cb(null, dir),
        filename: (_r, f, cb) => cb(null, `${randomUUID()}${extname(f.originalname).toLowerCase() || '.img'}`),
      }),
      limits: { fileSize: 2 * 1024 * 1024, files: 1 },
    }).single('logo');
    await new Promise<void>((resolve, reject) => upload(req, res, (err: unknown) => (err ? reject(err) : resolve())));
    const f = req.file;
    if (!f) throw new HttpError(400, 'No logo image provided (multipart field "logo")');
    const buf = readFileSync(f.path);
    const kind = verifyImageMagic(buf);
    if (!kind) {
      unlinkSync(f.path);
      throw new HttpError(415, 'Logo must be a valid PNG, JPEG, or WebP image (max 2 MB)');
    }
    const prev = await prisma.company.findUnique({ where: { id: ctx!.id }, select: { logoStoragePath: true } });
    const logoUrl = `/api/v1/companies/${ctx!.id}/logo?v=${Date.now()}`;
    const updated = await prisma.company.update({
      where: { id: ctx!.id },
      data: { logoUrl, logoStoragePath: f.path },
    });
    if (prev?.logoStoragePath && prev.logoStoragePath !== f.path) {
      try {
        unlinkSync(prev.logoStoragePath);
      } catch {
        /* ignore */
      }
    }
    await audit(req, 'company.logo_update', 'company', ctx!.id, { companyId: ctx!.id, kind, sizeBytes: f.size });
    res.json({ logoUrl: updated.logoUrl });
  }),
);

companiesRouter.get(
  '/:id/logo',
  ah(async (req, res) => {
    const ctx = await resolveActiveCompany(req, { explicitCompanyId: req.params.id, required: true, allowArchived: isAdmin(req) });
    const company = await prisma.company.findUnique({ where: { id: ctx!.id }, select: { logoStoragePath: true } });
    if (!company?.logoStoragePath || !existsSync(company.logoStoragePath)) throw notFound('Logo');
    const buf = readFileSync(company.logoStoragePath);
    const kind = verifyImageMagic(buf);
    const mime = kind === 'png' ? 'image/png' : kind === 'webp' ? 'image/webp' : 'image/jpeg';
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.send(buf);
  }),
);

// ───────────────────────── Company Overview ─────────────────────────

companiesRouter.get(
  '/:id/overview',
  ah(async (req, res) => {
    const ctx = await resolveActiveCompany(req, { explicitCompanyId: req.params.id, required: true, allowArchived: isAdmin(req) });
    assertCompanyRole(req, ctx!, 'ADMIN'); // Owner/Admin area
    const cid = ctx!.id;
    const [company, membersCount, datasetsCount, readyDatasets, dashboardsCount, filesAgg, activeJobsCount, completedJobsCount, recentDatasets, recentJobs, recentDashboards, recentActivity] =
      await Promise.all([
        prisma.company.findUniqueOrThrow({ where: { id: cid } }),
        prisma.companyMember.count({ where: { companyId: cid, status: 'ACTIVE' } }),
        prisma.dataset.count({ where: { companyId: cid } }),
        prisma.dataset.count({ where: { companyId: cid, status: 'READY' } }),
        prisma.dashboard.count({ where: { companyId: cid, status: 'PUBLISHED' } }),
        prisma.uploadedFile.aggregate({ where: { companyId: cid, status: { not: 'DELETED' } }, _count: true, _sum: { sizeBytes: true } }),
        prisma.etlJob.count({ where: { companyId: cid, status: { in: ['QUEUED', 'RUNNING'] } } }),
        prisma.etlJob.count({ where: { companyId: cid, status: 'SUCCEEDED' } }),
        prisma.dataset.findMany({
          where: { companyId: cid },
          orderBy: { updatedAt: 'desc' },
          take: 5,
          include: {
            file: { select: { originalName: true, extension: true, sizeBytes: true } },
            dashboards: { select: { id: true, title: true }, take: 1 },
          },
        }),
        prisma.etlJob.findMany({
          where: { companyId: cid },
          orderBy: { createdAt: 'desc' },
          take: 5,
          include: { dataset: { select: { id: true, name: true } }, owner: { select: { name: true } } },
        }),
        prisma.dashboard.findMany({
          where: { companyId: cid },
          orderBy: [{ lastViewedAt: { sort: 'desc', nulls: 'last' } }, { updatedAt: 'desc' }],
          take: 4,
          include: {
            dataset: { select: { name: true } },
            _count: { select: { widgets: true } },
          },
        }),
        prisma.auditLog.findMany({
          where: { companyId: cid },
          orderBy: { createdAt: 'desc' },
          take: 10,
          include: { actor: { select: { name: true, email: true } } },
        }),
      ]);

    res.json({
      company: serializeCompany(company, ctx!.role, isAdmin(req)),
      myRole: ctx!.role,
      kpis: {
        members: membersCount,
        datasets: datasetsCount,
        readyDatasets,
        dashboards: dashboardsCount,
        uploadedFiles: filesAgg._count,
        storageBytes: Number(filesAgg._sum.sizeBytes ?? 0),
        activeJobs: activeJobsCount,
        completedJobs: completedJobsCount,
      },
      recentDatasets,
      recentJobs,
      recentDashboards,
      recentActivity,
    });
  }),
);

// ───────────────────────── Members & Ownership Transfer ─────────────────────────

companiesRouter.get(
  '/:id/members',
  ah(async (req, res) => {
    const ctx = await resolveActiveCompany(req, { explicitCompanyId: req.params.id, required: true });
    assertCompanyRole(req, ctx!, 'ADMIN'); // Owner/Admin area
    const [members, ent] = await Promise.all([
      prisma.companyMember.findMany({
        where: { companyId: ctx!.id, status: { not: 'REMOVED' } },
        orderBy: [{ role: 'asc' }, { joinedAt: 'asc' }],
        include: { user: { select: { id: true, name: true, email: true, title: true, lastLoginAt: true } } },
      }),
      resolveWorkspaceEntitlements(ctx!.id, req.user!.id, isAdmin(req)),
    ]);
    const canManage = isAdmin(req) || hasCompanyRole(ctx!.role, 'ADMIN');
    const invitations = canManage
      ? await prisma.companyInvitation.findMany({
          where: { companyId: ctx!.id, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
          orderBy: { createdAt: 'desc' },
          select: { id: true, email: true, role: true, expiresAt: true, createdAt: true, invitedBy: { select: { name: true, email: true } } },
        })
      : [];
    res.json({
      members,
      invitations,
      myRole: ctx!.role,
      canManage,
      isOwner: isAdmin(req) || ctx!.role === 'OWNER',
      seatUsage: {
        used: ent.usage.membersUsed,
        limit: ent.quotas.maxMembers,
        extraSeats: ent.subscription.extraSeats,
        overLimit: ent.usage.overSeatLimit,
        pendingInvitations: ent.usage.pendingInvitations,
      },
    });
  }),
);

/**
 * Changes a member's role, status, seat or module access, with every rule the company settings page applies
 * (only the owner changes admins, portal seats are never admins, seat limits, the sole owner stays). The phone uses it too.
 */
export async function updateCompanyMember(req: Request, companyId: string, memberId: string, rawBody: unknown) {
    const ctx = await resolveActiveCompany(req, { explicitCompanyId: companyId, required: true });
    assertCompanyRole(req, ctx!, 'ADMIN');
    if (!isUuid(memberId)) throw notFound('Member');
    const body = parse(updateMemberSchema, rawBody);
    const target = await prisma.companyMember.findFirst({ where: { id: memberId, companyId: ctx!.id } });
    if (!target || target.status === 'REMOVED') throw notFound('Member');

    // Nobody changes their own role, status or access (one wrong tap would lock them out).
    const changesAccess =
      (body.role !== undefined && body.role !== target.role) ||
      (body.status !== undefined && body.status !== target.status) ||
      (body.seatClass !== undefined && body.seatClass !== target.seatClass) ||
      (rawBody as { modulePermissions?: unknown } | null)?.modulePermissions !== undefined;
    if (target.userId === req.user!.id && changesAccess && body.role !== 'OWNER' && !isAdmin(req)) {
      throw new HttpError(409, 'You cannot change your own access. Ask the owner or another admin.');
    }

    // Ownership transfer: only current OWNER (or global ADMIN) can promote someone to OWNER
    if (body.role === 'OWNER') {
      assertCompanyRole(req, ctx!, 'OWNER');
      if (target.userId === req.user!.id) {
        return target;
      }
      const updated = await prisma.$transaction(async (tx) => {
        await tx.companyMember.updateMany({
          where: { companyId: ctx!.id, role: 'OWNER', id: { not: target.id } },
          data: { role: 'ADMIN' },
        });
        return tx.companyMember.update({
          where: { id: target.id },
          data: { role: 'OWNER', status: 'ACTIVE' },
          include: { user: { select: { id: true, name: true, email: true } } },
        });
      });
      await audit(req, 'company.ownership_transfer', 'company_member', target.id, { companyId: ctx!.id, newOwnerUserId: target.userId });
      return updated;
    }

    // Prevent demoting/suspending the sole OWNER
    if (target.role === 'OWNER') {
      const otherOwners = await prisma.companyMember.count({
        where: { companyId: ctx!.id, role: 'OWNER', status: 'ACTIVE', id: { not: target.id } },
      });
      if (otherOwners === 0) throw new HttpError(400, 'Transfer ownership to another member before changing the owner role or status');
    }

    // Company ADMIN cannot modify OWNER or another ADMIN unless caller is OWNER/global ADMIN
    if (!isAdmin(req) && ctx!.role !== 'OWNER' && (target.role === 'OWNER' || target.role === 'ADMIN')) {
      throw forbidden('Only the company owner can modify owners or administrators');
    }

    // Seat type: Employee Portal seats are portal-only and cannot hold admin rights.
    const nextSeat = body.seatClass ?? target.seatClass;
    const nextRole = body.role ?? target.role;
    if (nextSeat === 'EMPLOYEE_SELF_SERVICE') {
      if (nextRole === 'ADMIN' || nextRole === 'OWNER') {
        throw new HttpError(409, 'Employee Portal seats cannot be admins. Give this person a business seat first.');
      }
      if (body.seatClass === 'EMPLOYEE_SELF_SERVICE' && target.seatClass !== 'EMPLOYEE_SELF_SERVICE') {
        const link = await prisma.employeeUserLink.findFirst({ where: { companyId: ctx!.id, userId: target.userId, status: 'ACTIVE' } });
        if (!link) throw new HttpError(409, 'Link this person to an employee record before moving them to an Employee Portal seat.');
      }
    }
    const leavesPortal = target.seatClass === 'EMPLOYEE_SELF_SERVICE' && nextSeat === 'BUSINESS';
    const becomesActiveBusiness =
      nextSeat === 'BUSINESS' && (body.status ?? target.status) === 'ACTIVE' && (target.seatClass !== 'BUSINESS' || target.status !== 'ACTIVE');
    // Atomic seat-limit check when a member starts using a business seat (reactivated or moved from the portal)
    if (becomesActiveBusiness) {
      await assertCountLimit(ctx!.id, 'members');
    }

    // Optional granular per-module RBAC permissions override
    const rawPerms = (rawBody as { modulePermissions?: unknown } | null)?.modulePermissions;
    let parsedPerms: unknown = undefined;
    if (rawPerms !== undefined) {
      const permLevelSchema = z.enum(['NONE', 'READ', 'WRITE', 'APPROVE']);
      const permsSchema = z
        .object({
          modules: z.record(z.enum(MODULE_CODES), permLevelSchema).optional(),
          stock: permLevelSchema.optional(),
          canManageBilling: z.boolean().optional(),
          canManageMembers: z.boolean().optional(),
          canExportData: z.boolean().optional(),
        })
        .nullable();
      parsedPerms = parse(permsSchema, rawPerms);
    }

    const updated = await prisma.companyMember.update({
      where: { id: target.id },
      data: {
        ...(body.role ? { role: body.role } : {}),
        ...(body.status ? { status: body.status } : {}),
        ...(body.seatClass ? { seatClass: body.seatClass } : {}),
        ...(parsedPerms !== undefined
          ? { modulePermissions: parsedPerms === null ? Prisma.DbNull : (parsedPerms as object) }
          : leavesPortal
            ? { modulePermissions: Prisma.DbNull } // drop the portal-era "no business modules" overrides; role defaults apply
            : {}),
      },
      include: { user: { select: { id: true, name: true, email: true, title: true, lastLoginAt: true } } },
    });
    await audit(req, 'company.member_update', 'company_member', target.id, { companyId: ctx!.id, before: { role: target.role, status: target.status, seatClass: target.seatClass }, after: { ...body, modulePermissions: parsedPerms } });
    return updated;
}

companiesRouter.patch(
  '/:id/members/:memberId',
  ah(async (req, res) => {
    res.json({ member: await updateCompanyMember(req, req.params.id, req.params.memberId, req.body) });
  }),
);

companiesRouter.delete(
  '/:id/members/:memberId',
  ah(async (req, res) => {
    const ctx = await resolveActiveCompany(req, { explicitCompanyId: req.params.id, required: true });
    if (!isUuid(req.params.memberId)) throw notFound('Member');
    const target = await prisma.companyMember.findFirst({ where: { id: req.params.memberId, companyId: ctx!.id } });
    if (!target || target.status === 'REMOVED') throw notFound('Member');

    const isSelf = target.userId === req.user!.id;
    if (!isSelf) {
      assertCompanyRole(req, ctx!, 'ADMIN');
      if (!isAdmin(req) && ctx!.role !== 'OWNER' && (target.role === 'OWNER' || target.role === 'ADMIN')) {
        throw forbidden('Only the company owner can remove owners or administrators');
      }
    }

    if (target.role === 'OWNER') {
      const otherOwners = await prisma.companyMember.count({
        where: { companyId: ctx!.id, role: 'OWNER', status: 'ACTIVE', id: { not: target.id } },
      });
      if (otherOwners === 0) throw new HttpError(400, 'Cannot remove the sole owner. Transfer ownership first.');
    }

    await prisma.$transaction([
      prisma.companyMember.update({ where: { id: target.id }, data: { status: 'REMOVED' } }),
      prisma.userPreference.updateMany({ where: { userId: target.userId, lastCompanyId: ctx!.id }, data: { lastCompanyId: null } }),
    ]);
    await audit(req, 'company.member_remove', 'company_member', target.id, { companyId: ctx!.id, removedUserId: target.userId, selfLeave: isSelf });
    res.status(204).end();
  }),
);

const directCreateMemberSchema = z.object({
  name: z.string().trim().min(1, 'Full name is required').max(120),
  email: z.string().trim().email('Valid email is required').transform((v) => v.toLowerCase()),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128).optional().or(z.literal('')),
  role: z.enum(['ADMIN', 'MEMBER', 'VIEWER']).default('MEMBER'),
  title: z.string().trim().max(120).optional().nullable(),
  modulePermissions: z
    .object({
      modules: z.record(z.enum(MODULE_CODES), z.enum(['NONE', 'READ', 'WRITE', 'APPROVE'])).optional(),
      stock: z.enum(['NONE', 'READ', 'WRITE', 'APPROVE']).optional(),
      canManageBilling: z.boolean().optional(),
      canManageMembers: z.boolean().optional(),
      canExportData: z.boolean().optional(),
    })
    .optional()
    .nullable(),
});

/** Direct member creation: Admin/Owner creates a new user account (or links an existing one) and assigns role + module permissions immediately, enforcing seat limits. */
companiesRouter.post(
  '/:id/members',
  ah(async (req, res) => {
    const ctx = await resolveActiveCompany(req, { explicitCompanyId: req.params.id, required: true });
    assertBusinessSeat(req, ctx!);
    assertCompanyRole(req, ctx!, 'ADMIN');
    const body = parse(directCreateMemberSchema, req.body);

    // Enforce company subscription team seat limit atomically before adding/activating
    await assertCountLimit(ctx!.id, 'members');

    // Only OWNER (or global platform ADMIN) may assign ADMIN role
    if (body.role === 'ADMIN' && !isAdmin(req) && ctx!.role !== 'OWNER') {
      throw forbidden('Only the company owner can create or promote company administrators');
    }

    const existingUser = await prisma.user.findUnique({ where: { email: body.email } });
    let userId: string;
    let createdNewAccount = false;

    if (existingUser) {
      const existingMember = await prisma.companyMember.findUnique({
        where: { companyId_userId: { companyId: ctx!.id, userId: existingUser.id } },
      });
      if (existingMember && existingMember.status === 'ACTIVE') {
        throw new HttpError(409, 'This user is already an active member of this workspace');
      }
      userId = existingUser.id;
    } else {
      if (!body.password || body.password.length < 8) {
        throw new HttpError(400, 'Password (at least 8 characters) is required when creating a new user account');
      }
      const userRole = await prisma.role.findUniqueOrThrow({ where: { name: 'USER' } });
      const passwordHash = await argon2.hash(body.password, { type: argon2.argon2id });
      const created = await prisma.user.create({
        data: {
          email: body.email,
          name: body.name,
          title: body.title?.trim() || null,
          roleId: userRole.id,
          passwordHash,
        },
      });
      userId = created.id;
      createdNewAccount = true;
    }

    const member = await prisma.$transaction(async (tx) => {
      const m = await tx.companyMember.upsert({
        where: { companyId_userId: { companyId: ctx!.id, userId } },
        create: {
          companyId: ctx!.id,
          userId,
          role: body.role,
          status: 'ACTIVE',
          ...(body.modulePermissions ? { modulePermissions: body.modulePermissions as object } : {}),
        },
        update: {
          role: body.role,
          status: 'ACTIVE',
          ...(body.modulePermissions !== undefined ? { modulePermissions: body.modulePermissions as object } : {}),
        },
        include: { user: { select: { id: true, name: true, email: true, title: true, lastLoginAt: true } } },
      });
      await tx.userPreference.upsert({
        where: { userId },
        create: { userId, lastCompanyId: ctx!.id },
        update: {},
      });
      // Mark any pending invitations for this email as accepted
      await tx.companyInvitation.updateMany({
        where: { companyId: ctx!.id, email: body.email, acceptedAt: null, revokedAt: null },
        data: { acceptedAt: new Date() },
      });
      return m;
    });

    await audit(req, 'company.member_direct_create', 'company_member', member.id, {
      companyId: ctx!.id,
      email: body.email,
      role: body.role,
      createdNewAccount,
    });

    res.status(201).json({ member, createdNewAccount });
  }),
);

/** Admin/Owner password reset for directly managed staff accounts (enforces role hierarchy). */
companiesRouter.post(
  '/:id/members/:memberId/reset-password',
  ah(async (req, res) => {
    const ctx = await resolveActiveCompany(req, { explicitCompanyId: req.params.id, required: true });
    assertCompanyRole(req, ctx!, 'ADMIN');
    if (!isUuid(req.params.memberId)) throw notFound('Member');
    const target = await prisma.companyMember.findFirst({ where: { id: req.params.memberId, companyId: ctx!.id } });
    if (!target || target.status === 'REMOVED') throw notFound('Member');

    if (!isAdmin(req) && ctx!.role !== 'OWNER' && (target.role === 'OWNER' || target.role === 'ADMIN')) {
      throw forbidden('Only the company owner can reset administrator passwords');
    }

    const body = parse(z.object({ password: z.string().min(8, 'Password must be at least 8 characters').max(128) }), req.body);
    const passwordHash = await argon2.hash(body.password, { type: argon2.argon2id });
    await prisma.user.update({ where: { id: target.userId }, data: { passwordHash } });
    await audit(req, 'company.member_password_reset', 'company_member', target.id, { companyId: ctx!.id, targetUserId: target.userId });
    res.json({ ok: true });
  }),
);

// ───────────────────────── Invitations ─────────────────────────

companiesRouter.get(
  '/:id/invitations',
  ah(async (req, res) => {
    const ctx = await resolveActiveCompany(req, { explicitCompanyId: req.params.id, required: true });
    assertCompanyRole(req, ctx!, 'ADMIN');
    const items = await prisma.companyInvitation.findMany({
      where: { companyId: ctx!.id },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: { id: true, email: true, role: true, expiresAt: true, acceptedAt: true, revokedAt: true, createdAt: true, invitedBy: { select: { name: true, email: true } } },
    });
    res.json({ items });
  }),
);

companiesRouter.post(
  '/:id/invitations',
  ah(async (req, res) => {
    const ctx = await resolveActiveCompany(req, { explicitCompanyId: req.params.id, required: true });
    assertCompanyRole(req, ctx!, 'ADMIN');
    const body = parse(inviteMemberSchema, req.body);

    const existingUser = await prisma.user.findUnique({ where: { email: body.email }, select: { id: true } });
    if (existingUser) {
      const existingMember = await prisma.companyMember.findUnique({
        where: { companyId_userId: { companyId: ctx!.id, userId: existingUser.id } },
      });
      if (existingMember && existingMember.status === 'ACTIVE') {
        throw new HttpError(409, 'This user is already an active member of the company');
      }
    }

    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + 7 * 24 * 3600 * 1000);
    const invitation = await prisma.companyInvitation.create({
      data: {
        companyId: ctx!.id,
        email: body.email,
        role: body.role,
        tokenHash: sha256(token),
        expiresAt,
        invitedById: req.user!.id,
      },
      select: { id: true, email: true, role: true, expiresAt: true, createdAt: true },
    });
    await audit(req, 'company.invitation_create', 'company_invitation', invitation.id, { companyId: ctx!.id, email: body.email, role: body.role });
    res.status(201).json({
      invitation,
      token,
      invitePath: `/invitations/${token}`,
    });
  }),
);

companiesRouter.delete(
  '/:id/invitations/:invitationId',
  ah(async (req, res) => {
    const ctx = await resolveActiveCompany(req, { explicitCompanyId: req.params.id, required: true });
    assertCompanyRole(req, ctx!, 'ADMIN');
    if (!isUuid(req.params.invitationId)) throw notFound('Invitation');
    const inv = await prisma.companyInvitation.findFirst({ where: { id: req.params.invitationId, companyId: ctx!.id } });
    if (!inv) throw notFound('Invitation');
    await prisma.companyInvitation.update({ where: { id: inv.id }, data: { revokedAt: new Date() } });
    await audit(req, 'company.invitation_revoke', 'company_invitation', inv.id, { companyId: ctx!.id, email: inv.email });
    res.status(204).end();
  }),
);

// ───────────────────────── Public / Authenticated Invitation Acceptance ─────────────────────────

export const invitationsRouter = Router();

invitationsRouter.get(
  '/:token',
  ah(async (req, res) => {
    const token = req.params.token;
    if (!token || token.length < 16) throw notFound('Invitation');
    const inv = await prisma.companyInvitation.findUnique({
      where: { tokenHash: sha256(token) },
      include: {
        company: { select: { id: true, name: true, displayName: true, industry: true, country: true, status: true } },
        invitedBy: { select: { name: true } },
      },
    });
    if (!inv) throw notFound('Invitation');
    const status = inv.revokedAt ? 'REVOKED' : inv.acceptedAt ? 'ACCEPTED' : inv.expiresAt <= new Date() ? 'EXPIRED' : inv.company.status !== 'ACTIVE' ? 'UNAVAILABLE' : 'VALID';
    res.json({
      invitation: {
        id: inv.id,
        email: inv.email,
        role: inv.role,
        expiresAt: inv.expiresAt,
        status,
        invitedBy: inv.invitedBy.name,
        company: {
          id: inv.company.id,
          name: inv.company.displayName ?? inv.company.name,
          industry: inv.company.industry,
          country: inv.company.country,
        },
      },
    });
  }),
);

invitationsRouter.post(
  '/:token/accept',
  requireAuth,
  ah(async (req, res) => {
    const token = req.params.token;
    if (!token || token.length < 16) throw notFound('Invitation');
    const inv = await prisma.companyInvitation.findUnique({
      where: { tokenHash: sha256(token) },
      include: { company: true },
    });
    if (!inv) throw notFound('Invitation');
    if (inv.revokedAt) throw new HttpError(410, 'This invitation has been revoked');
    if (inv.acceptedAt) throw new HttpError(409, 'This invitation has already been accepted');
    if (inv.expiresAt <= new Date()) throw new HttpError(410, 'This invitation has expired');
    if (inv.company.status !== 'ACTIVE') throw new HttpError(403, 'This company workspace is not active');
    if (inv.email.toLowerCase() !== req.user!.email.toLowerCase()) {
      throw new HttpError(403, `This invitation was sent to ${inv.email}. Sign in with that account to accept.`);
    }

    const member = await prisma.$transaction(async (tx) => {
      const m = await tx.companyMember.upsert({
        where: { companyId_userId: { companyId: inv.companyId, userId: req.user!.id } },
        update: { role: inv.role, status: 'ACTIVE', joinedAt: new Date() },
        create: { companyId: inv.companyId, userId: req.user!.id, role: inv.role, status: 'ACTIVE' },
      });
      await tx.companyInvitation.update({ where: { id: inv.id }, data: { acceptedAt: new Date() } });
      await tx.userPreference.upsert({
        where: { userId: req.user!.id },
        update: { lastCompanyId: inv.companyId },
        create: { userId: req.user!.id, lastCompanyId: inv.companyId },
      });
      return m;
    });

    await audit(req, 'company.invitation_accept', 'company_member', member.id, { companyId: inv.companyId, role: inv.role });
    res.json({ companyId: inv.companyId, companyName: inv.company.name, role: member.role });
  }),
);

// ───────────────────────── Public Company Profile (no login required; non-sensitive fields only) ─────────────────────────

export const publicCompaniesRouter = Router();

publicCompaniesRouter.get(
  '/:slug',
  ah(async (req, res) => {
    const slug = req.params.slug.toLowerCase().trim();
    const company = await prisma.company.findUnique({
      where: { slug },
      select: {
        id: true,
        name: true,
        displayName: true,
        slug: true,
        logoUrl: true,
        description: true,
        industry: true,
        companyType: true,
        email: true,
        phone: true,
        website: true,
        address: true,
        city: true,
        province: true,
        postalCode: true,
        country: true,
        baseCurrency: true,
        timezone: true,
        dateFormat: true,
        fiscalYearStart: true,
        preferredLanguage: true,
        status: true,
        createdAt: true,
      },
    });
    if (!company || company.status !== 'ACTIVE') throw notFound('Company profile');
    res.json({
      company: {
        ...company,
        publicLogoUrl: company.logoUrl ? `/api/v1/public/companies/${company.slug}/logo` : null,
      },
    });
  }),
);

publicCompaniesRouter.get(
  '/:slug/logo',
  ah(async (req, res) => {
    const slug = req.params.slug.toLowerCase().trim();
    const company = await prisma.company.findUnique({
      where: { slug },
      select: { status: true, logoStoragePath: true },
    });
    if (!company || company.status !== 'ACTIVE' || !company.logoStoragePath || !existsSync(company.logoStoragePath)) {
      throw notFound('Logo');
    }
    const buf = readFileSync(company.logoStoragePath);
    const kind = verifyImageMagic(buf);
    const mime = kind === 'png' ? 'image/png' : kind === 'webp' ? 'image/webp' : 'image/jpeg';
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(buf);
  }),
);
