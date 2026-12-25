import { EventEmitter } from 'node:events';
import type { Response } from 'express';
import type Redis from 'ioredis';
import { getRedis, logger } from './core';

export type ChatRealtimeEvent =
  | {
      type: 'message.created';
      companyId: string;
      conversationId: string;
      direction: 'INBOUND' | 'OUTBOUND';
      channel: string;
      customerName?: string;
      preview?: string;
      at: string;
    }
  | {
      type: 'conversation.updated';
      companyId: string;
      conversationId: string;
      status?: string;
      assignedUserId?: string | null;
      assignedUserName?: string | null;
      at: string;
    }
  | {
      /** The AI Sales Agent started, drafted, sent or handed over an answer in a conversation. */
      type: 'ai.turn';
      companyId: string;
      conversationId: string;
      turnId: string;
      status: string;
      at: string;
    }
  | {
      type: 'typing';
      companyId: string;
      conversationId: string;
      userId: string;
      userName: string;
      isTyping: boolean;
      at: string;
    };

const CHANNEL_PREFIX = 'dataflow:chat:';
const localBus = new EventEmitter();
localBus.setMaxListeners(0);

const companyClients = new Map<string, Set<Response>>();
let subscriber: Redis | null = null;
let subscriberReady = false;

function ensureSubscriber() {
  if (subscriber) return;
  try {
    subscriber = getRedis().duplicate();
    subscriber.on('error', (err) => {
      subscriberReady = false;
      logger.warn({ err: err.message }, '[chat-realtime] Redis subscriber error, using local bus');
    });
    subscriber.on('ready', () => {
      subscriberReady = true;
      subscriber?.psubscribe(`${CHANNEL_PREFIX}*`).catch((err) => {
        logger.warn({ err: (err as Error).message }, '[chat-realtime] Redis psubscribe failed');
      });
    });
    subscriber.on('pmessage', (_pattern, channel, message) => {
      const companyId = channel.slice(CHANNEL_PREFIX.length);
      try {
        const event = JSON.parse(message) as ChatRealtimeEvent;
        fanOutLocal(companyId, event);
      } catch {
        /* ignore malformed payloads */
      }
    });
    // If already connected (duplicate connects automatically)
    if (subscriber.status === 'ready') {
      subscriberReady = true;
      void subscriber.psubscribe(`${CHANNEL_PREFIX}*`);
    }
  } catch (err) {
    logger.warn({ err: (err as Error).message }, '[chat-realtime] Redis unavailable, using local bus only');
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

function fanOutLocal(companyId: string, event: ChatRealtimeEvent) {
  const clients = companyClients.get(companyId);
  if (!clients || clients.size === 0) return;
  for (const res of clients) {
    writeSse(res, event.type, event);
  }
}

/** Publish a real-time chat event to all connected clients in a company (across instances via Redis Pub/Sub). */
export function publishChatEvent(event: ChatRealtimeEvent) {
  ensureSubscriber();
  if (subscriberReady) {
    getRedis()
      .publish(`${CHANNEL_PREFIX}${event.companyId}`, JSON.stringify(event))
      .catch(() => {
        fanOutLocal(event.companyId, event);
      });
  } else {
    fanOutLocal(event.companyId, event);
  }
  localBus.emit(event.companyId, event);
}

/** Register an Express SSE response for a company's Sales Inbox stream. Returns an unsubscribe cleanup fn. */
export function subscribeChatStream(companyId: string, res: Response): () => void {
  ensureSubscriber();

  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  let set = companyClients.get(companyId);
  if (!set) {
    set = new Set();
    companyClients.set(companyId, set);
  }
  set.add(res);

  writeSse(res, 'connected', { companyId, at: new Date().toISOString() });

  const heartbeat = setInterval(() => {
    if (res.writableEnded || res.destroyed) return;
    try {
      res.write(`: heartbeat ${Date.now()}\n\n`);
    } catch {
      /* ignore */
    }
  }, 25_000);

  return () => {
    clearInterval(heartbeat);
    const cur = companyClients.get(companyId);
    if (cur) {
      cur.delete(res);
      if (cur.size === 0) companyClients.delete(companyId);
    }
  };
}
