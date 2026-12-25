import { Router } from 'express';
import { ah, logger } from '../lib/core';
import { metaSignatureValid, takeMetaWebhook } from '../lib/socialInbox';

/**
 * Meta (Facebook) webhook: Messenger messages and Page comments for pages whose inbox is on.
 * Set it up in the Meta app: callback URL https://<public address>/api/v1/public/meta/webhook,
 * verify token = META_VERIFY_TOKEN, fields: messages, feed. Every call must carry a valid signature.
 */
export const metaWebhookRouter = Router();

metaWebhookRouter.get('/webhook', (req, res) => {
  const token = process.env.META_VERIFY_TOKEN;
  if (token && req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === token) {
    return res.status(200).type('text/plain').send(String(req.query['hub.challenge'] ?? ''));
  }
  res.sendStatus(403);
});

metaWebhookRouter.post(
  '/webhook',
  ah(async (req, res) => {
    const secret = process.env.META_APP_SECRET;
    if (!secret) return res.status(503).json({ error: 'Facebook is not set up on this server (META_APP_SECRET).' });
    const raw = (req as unknown as { rawBody?: string }).rawBody ?? '';
    if (!metaSignatureValid(raw, req.get('x-hub-signature-256'), secret)) return res.sendStatus(401);
    // Always 200 once the call is genuine: Meta retries failures, and one bad event must not block the rest.
    const taken = await takeMetaWebhook(req.body ?? {}).catch((err) => {
      logger.warn({ err: (err as Error).message }, '[meta-webhook] not processed');
      return null;
    });
    res.status(200).json({ ok: true, ...(taken ?? {}) });
  }),
);
