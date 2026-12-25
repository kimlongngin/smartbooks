import type { NextFunction, Request, Response, RequestHandler } from 'express';
import { ZodError, type ZodTypeAny, type z } from 'zod';
import pino from 'pino';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { getPrisma, createBusinessPool, createReaderPool, type Prisma } from '@dataflow/database';
import { config } from '../config';

export const logger = pino({ level: config.logLevel, base: { svc: 'api' }, redact: ['req.headers.cookie', 'req.headers["x-csrf-token"]', 'password', '*.password', 'passwordHash'] });
export const prisma = getPrisma();
export const businessPool = createBusinessPool(8);
export const readerPool = createReaderPool(8);

let redis: Redis | undefined;
let queue: Queue | undefined;
export function getRedis() {
  if (!redis) redis = new Redis(config.redisUrl, { maxRetriesPerRequest: null, lazyConnect: false });
  return redis;
}
export function getQueue() {
  if (!queue) queue = new Queue(config.queueName, { connection: getRedis() });
  return queue;
}

export class HttpError extends Error {
  constructor(public status: number, message: string, public details?: unknown) {
    super(message);
  }
}
export const notFound = (what = 'Resource') => new HttpError(404, `${what} not found`);
export const forbidden = (msg = 'Forbidden') => new HttpError(403, msg);

export const ah =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    fn(req, res, next).catch(next);
  };

export function parse<T extends ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  return schema.parse(data);
}

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction) {
  if (err instanceof ZodError) {
    res.status(400).json({ error: 'Validation failed', issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
    return;
  }
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message, details: err.details });
    return;
  }
  const e = err as { code?: string; message?: string; type?: string };
  if (e?.code === 'LIMIT_FILE_SIZE') {
    res.status(413).json({ error: 'File exceeds the configured maximum upload size' });
    return;
  }
  if (e?.type === 'entity.too.large') {
    res.status(413).json({ error: 'Request body too large' });
    return;
  }
  logger.error({ err, path: req.path }, 'unhandled error');
  res.status(500).json({ error: 'Internal server error' });
}

export async function audit(req: Request, action: string, entityType: string, entityId: string | null, details?: Record<string, unknown>) {
  const companyId = (typeof details?.companyId === 'string' ? details.companyId : undefined) ?? req.company?.id ?? null;
  await prisma.auditLog.create({
    data: { actorId: req.user?.id ?? null, companyId, action, entityType, entityId, details: (details ?? undefined) as Prisma.InputJsonValue | undefined, ip: req.ip },
  });
}

export function paging(q: Record<string, unknown>, maxSize = 100) {
  const page = Math.max(1, Number(q.page ?? 1) || 1);
  const pageSize = Math.min(maxSize, Math.max(1, Number(q.pageSize ?? 20) || 20));
  return { page, pageSize, skip: (page - 1) * pageSize, take: pageSize };
}

export async function getCompanyName(): Promise<string> {
  return String(await getSetting('company.name', process.env.COMPANY_NAME ?? 'AutoBooks'));
}

/** Safe filename fragment: letters, digits, dash, underscore. */
export function fileSlug(s: string, fallback = 'export') {
  return s.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '_').slice(0, 60) || fallback;
}

export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  const s = await prisma.systemSetting.findUnique({ where: { key } });
  return (s?.value as T) ?? fallback;
}
