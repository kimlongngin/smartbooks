import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { RoleName } from '@dataflow/shared';
import { config } from '../config';
import { prisma, HttpError, forbidden, notFound } from '../lib/core';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  title: string | null;
  role: RoleName;
  sessionId: string;
  csrfToken: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
      authViaBearer?: boolean;
    }
  }
}

export const SESSION_COOKIE = 'df_session';
export const CSRF_COOKIE = 'df_csrf';
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export async function createSession(req: Request, res: Response, userId: string) {
  const token = randomBytes(32).toString('base64url');
  const csrfToken = randomBytes(24).toString('base64url');
  const expiresAt = new Date(Date.now() + config.sessionTtlHours * 3600 * 1000);
  await prisma.session.create({
    data: { userId, tokenHash: sha256(token), csrfToken, expiresAt, ip: req.ip, userAgent: req.get('user-agent')?.slice(0, 300) },
  });
  const base = { sameSite: 'lax' as const, secure: config.cookieSecure, path: '/', expires: expiresAt };
  res.cookie(SESSION_COOKIE, token, { ...base, httpOnly: true });
  // Double-submit CSRF token: readable by the SPA, echoed in the X-CSRF-Token header.
  res.cookie(CSRF_COOKIE, csrfToken, { ...base, httpOnly: false });
  return { token, csrfToken, expiresAt };
}

export async function destroySession(req: Request, res: Response) {
  if (req.user) await prisma.session.deleteMany({ where: { id: req.user.sessionId } });
  res.clearCookie(SESSION_COOKIE, { path: '/' });
  res.clearCookie(CSRF_COOKIE, { path: '/' });
}

/** Loads the session (if any) from the HttpOnly cookie or Authorization: Bearer <token> (mobile). */
export async function loadSession(req: Request, _res: Response, next: NextFunction) {
  try {
    const authHeader = req.get('authorization');
    const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
    const token = bearer || req.cookies?.[SESSION_COOKIE];
    if (typeof token === 'string' && token.length > 20) {
      const s = await prisma.session.findUnique({ where: { tokenHash: sha256(token) }, include: { user: { include: { role: true } } } });
      if (s && s.expiresAt > new Date() && s.user.isActive) {
        req.user = { id: s.user.id, email: s.user.email, name: s.user.name, title: s.user.title, role: s.user.role.name as RoleName, sessionId: s.id, csrfToken: s.csrfToken };
        req.authViaBearer = Boolean(bearer);
        if (Date.now() - s.lastSeenAt.getTime() > 60000) await prisma.session.update({ where: { id: s.id }, data: { lastSeenAt: new Date() } });
      } else if (s) {
        await prisma.session.delete({ where: { id: s.id } }).catch(() => undefined);
      }
    }
    next();
  } catch (e) {
    next(e);
  }
}

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * CSRF protection:
 *  1) Origin/Referer must match an allowed web origin for every state-changing request.
 *  2) Cookie-authenticated state-changing requests must carry X-CSRF-Token equal to the session token.
 *     (Bearer-authenticated mobile API clients are exempt from cookie CSRF.)
 */
export function csrfProtection(req: Request, _res: Response, next: NextFunction) {
  if (SAFE.has(req.method)) return next();
  if (req.authViaBearer) return next();
  const origin = req.get('origin') ?? (req.get('referer') ? new URL(req.get('referer')!).origin : undefined);
  const selfOrigin = `${req.protocol}://${req.get('host')}`;
  if (origin && origin !== selfOrigin && !config.webOrigins.includes(origin)) return next(forbidden('Cross-origin request rejected'));
  if (req.user) {
    const sent = req.get('x-csrf-token') ?? '';
    const a = Buffer.from(sent);
    const b = Buffer.from(req.user.csrfToken);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return next(forbidden('Invalid CSRF token'));
  }
  next();
}

export function requireAuth(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) return next(new HttpError(401, 'Authentication required'));
  next();
}

export function requireRole(role: RoleName) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(new HttpError(401, 'Authentication required'));
    if (req.user.role !== role) return next(forbidden('Insufficient role'));
    next();
  };
}

export const isAdmin = (req: Request) => req.user?.role === 'ADMIN';

// ───────── Company-aware ownership & RBAC checks (return 404 to avoid leaking existence) ─────────

import { hasCompanyRole, type CompanyRole } from '@dataflow/shared';
import { requestedCompanyId } from './company';

async function checkCompanyAccess(
  req: Request,
  companyId: string | null,
  ownerId: string,
  minRole: CompanyRole,
): Promise<boolean> {
  if (isAdmin(req)) return true;
  const headerCompanyId = requestedCompanyId(req);
  if (companyId) {
    if (headerCompanyId && headerCompanyId !== companyId) return false;
    const member = await prisma.companyMember.findUnique({
      where: { companyId_userId: { companyId, userId: req.user!.id } },
      include: { company: { select: { status: true } } },
    });
    if (!member || member.status !== 'ACTIVE' || member.company.status !== 'ACTIVE') return false;
    if (!hasCompanyRole(member.role as CompanyRole, minRole)) {
      throw forbidden(`Company ${minRole} role or higher is required for this action`);
    }
    return true;
  }
  return ownerId === req.user!.id;
}

export async function datasetForUser(req: Request, id: string, minRole: CompanyRole = 'VIEWER') {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound('Dataset');
  const ds = await prisma.dataset.findUnique({ where: { id } });
  if (!ds) throw notFound('Dataset');
  const ok = await checkCompanyAccess(req, ds.companyId, ds.ownerId, minRole);
  if (!ok) throw notFound('Dataset');
  return ds;
}

export async function dashboardForUser(req: Request, id: string, need: 'VIEW' | 'EDIT' = 'VIEW') {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound('Dashboard');
  const d = await prisma.dashboard.findUnique({ where: { id }, include: { permissions: { where: { userId: req.user!.id } } } });
  if (!d) throw notFound('Dashboard');
  if (isAdmin(req)) return d;
  const headerCompanyId = requestedCompanyId(req);
  if (d.companyId) {
    if (headerCompanyId && headerCompanyId !== d.companyId) throw notFound('Dashboard');
    const member = await prisma.companyMember.findUnique({
      where: { companyId_userId: { companyId: d.companyId, userId: req.user!.id } },
      include: { company: { select: { status: true } } },
    });
    if (member && member.status === 'ACTIVE' && member.company.status === 'ACTIVE') {
      const role = member.role as CompanyRole;
      if (need === 'EDIT') {
        if (hasCompanyRole(role, 'ADMIN') || (hasCompanyRole(role, 'MEMBER') && d.ownerId === req.user!.id) || d.permissions[0]?.permission === 'EDIT') {
          return d;
        }
        throw forbidden('Edit permission required');
      }
      if (d.status === 'PUBLISHED' || d.ownerId === req.user!.id || hasCompanyRole(role, 'ADMIN')) {
        return d;
      }
      throw notFound('Dashboard');
    }
    // Allow explicit per-dashboard sharing of a PUBLISHED dashboard when no mismatched company header is sent
    const shared = d.permissions[0];
    if (!headerCompanyId && shared && d.status === 'PUBLISHED') {
      if (need === 'EDIT' && shared.permission !== 'EDIT') throw forbidden('Edit permission required');
      return d;
    }
    throw notFound('Dashboard');
  }
  if (d.ownerId === req.user!.id) return d;
  const p = d.permissions[0];
  if (!p || d.status !== 'PUBLISHED') throw notFound('Dashboard');
  if (need === 'EDIT' && p.permission !== 'EDIT') throw forbidden('Edit permission required');
  return d;
}

export async function jobForUser(req: Request, id: string, minRole: CompanyRole = 'VIEWER') {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound('Job');
  const j = await prisma.etlJob.findUnique({ where: { id } });
  if (!j) throw notFound('Job');
  const ok = await checkCompanyAccess(req, j.companyId, j.ownerId, minRole);
  if (!ok) throw notFound('Job');
  return j;
}
