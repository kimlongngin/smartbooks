import type { Response } from 'express';
import type Redis from 'ioredis';
import { getRedis, logger, prisma } from './core';

export type NotificationCategory =
  | 'REGISTRATION'
  | 'SALE'
  | 'PAYMENT'
  | 'RETURN'
  | 'INVENTORY'
  | 'INBOX'
  | 'ACCOUNTING'
  | 'SYSTEM';

export interface EmitNotificationInput {
  companyId?: string | null;
  userId?: string | null;
  category: NotificationCategory;
  title: string;
  titleKm?: string | null;
  body?: string | null;
  bodyKm?: string | null;
  link?: string | null;
  entityType?: string | null;
  entityId?: string | null;
}

export interface NotificationDto {
  id: string;
  companyId: string | null;
  userId: string | null;
  category: string;
  title: string;
  titleKm: string | null;
  body: string | null;
  bodyKm: string | null;
  link: string | null;
  entityType: string | null;
  entityId: string | null;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
}

const CHANNEL_PREFIX = 'dataflow:notif:';
const GLOBAL_KEY = '__global__';

interface ClientEntry {
  res: Response;
  userId: string;
  isAdmin: boolean;
}

const channelClients = new Map<string, Set<ClientEntry>>();
let subscriber: Redis | null = null;
let subscriberReady = false;

function ensureSubscriber() {
  if (subscriber) return;
  try {
    subscriber = getRedis().duplicate();
    subscriber.on('error', (err) => {
      subscriberReady = false;
      logger.warn({ err: err.message }, '[notifications] Redis subscriber error, falling back to local bus');
    });
    subscriber.on('ready', () => {
      subscriberReady = true;
      subscriber?.psubscribe(`${CHANNEL_PREFIX}*`).catch((err) => {
        logger.warn({ err: (err as Error).message }, '[notifications] Redis psubscribe failed');
      });
    });
    subscriber.on('pmessage', (_pattern, channel, message) => {
      const key = channel.slice(CHANNEL_PREFIX.length);
      try {
        const dto = JSON.parse(message) as NotificationDto;
        fanOutLocal(key, dto);
      } catch {
        /* ignore malformed payloads */
      }
    });
    if (subscriber.status === 'ready') {
      subscriberReady = true;
      void subscriber.psubscribe(`${CHANNEL_PREFIX}*`);
    }
  } catch (err) {
    logger.warn({ err: (err as Error).message }, '[notifications] Redis unavailable, using local delivery');
  }
}

function writeSse(res: Response, eventName: string, payload: unknown) {
  if (res.writableEnded || res.destroyed) return;
  try {
    res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
  } catch {
    /* client disconnected */
  }
}

function fanOutLocal(key: string, dto: NotificationDto) {
  const clients = channelClients.get(key);
  if (!clients || clients.size === 0) return;
  for (const c of clients) {
    if (dto.userId && dto.userId !== c.userId) continue;
    if (key === GLOBAL_KEY && !c.isAdmin) continue;
    writeSse(c.res, 'notification.created', dto);
  }
}

function toDto(row: {
  id: string;
  companyId: string | null;
  userId: string | null;
  category: string;
  title: string;
  titleKm: string | null;
  body: string | null;
  bodyKm: string | null;
  link: string | null;
  entityType: string | null;
  entityId: string | null;
  isRead: boolean;
  readAt: Date | null;
  createdAt: Date;
}): NotificationDto {
  return {
    ...row,
    readAt: row.readAt ? row.readAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Persist a notification and push it in real time to connected SSE clients. Never throws into business flows. */
export async function emitNotification(input: EmitNotificationInput): Promise<NotificationDto | null> {
  try {
    const row = await prisma.appNotification.create({
      data: {
        companyId: input.companyId ?? null,
        userId: input.userId ?? null,
        category: input.category,
        title: input.title,
        titleKm: input.titleKm ?? null,
        body: input.body ?? null,
        bodyKm: input.bodyKm ?? null,
        link: input.link ?? null,
        entityType: input.entityType ?? null,
        entityId: input.entityId ?? null,
      },
    });
    const dto = toDto(row);
    const key = row.companyId ?? GLOBAL_KEY;
    ensureSubscriber();
    if (subscriberReady) {
      getRedis()
        .publish(`${CHANNEL_PREFIX}${key}`, JSON.stringify(dto))
        .catch(() => fanOutLocal(key, dto));
    } else {
      fanOutLocal(key, dto);
    }
    return dto;
  } catch (err) {
    logger.warn({ err: (err as Error).message, category: input.category }, '[notifications] Failed to emit notification');
    return null;
  }
}

export function subscribeNotificationStream(opts: {
  companyId: string | null;
  userId: string;
  isAdmin: boolean;
  res: Response;
}): () => void {
  ensureSubscriber();
  const { companyId, userId, isAdmin, res } = opts;

  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const entry: ClientEntry = { res, userId, isAdmin };
  const keys: string[] = [];
  if (companyId) keys.push(companyId);
  if (isAdmin) keys.push(GLOBAL_KEY);

  for (const k of keys) {
    let set = channelClients.get(k);
    if (!set) {
      set = new Set();
      channelClients.set(k, set);
    }
    set.add(entry);
  }

  writeSse(res, 'connected', { companyId, at: new Date().toISOString() });
  const heartbeat = setInterval(() => {
    if (res.writableEnded || res.destroyed) return;
    try {
      res.write(`: ping ${Date.now()}\n\n`);
    } catch {
      /* ignore */
    }
  }, 25_000);

  return () => {
    clearInterval(heartbeat);
    for (const k of keys) {
      const set = channelClients.get(k);
      if (set) {
        set.delete(entry);
        if (set.size === 0) channelClients.delete(k);
      }
    }
  };
}

function buildScopeWhere(opts: { companyId: string | null; userId: string; isAdmin: boolean }) {
  const scopes: Record<string, unknown>[] = [];
  if (opts.companyId) {
    scopes.push({
      companyId: opts.companyId,
      OR: [{ userId: null }, { userId: opts.userId }],
    });
  }
  if (opts.isAdmin) {
    scopes.push({ companyId: null });
  }
  if (scopes.length === 0) {
    scopes.push({ userId: opts.userId });
  }
  return { OR: scopes };
}

export async function listNotifications(opts: {
  companyId: string | null;
  userId: string;
  isAdmin: boolean;
  category?: string;
  unreadOnly?: boolean;
  limit?: number;
}) {
  const scopeWhere = buildScopeWhere(opts);
  const where: Record<string, unknown> = { ...scopeWhere };
  if (opts.category) where.category = opts.category;
  if (opts.unreadOnly) where.isRead = false;

  const [rows, unreadCount] = await Promise.all([
    prisma.appNotification.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(opts.limit ?? 30, 1), 100),
    }),
    prisma.appNotification.count({
      where: { ...scopeWhere, isRead: false },
    }),
  ]);

  return { items: rows.map(toDto), unreadCount };
}

export async function markNotificationRead(id: string, opts: { companyId: string | null; userId: string; isAdmin: boolean }) {
  const scopeWhere = buildScopeWhere(opts);
  const existing = await prisma.appNotification.findFirst({ where: { id, ...scopeWhere } });
  if (!existing) return null;
  const updated = await prisma.appNotification.update({
    where: { id: existing.id },
    data: { isRead: true, readAt: existing.readAt ?? new Date() },
  });
  return toDto(updated);
}

export async function markAllNotificationsRead(opts: { companyId: string | null; userId: string; isAdmin: boolean; category?: string }) {
  const scopeWhere = buildScopeWhere(opts);
  const where: Record<string, unknown> = { ...scopeWhere, isRead: false };
  if (opts.category) where.category = opts.category;
  const res = await prisma.appNotification.updateMany({
    where,
    data: { isRead: true, readAt: new Date() },
  });
  return { updated: res.count };
}
