import type { NextFunction, Request, Response } from 'express';
import { hasCompanyRole, type CompanyRole } from '@dataflow/shared';
import { prisma, HttpError, forbidden, notFound } from '../lib/core';
import { isAdmin } from './auth';

export interface ActiveCompanyContext {
  id: string;
  name: string;
  displayName: string | null;
  slug: string;
  baseCurrency: string;
  timezone: string;
  dateFormat: string;
  numberFormat: string;
  preferredLanguage: string;
  status: string;
  role: CompanyRole | null;
  /** BUSINESS seats use the workspace; EMPLOYEE_SELF_SERVICE seats only use the /ess portal. */
  seatClass: 'BUSINESS' | 'EMPLOYEE_SELF_SERVICE';
  isPlatformAdminOverride: boolean;
}

export const ESS_SEAT_MESSAGE =
  'This is an Employee Portal account. Ask your company admin to give you a business seat to use this area.';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      company?: ActiveCompanyContext;
    }
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s: unknown): s is string => typeof s === 'string' && UUID_RE.test(s);

/**
 * Extracts a requested company ID from an explicit parameter, `X-Company-Id` header, or `companyId` query param.
 */
export function requestedCompanyId(req: Request, explicitId?: string): string | null {
  const raw = explicitId ?? req.get('x-company-id') ?? (typeof req.query.companyId === 'string' ? req.query.companyId : undefined);
  if (!raw) return null;
  if (!isUuid(raw)) throw new HttpError(400, 'Invalid company identifier');
  return raw;
}

/**
 * Resolves and authorizes the caller's active company context on the server.
 * Never trusts client-supplied company_id without verifying active membership (or platform ADMIN role).
 */
export async function resolveActiveCompany(
  req: Request,
  opts: { explicitCompanyId?: string; required?: boolean; allowArchived?: boolean } = {},
): Promise<ActiveCompanyContext | null> {
  if (!req.user) throw new HttpError(401, 'Authentication required');
  const requested = requestedCompanyId(req, opts.explicitCompanyId);
  const uid = req.user.id;
  const globalAdmin = isAdmin(req);

  const buildCtx = (
    c: {
      id: string;
      name: string;
      displayName: string | null;
      slug: string;
      baseCurrency: string;
      timezone: string;
      dateFormat: string;
      numberFormat: string;
      preferredLanguage: string;
      status: string;
    },
    role: CompanyRole | null,
    isPlatformAdminOverride: boolean,
    seatClass: string = 'BUSINESS',
  ): ActiveCompanyContext => ({
    id: c.id,
    name: c.name,
    displayName: c.displayName,
    slug: c.slug,
    baseCurrency: c.baseCurrency,
    timezone: c.timezone,
    dateFormat: c.dateFormat,
    numberFormat: c.numberFormat,
    preferredLanguage: c.preferredLanguage,
    status: c.status,
    role,
    seatClass: seatClass === 'EMPLOYEE_SELF_SERVICE' ? 'EMPLOYEE_SELF_SERVICE' : 'BUSINESS',
    isPlatformAdminOverride,
  });

  if (requested) {
    const member = await prisma.companyMember.findUnique({
      where: { companyId_userId: { companyId: requested, userId: uid } },
      include: { company: true },
    });
    if (member && member.status === 'ACTIVE') {
      if (!opts.allowArchived && member.company.status === 'ARCHIVED') {
        throw new HttpError(403, 'This company workspace has been archived');
      }
      if (member.company.status === 'SUSPENDED' && !globalAdmin) {
        throw new HttpError(403, 'This company workspace is currently suspended');
      }
      const ctx = buildCtx(member.company, member.role as CompanyRole, false, member.seatClass);
      req.company = ctx;
      return ctx;
    }
    if (member && member.status === 'SUSPENDED') {
      throw new HttpError(403, 'Your access to this company workspace is currently suspended. Contact your administrator.');
    }
    if (globalAdmin) {
      const company = await prisma.company.findUnique({ where: { id: requested } });
      if (!company) throw notFound('Company');
      const ctx = buildCtx(company, null, true);
      req.company = ctx;
      return ctx;
    }
    throw notFound('Company');
  }

  // Fallback 1: user's last selected company preference
  const pref = await prisma.userPreference.findUnique({ where: { userId: uid } });
  if (pref?.lastCompanyId) {
    const m = await prisma.companyMember.findUnique({
      where: { companyId_userId: { companyId: pref.lastCompanyId, userId: uid } },
      include: { company: true },
    });
    if (m && m.status === 'ACTIVE' && m.company.status === 'ACTIVE') {
      const ctx = buildCtx(m.company, m.role as CompanyRole, false, m.seatClass);
      req.company = ctx;
      return ctx;
    }
  }

  // Fallback 2: user's first active company membership
  const first = await prisma.companyMember.findFirst({
    where: { userId: uid, status: 'ACTIVE', company: { status: 'ACTIVE' } },
    orderBy: [{ joinedAt: 'asc' }],
    include: { company: true },
  });
  if (first) {
    const ctx = buildCtx(first.company, first.role as CompanyRole, false, first.seatClass);
    req.company = ctx;
    return ctx;
  }

  if (opts.required) {
    throw new HttpError(409, 'No active company workspace selected. Create or join a company first.');
  }
  return null;
}

/** True when the caller holds an Employee Self-Service seat (portal-only) in `ctx`. Platform admins are never limited. */
export function isPortalOnlySeat(req: Request, ctx: ActiveCompanyContext): boolean {
  return ctx.seatClass === 'EMPLOYEE_SELF_SERVICE' && !isAdmin(req);
}

/** Rejects Employee Self-Service seats from business workspace areas. */
export function assertBusinessSeat(req: Request, ctx: ActiveCompanyContext) {
  if (isPortalOnlySeat(req, ctx)) throw forbidden(ESS_SEAT_MESSAGE);
}

/**
 * Middleware for business routers: Employee Self-Service seats may only use /ess.
 * Unauthenticated requests pass through so the router answers 401 itself.
 */
export function requireBusinessSeat(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) return next();
  const run = async () => {
    const ctx = req.company ?? (await resolveActiveCompany(req));
    if (ctx) assertBusinessSeat(req, ctx);
  };
  run().then(() => next(), next);
}

/** Ensures caller has at least `minRole` within `ctx` (or is a global platform ADMIN). */
export function assertCompanyRole(req: Request, ctx: ActiveCompanyContext, minRole: CompanyRole) {
  if (ctx.isPlatformAdminOverride && isAdmin(req)) return;
  if (hasCompanyRole(ctx.role, minRole)) return;
  throw forbidden(`Company ${minRole} role or higher is required for this action`);
}

/** Express middleware that resolves the active company and enforces a minimum company role. */
export function requireCompany(minRole: CompanyRole = 'VIEWER', opts: { paramName?: string; allowArchived?: boolean } = {}) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const explicitId = opts.paramName ? req.params[opts.paramName] : undefined;
      const ctx = await resolveActiveCompany(req, { explicitCompanyId: explicitId, required: true, allowArchived: opts.allowArchived });
      if (!ctx) return next(new HttpError(409, 'No active company workspace'));
      assertCompanyRole(req, ctx, minRole);
      next();
    } catch (e) {
      next(e);
    }
  };
}

/**
 * Strips filesystem paths always and masks sensitive registration/tax identifiers for non-admin
 * company members (MEMBER / VIEWER).
 */
export function serializeCompany<
  T extends {
    logoStoragePath?: string | null;
    registrationNumber?: string | null;
    taxIdentifier?: string | null;
  },
>(company: T, role: CompanyRole | null, globalAdmin: boolean) {
  const canViewSensitive = globalAdmin || role === 'OWNER' || role === 'ADMIN';
  const { logoStoragePath: _ignored, ...rest } = company;
  return {
    ...rest,
    registrationNumber: canViewSensitive ? company.registrationNumber ?? null : null,
    taxIdentifier: canViewSensitive ? company.taxIdentifier ?? null : null,
    sensitiveMasked: !canViewSensitive,
  };
}
