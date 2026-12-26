import { Router } from 'express';
import argon2 from 'argon2';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { loginSchema, registerSchema } from '@dataflow/shared';
import { prisma, ah, parse, HttpError, audit, getSetting } from '../lib/core';
import { createSession, destroySession, requireAuth } from '../middleware/auth';
import { emitNotification } from '../lib/notificationsEngine';

export const authRouter = Router();

const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: Number(process.env.AUTH_RATE_LIMIT ?? 30), standardHeaders: 'draft-7', legacyHeaders: false });

// Pre-computed hash so login timing does not reveal whether an email exists
const DUMMY_HASH = argon2.hash('dummy-password-for-timing', { type: argon2.argon2id });

const publicUser = (u: { id: string; email: string; name: string; title: string | null; role: { name: string } | string }) => ({
  id: u.id,
  email: u.email,
  name: u.name,
  title: u.title,
  role: typeof u.role === 'string' ? u.role : u.role.name,
});

authRouter.post(
  '/register',
  authLimiter,
  ah(async (req, res) => {
    if (!(await getSetting('auth.allow_registration', true))) throw new HttpError(403, 'Self-service registration is disabled');
    const body = parse(registerSchema.extend({ skipDefaultCompany: z.boolean().optional(), privacyAccepted: z.boolean().optional() }), req.body);
    const exists = await prisma.user.findUnique({ where: { email: body.email } });
    if (exists) throw new HttpError(409, 'An account with this email already exists');
    const role = await prisma.role.findUniqueOrThrow({ where: { name: 'USER' } });
    const user = await prisma.user.create({
      data: { email: body.email, name: body.name, roleId: role.id, passwordHash: await argon2.hash(body.password, { type: argon2.argon2id }) },
      include: { role: true },
    });
    let defaultCompanyId: string | null = null;
    if (!body.skipDefaultCompany) {
      const slugBase =
        `${body.name}-workspace`
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 40) || 'workspace';
      const slug = `${slugBase}-${user.id.slice(0, 8)}`;
      const company = await prisma.company.create({
        data: {
          name: `${body.name} Workspace`,
          displayName: `${body.name} Workspace`,
          slug,
          createdById: user.id,
          members: { create: { userId: user.id, role: 'OWNER', status: 'ACTIVE' } },
        },
      });
      await prisma.userPreference.create({ data: { userId: user.id, lastCompanyId: company.id } });
      defaultCompanyId = company.id;
    }
    const { csrfToken } = await createSession(req, res, user.id);
    req.user = { ...publicUser(user), role: 'USER', sessionId: '', csrfToken };
    await audit(req, 'auth.register', 'user', user.id, defaultCompanyId ? { defaultCompanyId } : undefined);
    // The privacy notice the person agreed to when signing up (the web sign-up form requires it).
    if (body.privacyAccepted) await audit(req, 'privacy.accepted', 'user', user.id, { noticeVersion: '2026-12-26' });
    void emitNotification({
      companyId: null,
      category: 'REGISTRATION',
      title: `New registration: ${user.name}`,
      titleKm: `ការចុះឈ្មោះថ្មី៖ ${user.name}`,
      body: user.email,
      bodyKm: user.email,
      link: '/admin/users',
      entityType: 'user',
      entityId: user.id,
    });
    res.status(201).json({ user: publicUser(user), csrfToken, lastCompanyId: defaultCompanyId });
  }),
);

authRouter.post(
  '/login',
  authLimiter,
  ah(async (req, res) => {
    const body = parse(loginSchema, req.body);
    const user = await prisma.user.findUnique({ where: { email: body.email }, include: { role: true } });
    const ok = user ? await argon2.verify(user.passwordHash, body.password) : (await argon2.verify(await DUMMY_HASH, body.password), false);
    if (!user || !ok) throw new HttpError(401, 'Invalid email or password');
    if (!user.isActive) throw new HttpError(403, 'This account has been deactivated');
    const { csrfToken } = await createSession(req, res, user.id);
    await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    req.user = { ...publicUser(user), role: user.role.name as 'USER' | 'ADMIN', sessionId: '', csrfToken };
    await audit(req, 'auth.login', 'user', user.id);
    res.json({ user: publicUser(user), csrfToken });
  }),
);

authRouter.post(
  '/logout',
  ah(async (req, res) => {
    if (req.user) await audit(req, 'auth.logout', 'user', req.user.id);
    await destroySession(req, res);
    res.status(204).end();
  }),
);

authRouter.get(
  '/me',
  requireAuth,
  ah(async (req, res) => {
    const u = req.user!;
    const pref = await prisma.userPreference.findUnique({ where: { userId: u.id }, select: { lastCompanyId: true } });
    res.json({ user: { id: u.id, email: u.email, name: u.name, title: u.title, role: u.role }, csrfToken: u.csrfToken, lastCompanyId: pref?.lastCompanyId ?? null });
  }),
);
