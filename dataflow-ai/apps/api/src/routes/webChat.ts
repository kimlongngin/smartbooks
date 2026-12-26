import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { ah, parse, HttpError, prisma } from '../lib/core';
import { aiOutsideCambodia, hasAiConsent, PRIVACY_NOTICE_VERSION, recordAiConsent } from '../lib/aiPrivacy';
import { storeVoice, transcribeVoice, voiceFile, voiceLanguage } from '../lib/voiceMessages';
import { confirmOffer, postMessage, sessionForKey, sessionView, shopForSlug, shopInfo, startSession, webChatUrl } from '../lib/webChat';

/**
 * Public web chat link: /api/v1/public/chat/:slug. No account; the visitor's chat key travels in the X-Chat-Key header
 * (never in the URL, so it stays out of server logs). Every route is rate limited per IP; sending also per chat.
 */
export const publicWebChatRouter = Router();

const buckets = new Map<string, number[]>();
function hit(key: string, max: number, windowMs: number) {
  const now = Date.now();
  const arr = (buckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (arr.length >= max) return false;
  arr.push(now);
  buckets.set(key, arr);
  if (buckets.size > 10_000) for (const [k, v] of buckets) if (v.every((t) => now - t >= windowMs)) buckets.delete(k);
  return true;
}
const limit = (name: string, max: number, windowMs = 60_000) => (req: Request, _res: Response, next: NextFunction) =>
  hit(`${name}:${req.ip || 'unknown'}`, max, windowMs) ? next() : next(new HttpError(429, 'Too many requests. Please wait a moment and try again.'));

const keyOf = (req: Request) => (req.get('x-chat-key') || '').trim() || undefined;

/**
 * Privacy: when the platform admin says customer chats go to an AI provider outside Cambodia
 * (setting privacy.ai_outside_cambodia), a visitor must agree before the AI reads their messages.
 * The agreement is kept in the audit log, one row per chat.
 */
async function consentNeeded(sessionId: string) {
  return (await aiOutsideCambodia()) && !(await hasAiConsent('web_chat_session', sessionId));
}
async function assertAiConsent(sessionId: string) {
  if (await consentNeeded(sessionId)) {
    throw new HttpError(409, 'Please read the privacy notice and agree before you send a message.', { code: 'ai_consent_required' });
  }
}

/** The chat page before the first message: shop, agent, and the product the link was made for. */
publicWebChatRouter.get(
  '/:slug',
  limit('chat-info', 60),
  ah(async (req, res) => {
    const { companyId, settings } = await shopForSlug(req.params.slug);
    const info = await shopInfo(companyId, settings, typeof req.query.product === 'string' ? req.query.product : null);
    res.json({ ...info, privacy: { aiOutsideCambodia: await aiOutsideCambodia(), version: PRIVACY_NOTICE_VERSION } });
  }),
);

/** Start a chat: returns the key the browser keeps, and the private link to continue it on another device. */
publicWebChatRouter.post(
  '/:slug/sessions',
  limit('chat-start', 5),
  ah(async (req, res) => {
    const { companyId } = await shopForSlug(req.params.slug);
    const body = parse(
      z.object({
        name: z.string().trim().max(80).optional().nullable(),
        productId: z.string().trim().max(40).optional().nullable(),
        src: z.string().trim().max(20).optional().nullable(),
        website: z.string().max(0).optional(), // honeypot: people never fill it in
      }),
      req.body ?? {},
    );
    const { key } = await startSession({ companyId, name: body.name, productId: body.productId, src: body.src, ip: req.ip || 'unknown' });
    // The key goes after "#": browsers never send that part to a server.
    res.status(201).json({ key, resumeUrl: `${webChatUrl(req.params.slug)}#k=${key}` });
  }),
);

publicWebChatRouter.get(
  '/:slug/session',
  limit('chat-read', 90),
  ah(async (req, res) => {
    const { companyId, settings } = await shopForSlug(req.params.slug);
    const session = await sessionForKey(companyId, keyOf(req));
    res.json({ ...(await sessionView(session, settings)), aiConsentNeeded: await consentNeeded(session.id) });
  }),
);

/** The visitor agrees to the privacy notice (their messages may be read by an AI provider outside Cambodia). */
publicWebChatRouter.post(
  '/:slug/consent',
  limit('chat-consent', 10),
  ah(async (req, res) => {
    const { companyId, settings } = await shopForSlug(req.params.slug);
    const session = await sessionForKey(companyId, keyOf(req));
    await recordAiConsent('web_chat_session', session.id, companyId, { aiOutsideCambodia: await aiOutsideCambodia() });
    res.status(201).json({ ...(await sessionView(session, settings)), aiConsentNeeded: false });
  }),
);

publicWebChatRouter.post(
  '/:slug/messages',
  limit('chat-send', 20),
  ah(async (req, res) => {
    const { companyId, settings } = await shopForSlug(req.params.slug);
    const session = await sessionForKey(companyId, keyOf(req));
    if (!hit(`chat-send-session:${session.id}`, 8, 60_000)) throw new HttpError(429, 'You are sending messages too fast. Please wait a moment.');
    await assertAiConsent(session.id);
    const { text } = parse(z.object({ text: z.string().trim().min(1).max(1000) }), req.body ?? {});
    await postMessage(session, settings, text);
    res.status(201).json(await sessionView(await sessionForKey(companyId, keyOf(req)), settings));
  }),
);

const voiceUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 1, fields: 2 } });

/** The visitor's voice message (the mic on the chat page): kept, transcribed by the local Whisper, answered like text. */
publicWebChatRouter.post(
  '/:slug/voice',
  limit('chat-send', 20),
  voiceUpload.single('audio'),
  ah(async (req, res) => {
    const { companyId, settings } = await shopForSlug(req.params.slug);
    const session = await sessionForKey(companyId, keyOf(req));
    if (!hit(`chat-send-session:${session.id}`, 8, 60_000)) throw new HttpError(429, 'You are sending messages too fast. Please wait a moment.');
    await assertAiConsent(session.id);
    if (!req.file?.buffer?.length) throw new HttpError(400, 'No recording was received');
    const voice = await storeVoice(companyId, req.file.buffer).catch(() => {
      throw new HttpError(422, 'This recording could not be read. Please try again.');
    });
    if (voice.audioSeconds < 0.5) throw new HttpError(422, 'The recording is too short.');
    const heard = await transcribeVoice(voice.audioPath, await voiceLanguage(companyId));
    await postMessage(session, settings, heard?.text || '🎤', voice);
    res.status(201).json(await sessionView(await sessionForKey(companyId, keyOf(req)), settings));
  }),
);

/** A voice message in this chat (the visitor's or the shop's spoken reply). The chat key must own the message. */
publicWebChatRouter.get(
  '/:slug/messages/:id/audio',
  limit('chat-audio', 120),
  ah(async (req, res) => {
    const { companyId } = await shopForSlug(req.params.slug);
    const session = await sessionForKey(companyId, keyOf(req));
    const msg = /^[0-9a-f-]{36}$/.test(req.params.id)
      ? await prisma.socialMessage.findFirst({ where: { id: req.params.id, companyId, channel: 'WEB_CHAT', threadKey: session.threadKey }, select: { audioPath: true } })
      : null;
    const file = msg?.audioPath ? voiceFile(msg.audioPath) : null;
    if (!file) throw new HttpError(404, 'Voice message not found');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.type('audio/mpeg').sendFile(file);
  }),
);

/** "Confirm order" on the summary the agent offered: name and phone required; pay-first with a stock hold. */
publicWebChatRouter.post(
  '/:slug/order',
  limit('chat-order', 6),
  ah(async (req, res) => {
    const { companyId, settings } = await shopForSlug(req.params.slug);
    const session = await sessionForKey(companyId, keyOf(req));
    const body = parse(
      z.object({
        offerId: z.string().uuid(),
        name: z.string().trim().min(2).max(80),
        phone: z.string().trim().min(6).max(40),
        address: z.string().trim().max(300).optional().nullable(),
        website: z.string().max(0).optional(),
      }),
      req.body ?? {},
    );
    await confirmOffer(session, settings, body);
    res.status(201).json(await sessionView(await sessionForKey(companyId, keyOf(req)), settings));
  }),
);
