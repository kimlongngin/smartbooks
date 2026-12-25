import crypto from 'node:crypto';
import type { SalesConversation, SocialAccount } from '@prisma/client';
import { prisma, logger } from './core';
import { decryptToken } from './commerceEngine';
import { commentThread, recordInbound } from './salesInboxEngine';
import { telegramCall, tgBase } from './socialPublisher';
import { publishChatEvent } from './chatRealtime';
import { storeVoice, telegramVoice, transcribeVoice, voiceFile, voiceLanguage, type StoredVoice } from './voiceMessages';

/**
 * Live social inbox. Customers' Telegram messages (to the shop's bot), Facebook Messenger messages and Facebook
 * comments come into the Sales Inbox, where the AI agent and the sellers answer them; every reply is sent back out
 * on the platform it came from, and a failed send is recorded on the message so the seller can see it.
 *
 * Telegram is read by polling (works on a laptop with no public address). Facebook sends events to a webhook,
 * which needs a public HTTPS address (a tunnel such as ngrok/cloudflared in development).
 * TikTok has no API for reading or answering comments for ordinary businesses, so TikTok stays assisted.
 */

const metaBase = () => (process.env.META_GRAPH_BASE || 'https://graph.facebook.com/v20.0').replace(/\/+$/, '');

export const botIdOf = (token: string) => token.split(':')[0];
export const telegramThread = (botId: string, chatId: number | string) => `tg:${botId}:${chatId}`;
export const messengerThread = (pageId: string, psid: string) => `fb:${pageId}:${psid}`;

const isUnique = (err: unknown) => (err as { code?: string }).code === 'P2002';

/** Splits a long reply at line or word breaks so each part fits the platform's limit. */
export function splitForPlatform(text: string, max: number): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n', max);
    if (cut < max * 0.5) cut = rest.lastIndexOf(' ', max);
    if (cut < max * 0.5) cut = max;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

function tokenOf(account: Pick<SocialAccount, 'accessTokenEncrypted'>): string | null {
  try {
    return account.accessTokenEncrypted ? decryptToken(account.accessTokenEncrypted) : null;
  } catch {
    return null;
  }
}

// ───────────────────────── Telegram: customers write to the shop's bot ─────────────────────────

interface TgMessage {
  message_id: number;
  date: number;
  chat: { id: number; type: string };
  from?: { id: number; first_name?: string; last_name?: string; username?: string; is_bot?: boolean };
  text?: string;
  caption?: string;
  photo?: unknown[];
  sticker?: { emoji?: string };
  voice?: { file_id?: string; duration?: number };
  audio?: { file_id?: string; duration?: number };
  video?: unknown;
  document?: unknown;
  location?: unknown;
  contact?: { phone_number?: string };
}
interface TgUpdate {
  update_id: number;
  message?: TgMessage;
}

function telegramText(m: TgMessage): string | null {
  const t = (m.text ?? '').trim();
  if (/^\/start\b/i.test(t)) return 'Hi 👋'; // the button a customer taps to open the bot
  if (t) return t.slice(0, 4000);
  if (m.contact?.phone_number) return `My phone number: ${m.contact.phone_number}`;
  const caption = (m.caption ?? '').trim();
  const kind = m.photo ? '[Photo]' : m.sticker ? m.sticker.emoji || '[Sticker]' : m.voice ? '[Voice message]' : m.video ? '[Video]' : m.document ? '[File]' : m.location ? '[Location]' : null;
  if (!kind && !caption) return null;
  return [kind, caption].filter(Boolean).join(' ');
}

/**
 * A customer's voice note: kept as MP3 on the message, and what they said becomes the message text (local Whisper),
 * so the AI agent and the seller read it like a typed message. Null when it could not be downloaded or stored.
 */
async function takeVoiceNote(companyId: string, messageId: string, download: () => Promise<Buffer>, fallback: string): Promise<string | null> {
  let stored: StoredVoice;
  try {
    stored = await storeVoice(companyId, await download());
  } catch (err) {
    logger.warn({ err: (err as Error).message }, '[social-inbox] voice note not stored');
    return null;
  }
  const heard = await transcribeVoice(stored.audioPath, await voiceLanguage(companyId));
  const body = heard?.text ? heard.text.slice(0, 4000) : fallback;
  await prisma.socialMessage.update({ where: { id: messageId }, data: { ...stored, body } });
  return body;
}

async function telegramFile(token: string, fileId: string): Promise<Buffer> {
  const f = await telegramCall<{ file_path?: string; file_size?: number }>(token, 'getFile', { file_id: fileId });
  if (!f.file_path) throw new Error('Telegram did not give the file');
  if ((f.file_size ?? 0) > 20 * 1024 * 1024) throw new Error('The voice message is too large');
  const res = await fetch(`${tgBase()}/file/bot${token}/${f.file_path}`, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`Telegram file download failed (${res.status})`);
  return Buffer.from(await res.arrayBuffer());
}

async function takeTelegramUpdate(account: SocialAccount, token: string, u: TgUpdate): Promise<boolean> {
  const botId = botIdOf(token);
  const m = u.message;
  if (!m || m.chat.type !== 'private' || m.from?.is_bot) return false; // channel posts and groups are not sales chats
  let text = telegramText(m);
  if (!text) return false;
  const from = m.from;
  const name = [from?.first_name, from?.last_name].filter(Boolean).join(' ').trim() || (from?.username ? `@${from.username}` : 'Telegram customer');
  const threadKey = telegramThread(botId, m.chat.id);
  // When we received it, not Telegram's whole-second stamp: a message must never sort before a reply already sent.
  const at = new Date();
  let saved: { id: string };
  try {
    saved = await prisma.socialMessage.create({
      data: {
        companyId: account.companyId,
        channel: 'TELEGRAM',
        threadKey,
        customerName: name,
        customerPhone: m.contact?.phone_number ?? null,
        direction: 'INBOUND',
        body: text,
        status: 'OPEN',
        externalId: `${botId}:${m.chat.id}:${m.message_id}`, // message numbers repeat across chats
        socialAccountId: account.id,
        createdAt: at,
      },
    });
  } catch (err) {
    if (isUnique(err)) return false; // already have it
    throw err;
  }
  const note = m.voice?.file_id ?? m.audio?.file_id;
  if (note) text = (await takeVoiceNote(account.companyId, saved.id, () => telegramFile(token, note), text)) ?? text;
  await recordInbound({
    companyId: account.companyId,
    channel: 'TELEGRAM',
    threadKey,
    customerName: name,
    // A stable handle, so two customers with the same name are never mixed up.
    customerHandle: from?.username ? `@${from.username}` : `tg:${from?.id ?? m.chat.id}`,
    customerPhone: m.contact?.phone_number ?? null,
    text,
    at,
  });
  return true;
}

/** Reads new messages for every bot whose inbox is on. One read per bot, even if it serves several channels. */
export async function pollTelegramOnce(): Promise<{ received: number; bots: number }> {
  const accounts = await prisma.socialAccount.findMany({
    where: { platform: 'TELEGRAM_CHANNEL', status: 'CONNECTED', inboxEnabled: true },
    orderBy: { createdAt: 'asc' },
  });
  const byToken = new Map<string, SocialAccount[]>();
  for (const a of accounts) {
    const token = tokenOf(a);
    if (!token) continue;
    const list = byToken.get(token) ?? [];
    list.push(a);
    byToken.set(token, list);
  }
  let received = 0;
  for (const [token, accs] of byToken) {
    // A bot answers for one company: the first one that connected it.
    const owner = accs[0];
    const sameCompany = accs.filter((a) => a.companyId === owner.companyId).map((a) => a.id);
    const offset = Math.max(0, ...accs.map((a) => Number(a.inboxCursor ?? 0) || 0));
    try {
      const updates = await telegramCall<TgUpdate[]>(token, 'getUpdates', { ...(offset ? { offset } : {}), timeout: 0, allowed_updates: ['message'] }, 15_000);
      let next = offset;
      for (const u of updates) {
        next = Math.max(next, u.update_id + 1);
        try {
          if (await takeTelegramUpdate(owner, token, u)) received++;
        } catch (err) {
          logger.warn({ err: (err as Error).message, updateId: u.update_id }, '[social-inbox] telegram message skipped');
        }
      }
      await prisma.socialAccount.updateMany({
        where: { id: { in: sameCompany } },
        data: { inboxCursor: next ? String(next) : null, inboxCheckedAt: new Date(), inboxError: null },
      });
    } catch (err) {
      await prisma.socialAccount.updateMany({
        where: { id: { in: sameCompany } },
        data: { inboxCheckedAt: new Date(), inboxError: (err as Error).message.slice(0, 300) },
      });
    }
  }
  return { received, bots: byToken.size };
}

/** Turns a Telegram bot's inbox on: a bot read by polling must not also have a webhook. */
export async function prepareTelegramInbox(account: SocialAccount) {
  const token = tokenOf(account);
  if (!token) throw new Error('The bot token could not be read. Connect the channel again.');
  await telegramCall(token, 'deleteWebhook', { drop_pending_updates: false });
}

let tgTimer: NodeJS.Timeout | null = null;
let tgBusy = false;
export function startSocialInbox() {
  if (tgTimer || process.env.NODE_ENV === 'test' || process.env.SOCIAL_INBOX === 'off') return;
  const every = Math.max(1000, Number(process.env.SOCIAL_INBOX_POLL_MS) || 3000);
  tgTimer = setInterval(() => {
    if (tgBusy) return;
    tgBusy = true;
    void pollTelegramOnce()
      .catch((err) => logger.warn({ err: String(err) }, '[social-inbox] telegram poll failed'))
      .finally(() => {
        tgBusy = false;
      });
  }, every);
  tgTimer.unref();
}
export function stopSocialInbox() {
  if (tgTimer) clearInterval(tgTimer);
  tgTimer = null;
}

// ───────────────────────── Facebook: Messenger and Page comments (webhook) ─────────────────────────

/** Meta signs every webhook call with the app secret (X-Hub-Signature-256). */
export function metaSignatureValid(rawBody: string, header: string | undefined, secret: string) {
  if (!header?.startsWith('sha256=')) return false;
  const expected = `sha256=${crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')}`;
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function metaRequest<T>(method: 'GET' | 'POST', path: string, token: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${metaBase()}/${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    throw new Error(`Facebook is not reachable: ${e instanceof Error ? e.message : String(e)}`);
  }
  const json = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!res.ok || json.error) throw new Error(`Facebook: ${json.error?.message || `HTTP ${res.status}`}`);
  return json;
}

const nameCache = new Map<string, string>();
async function messengerName(account: SocialAccount, psid: string) {
  const key = `${account.pageId}:${psid}`;
  const hit = nameCache.get(key);
  if (hit) return hit;
  const token = tokenOf(account);
  const profile = token ? await metaRequest<{ name?: string; first_name?: string; last_name?: string }>('GET', `${psid}?fields=name,first_name,last_name`, token).catch(() => null) : null;
  const name = profile?.name || [profile?.first_name, profile?.last_name].filter(Boolean).join(' ') || 'Facebook customer';
  if (profile) nameCache.set(key, name);
  return name;
}

interface MetaMessaging {
  sender?: { id?: string };
  recipient?: { id?: string };
  timestamp?: number;
  message?: { mid?: string; text?: string; is_echo?: boolean; attachments?: { type?: string; payload?: { url?: string } }[] };
}
interface MetaChange {
  field?: string;
  value?: { item?: string; verb?: string; comment_id?: string; post_id?: string; parent_id?: string; message?: string; from?: { id?: string; name?: string }; created_time?: number };
}
interface MetaWebhook {
  object?: string;
  entry?: { id?: string; time?: number; messaging?: MetaMessaging[]; changes?: MetaChange[] }[];
}

async function takeMessengerEvent(account: SocialAccount, ev: MetaMessaging): Promise<boolean> {
  const m = ev.message;
  const psid = ev.sender?.id;
  if (!m || m.is_echo || !psid || psid === account.pageId) return false; // echoes are our own replies
  const attachment = m.attachments?.[0]?.type;
  const text = (m.text ?? '').trim() || (attachment ? `[${attachment.charAt(0).toUpperCase()}${attachment.slice(1)}]` : '');
  if (!text) return false;
  const name = await messengerName(account, psid);
  const threadKey = messengerThread(account.pageId, psid);
  const at = new Date(); // received now; keeps the conversation in the order we saw it
  let saved: { id: string };
  try {
    saved = await prisma.socialMessage.create({
      data: {
        companyId: account.companyId,
        channel: 'FACEBOOK_MESSENGER',
        threadKey,
        customerName: name,
        direction: 'INBOUND',
        body: text.slice(0, 4000),
        status: 'OPEN',
        externalId: m.mid ?? `${psid}:${at.getTime()}`,
        socialAccountId: account.id,
        createdAt: at,
      },
    });
  } catch (err) {
    if (isUnique(err)) return false; // Meta sends again when unsure
    throw err;
  }
  // A voice message from the Messenger app arrives as an "audio" attachment with a short-lived download link.
  const audioUrl = m.attachments?.find((a) => a.type === 'audio')?.payload?.url;
  let said = text;
  if (audioUrl && /^https:\/\//.test(audioUrl)) {
    const download = async () => {
      const res = await fetch(audioUrl, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`Messenger audio download failed (${res.status})`);
      return Buffer.from(await res.arrayBuffer());
    };
    said = (await takeVoiceNote(account.companyId, saved.id, download, text)) ?? text;
  }
  await recordInbound({ companyId: account.companyId, channel: 'FACEBOOK_MESSENGER', threadKey, customerName: name, customerHandle: `fb:${psid}`, text: said, at });
  return true;
}

async function takeCommentChange(account: SocialAccount, ch: MetaChange): Promise<boolean> {
  const v = ch.value;
  if (ch.field !== 'feed' || v?.item !== 'comment' || v.verb !== 'add' || !v.comment_id) return false;
  const fromId = v.from?.id;
  if (!fromId || fromId === account.pageId) return false; // the page's own replies
  const text = (v.message ?? '').trim();
  if (!text) return false;
  const name = v.from?.name?.trim() || 'Facebook user';
  const post = v.post_id
    ? await prisma.socialPost.findFirst({ where: { companyId: account.companyId, externalPostId: v.post_id }, select: { id: true, productIds: true } })
    : null;
  const productId = post && Array.isArray(post.productIds) ? ((post.productIds as string[])[0] ?? null) : null;
  try {
    await prisma.socialComment.create({
      data: {
        companyId: account.companyId,
        socialPostId: post?.id ?? null,
        productId,
        platform: 'FACEBOOK',
        authorName: name,
        authorHandle: fromId,
        message: text.slice(0, 4000),
        status: 'NEW',
        externalId: v.comment_id,
        socialAccountId: account.id,
      },
    });
  } catch (err) {
    if (isUnique(err)) return false;
    throw err;
  }
  const { channel, threadKey } = commentThread('FACEBOOK', name, fromId);
  await recordInbound({ companyId: account.companyId, channel, threadKey, customerName: name, customerHandle: fromId, productId, text });
  return true;
}

/** One webhook call from Meta: messages and comments for every page in it whose inbox is on. */
export async function takeMetaWebhook(body: MetaWebhook): Promise<{ messages: number; comments: number }> {
  const out = { messages: 0, comments: 0 };
  if (body.object !== 'page') return out;
  for (const entry of body.entry ?? []) {
    if (!entry.id) continue;
    const accounts = await prisma.socialAccount.findMany({ where: { platform: 'FACEBOOK_PAGE', pageId: String(entry.id), status: 'CONNECTED', inboxEnabled: true } });
    for (const account of accounts) {
      for (const ev of entry.messaging ?? []) {
        if (await takeMessengerEvent(account, ev).catch((err) => (logger.warn({ err: (err as Error).message }, '[social-inbox] messenger event skipped'), false))) out.messages++;
      }
      for (const ch of entry.changes ?? []) {
        if (await takeCommentChange(account, ch).catch((err) => (logger.warn({ err: (err as Error).message }, '[social-inbox] comment skipped'), false))) out.comments++;
      }
    }
  }
  return out;
}

/** Asks Meta to send this page's messages and comments to the app's webhook. Returns null, or why it could not. */
export async function subscribePageToInbox(account: SocialAccount): Promise<string | null> {
  const token = tokenOf(account);
  if (!token) return 'The page token could not be read. Connect the page again.';
  await metaRequest('POST', `${account.pageId}/subscribed_apps?subscribed_fields=messages,feed`, token);
  return null;
}

// ───────────────────────── Replies go back out ─────────────────────────

async function sendTelegram(conv: SalesConversation, text: string) {
  const [, botId, chatId] = conv.threadKey.split(':');
  const accounts = await prisma.socialAccount.findMany({ where: { companyId: conv.companyId, platform: 'TELEGRAM_CHANNEL', status: 'CONNECTED' } });
  const token = accounts.map(tokenOf).find((t) => t && botIdOf(t) === botId);
  if (!token) throw new Error('The Telegram bot for this chat is no longer connected.');
  let last: { message_id?: number } | null = null;
  for (const part of splitForPlatform(text, 4096)) last = await telegramCall<{ message_id: number }>(token, 'sendMessage', { chat_id: chatId, text: part });
  return last?.message_id ? `${botId}:${chatId}:${last.message_id}` : null;
}

async function sendMessenger(conv: SalesConversation, text: string) {
  const [, pageId, psid] = conv.threadKey.split(':');
  const account = await prisma.socialAccount.findFirst({ where: { companyId: conv.companyId, platform: 'FACEBOOK_PAGE', pageId, status: 'CONNECTED' } });
  const token = account && tokenOf(account);
  if (!token) throw new Error('The Facebook Page for this chat is no longer connected.');
  let last: { message_id?: string } | null = null;
  for (const part of splitForPlatform(text, 2000)) {
    last = await metaRequest<{ message_id?: string }>('POST', `${pageId}/messages`, token, { recipient: { id: psid }, messaging_type: 'RESPONSE', message: { text: part } });
  }
  return last?.message_id ?? null;
}

async function sendCommentReply(commentId: string, text: string) {
  const comment = await prisma.socialComment.findUnique({ where: { id: commentId } });
  if (!comment?.externalId || !comment.socialAccountId) return null; // a comment typed in by hand: nothing to post to
  const account = await prisma.socialAccount.findFirst({ where: { id: comment.socialAccountId, status: 'CONNECTED' } });
  const token = account && tokenOf(account);
  if (!token) throw new Error('The Facebook Page for this comment is no longer connected.');
  const r = await metaRequest<{ id?: string }>('POST', `${comment.externalId}/comments`, token, { message: text.slice(0, 8000) });
  return r.id ?? null;
}

async function sendTelegramVoice(conv: SalesConversation, audioPath: string) {
  const [, botId, chatId] = conv.threadKey.split(':');
  const accounts = await prisma.socialAccount.findMany({ where: { companyId: conv.companyId, platform: 'TELEGRAM_CHANNEL', status: 'CONNECTED' } });
  const token = accounts.map(tokenOf).find((t) => t && botIdOf(t) === botId);
  if (!token) throw new Error('The Telegram bot for this chat is no longer connected.');
  const form = new FormData();
  form.append('chat_id', chatId);
  form.append('voice', new Blob([await telegramVoice(audioPath)], { type: 'audio/ogg' }), 'voice.ogg');
  await telegramCall(token, 'sendVoice', form, 60_000);
}

async function sendMessengerAudio(conv: SalesConversation, audioPath: string) {
  const [, pageId, psid] = conv.threadKey.split(':');
  const account = await prisma.socialAccount.findFirst({ where: { companyId: conv.companyId, platform: 'FACEBOOK_PAGE', pageId, status: 'CONNECTED' } });
  const token = account && tokenOf(account);
  const file = voiceFile(audioPath);
  if (!token) throw new Error('The Facebook Page for this chat is no longer connected.');
  if (!file) throw new Error('The voice file is missing');
  const { readFile } = await import('node:fs/promises');
  const form = new FormData();
  form.append('recipient', JSON.stringify({ id: psid }));
  form.append('messaging_type', 'RESPONSE');
  form.append('message', JSON.stringify({ attachment: { type: 'audio', payload: { is_reusable: false } } }));
  form.append('filedata', new Blob([await readFile(file)], { type: 'audio/mpeg' }), 'voice.mp3');
  const res = await fetch(`${metaBase()}/${pageId}/messages`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: form, signal: AbortSignal.timeout(60_000) });
  const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
  if (!res.ok || json.error) throw new Error(`Facebook: ${json.error?.message || `HTTP ${res.status}`}`);
}

/**
 * The voice of a reply already sent as text: attached to that message (the inbox and web chat play it) and sent as a
 * voice note on Telegram / an audio message on Messenger. A failed voice send is logged; the text already arrived.
 */
export async function deliverVoice(conv: SalesConversation, messageId: string, voice: StoredVoice) {
  await prisma.socialMessage.update({ where: { id: messageId }, data: { ...voice } });
  publishChatEvent({ type: 'message.created', companyId: conv.companyId, conversationId: conv.id, direction: 'OUTBOUND', channel: conv.channel, customerName: conv.customerName, preview: '🎤', at: new Date().toISOString() });
  try {
    if (conv.channel === 'TELEGRAM' && conv.threadKey.startsWith('tg:')) await sendTelegramVoice(conv, voice.audioPath);
    else if (conv.channel === 'FACEBOOK_MESSENGER' && conv.threadKey.startsWith('fb:')) await sendMessengerAudio(conv, voice.audioPath);
  } catch (err) {
    logger.warn({ conversationId: conv.id, err: (err as Error).message }, '[social-inbox] voice reply not delivered');
  }
}

/**
 * Sends a reply already saved in the inbox out to the customer's platform. Never throws: a failure is stored on
 * the message (or comment) as FAILED with the reason, for the seller to see and retry.
 */
export async function deliverReply(conv: SalesConversation, text: string, saved: { messageId?: string; commentId?: string }) {
  const live =
    (conv.channel === 'TELEGRAM' && conv.threadKey.startsWith('tg:')) ||
    (conv.channel === 'FACEBOOK_MESSENGER' && conv.threadKey.startsWith('fb:')) ||
    (conv.channel === 'FACEBOOK_COMMENT' && Boolean(saved.commentId));
  if (!live) return null;
  const mark = async (deliveryStatus: 'SENT' | 'FAILED', deliveryError: string | null, externalId?: string | null) => {
    if (saved.messageId) {
      await prisma.socialMessage
        .update({ where: { id: saved.messageId }, data: { deliveryStatus, deliveryError, ...(externalId ? { externalId } : {}) } })
        .catch(() => prisma.socialMessage.update({ where: { id: saved.messageId }, data: { deliveryStatus, deliveryError } }));
    } else if (saved.commentId) {
      await prisma.socialComment.update({ where: { id: saved.commentId }, data: { deliveryStatus, deliveryError } });
    }
  };
  try {
    let externalId: string | null = null;
    if (conv.channel === 'TELEGRAM') externalId = await sendTelegram(conv, text);
    else if (conv.channel === 'FACEBOOK_MESSENGER') externalId = await sendMessenger(conv, text);
    else if (saved.commentId) {
      const posted = await sendCommentReply(saved.commentId, text);
      if (posted === null) return null;
    }
    await mark('SENT', null, externalId);
    return 'SENT' as const;
  } catch (err) {
    const reason = (err as Error).message.slice(0, 300);
    logger.warn({ conversationId: conv.id, channel: conv.channel, err: reason }, '[social-inbox] reply not delivered');
    await mark('FAILED', reason).catch(() => {});
    return 'FAILED' as const;
  }
}
