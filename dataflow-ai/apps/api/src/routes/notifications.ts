import { Router } from 'express';
import { z } from 'zod';
import { ah, parse, HttpError } from '../lib/core';
import { requireAuth } from '../middleware/auth';
import { resolveActiveCompany } from '../middleware/company';
import {
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  subscribeNotificationStream,
} from '../lib/notificationsEngine';

export const notificationsRouter = Router();
notificationsRouter.use(requireAuth);

const listQuerySchema = z.object({
  category: z.string().trim().max(40).optional(),
  unreadOnly: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

notificationsRouter.get(
  '/',
  ah(async (req, res) => {
    const q = parse(listQuerySchema, req.query);
    const company = await resolveActiveCompany(req, { required: false });
    const data = await listNotifications({
      companyId: company?.id ?? null,
      userId: req.user!.id,
      isAdmin: req.user!.role === 'ADMIN',
      category: q.category || undefined,
      unreadOnly: q.unreadOnly,
      limit: q.limit,
    });
    res.json(data);
  }),
);

notificationsRouter.get(
  '/stream',
  ah(async (req, res) => {
    const qCompany = typeof req.query.companyId === 'string' && req.query.companyId.trim() ? req.query.companyId.trim() : null;
    if (qCompany && !req.headers['x-company-id']) {
      req.headers['x-company-id'] = qCompany;
    }
    const company = await resolveActiveCompany(req, { required: false });
    const unsubscribe = subscribeNotificationStream({
      companyId: company?.id ?? null,
      userId: req.user!.id,
      isAdmin: req.user!.role === 'ADMIN',
      res,
    });
    req.on('close', unsubscribe);
    req.on('end', unsubscribe);
  }),
);

notificationsRouter.post(
  '/:id/read',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: false });
    const updated = await markNotificationRead(req.params.id, {
      companyId: company?.id ?? null,
      userId: req.user!.id,
      isAdmin: req.user!.role === 'ADMIN',
    });
    if (!updated) throw new HttpError(404, 'Notification not found');
    res.json({ notification: updated });
  }),
);

notificationsRouter.post(
  '/read-all',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: false });
    const body = parse(z.object({ category: z.string().trim().max(40).optional() }), req.body ?? {});
    const result = await markAllNotificationsRead({
      companyId: company?.id ?? null,
      userId: req.user!.id,
      isAdmin: req.user!.role === 'ADMIN',
      category: body.category || undefined,
    });
    res.json(result);
  }),
);
