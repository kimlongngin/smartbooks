import crypto from 'node:crypto';
import { thinkingOff, withoutThinking } from './ollamaText';
import { promises as fs } from 'node:fs';
import { basename, join } from 'node:path';
import type { SocialAccount, SocialPost } from '@prisma/client';
import { config } from '../config';
import { prisma, HttpError, logger } from './core';
import { decryptToken, encryptToken } from './commerceEngine';
import { publicWebUrl } from './payLinks';
import { loadAgentSettings } from './aiSalesAgent';
import { emitNotification } from './notificationsEngine';

/**
 * "Post once → every channel": one caption + media goes to a Telegram channel, a Facebook Page and TikTok.
 * Every post gets its own tracked order link (/p/:productId?src=CODE) so clicks and orders are attributed to
 * the channel that brought them. TikTok works in ASSISTED mode (the owner posts in the TikTok app) until the
 * business's TikTok developer app is approved for the Content Posting API.
 */

export const SOCIAL_PLATFORMS = ['TELEGRAM_CHANNEL', 'FACEBOOK_PAGE', 'TIKTOK'] as const;
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];

export const tgBase = () => (process.env.TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/+$/, '');
const metaBase = () => (process.env.META_GRAPH_BASE || 'https://graph.facebook.com/v20.0').replace(/\/+$/, '');
const tiktokApiBase = () => (process.env.TIKTOK_API_BASE || 'https://open.tiktokapis.com').replace(/\/+$/, '');

// ───────────────────────── Tracked links ─────────────────────────

export function newTrackingCode() {
  return crypto.randomBytes(6).toString('base64url').replace(/[-_]/g, 'x').slice(0, 8);
}

/** Order link for a post: the product page with ?src=CODE, or the owner's own link unchanged. */
export function trackedLink(post: Pick<SocialPost, 'productIds' | 'productLink' | 'trackingCode'>): string | null {
  const ids = Array.isArray(post.productIds) ? (post.productIds as string[]) : [];
  if (ids.length && post.trackingCode) return `${publicWebUrl()}/p/${ids[0]}?src=${post.trackingCode}`;
  return post.productLink || null;
}

/** Telegram/Meta reject buttons and link previews that point at a laptop; such links stay as plain text. */
export function isPublicUrl(url: string) {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return false;
    const h = u.hostname;
    return !(h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.)/.test(h) || h === '[::1]');
  } catch {
    return false;
  }
}

// ───────────────────────── Media ─────────────────────────

interface Media {
  /** Absolute public URL the platform can fetch itself, or null when we must upload the bytes. */
  url: string | null;
  bytes?: Buffer;
  mime: string;
  filename: string;
  kind: 'photo' | 'video';
}

const mimeOf = (name: string) => {
  const ext = name.split('.').pop()?.toLowerCase();
  return ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : ext === 'mp4' ? 'video/mp4' : ext === 'mov' ? 'video/quicktime' : ext === 'webm' ? 'video/webm' : 'image/jpeg';
};

/** Resolves a media URL stored in AutoBooks (uploads, AI Video Flow outputs) to bytes; public URLs pass through. */
export async function resolveMedia(companyId: string, rawUrl: string, kind: 'photo' | 'video'): Promise<Media> {
  const url = rawUrl.trim();
  const commerce = url.match(/\/public\/commerce\/media\/([^/?#]+)\/([^/?#]+)$/);
  if (commerce) {
    const [, cId, file] = commerce;
    if (cId !== companyId) throw new HttpError(403, 'That image belongs to another company');
    const name = basename(decodeURIComponent(file));
    const bytes = await fs.readFile(join(config.uploadDir, 'commerce-media', companyId, name)).catch(() => null);
    if (!bytes) throw new HttpError(422, `Image not found: ${name}`);
    return { url: null, bytes, mime: mimeOf(name), filename: name, kind };
  }
  const videoFlow = url.match(/\/sales\/video-flow\/media\/([^/?#]+)\/([^/?#]+)$/);
  if (videoFlow) {
    const { loadMediaBytes } = await import('./aiVideoFlowService');
    const m = await loadMediaBytes(companyId, url);
    return { url: null, bytes: m.buffer, mime: m.mimeType, filename: basename(decodeURIComponent(videoFlow[2])), kind };
  }
  if (/^https?:\/\//i.test(url) && isPublicUrl(url)) return { url, mime: mimeOf(url.split('?')[0]), filename: basename(url.split('?')[0]) || 'media', kind };
  throw new HttpError(422, `This media can't be sent to social networks: ${url.slice(0, 80)}`);
}

const blobOf = (m: Media) => new Blob([new Uint8Array(m.bytes!)], { type: m.mime });

// ───────────────────────── Telegram ─────────────────────────

interface TgResult<T> {
  ok: boolean;
  result?: T;
  description?: string;
  error_code?: number;
}

export async function telegramCall<T = unknown>(token: string, method: string, payload: Record<string, unknown> | FormData, timeoutMs = 30_000): Promise<T> {
  const isForm = payload instanceof FormData;
  let res: Response;
  try {
    res = await fetch(`${tgBase()}/bot${token}/${method}`, {
      method: 'POST',
      headers: isForm ? undefined : { 'content-type': 'application/json' },
      body: isForm ? payload : JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new HttpError(502, `Telegram is not reachable: ${e instanceof Error ? e.message : String(e)}`);
  }
  const body = (await res.json().catch(() => ({}))) as TgResult<T>;
  if (!res.ok || !body.ok) throw new HttpError(502, `Telegram: ${body.description || `HTTP ${res.status}`}`);
  return body.result as T;
}

/** Checks the bot token and that the bot can post in the channel/group. Returns what to store. */
export async function verifyTelegramChannel(botToken: string, chatRef: string) {
  const me = await telegramCall<{ id: number; username: string; first_name: string }>(botToken, 'getMe', {});
  const chatId = /^-?\d+$/.test(chatRef) ? chatRef : chatRef.startsWith('@') ? chatRef : `@${chatRef.replace(/^https?:\/\/t\.me\//i, '')}`;
  let chat: { id: number; title?: string; username?: string; type: string };
  try {
    chat = await telegramCall(botToken, 'getChat', { chat_id: chatId });
  } catch {
    throw new HttpError(422, `The bot @${me.username} can't see ${chatRef}. Add the bot to the channel as an administrator first.`);
  }
  const member = await telegramCall<{ status: string; can_post_messages?: boolean }>(botToken, 'getChatMember', { chat_id: chat.id, user_id: me.id }).catch(() => null);
  const isAdmin = member && (member.status === 'administrator' || member.status === 'creator');
  if (chat.type === 'channel' && (!isAdmin || member?.can_post_messages === false)) {
    throw new HttpError(422, `@${me.username} is in ${chat.title ?? chatRef} but can't post. Make it an administrator with "Post messages".`);
  }
  if (!member || member.status === 'left' || member.status === 'kicked') {
    throw new HttpError(422, `@${me.username} is not a member of ${chat.title ?? chatRef}. Add it first.`);
  }
  return {
    pageId: chat.username ? `@${chat.username}` : String(chat.id),
    pageName: chat.title || chat.username || String(chat.id),
    botUsername: me.username,
    chatType: chat.type,
  };
}

function telegramPostUrl(pageId: string, messageId: number) {
  if (pageId.startsWith('@')) return `https://t.me/${pageId.slice(1)}/${messageId}`;
  if (pageId.startsWith('-100')) return `https://t.me/c/${pageId.slice(4)}/${messageId}`;
  return null;
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function publishTelegram(account: SocialAccount, post: SocialPost, link: string | null, media: Media[]) {
  const token = decryptToken(account.accessTokenEncrypted);
  const chat_id = account.pageId;
  const buttonOk = Boolean(link && isPublicUrl(link));
  const text = escapeHtml(post.caption) + (link ? `\n\n🛒 <b>Order:</b> ${escapeHtml(link)}` : '');
  const markup = buttonOk ? { inline_keyboard: [[{ text: '🛒 Order now / កម្មង់ឥឡូវ', url: link! }]] } : undefined;
  const CAPTION_MAX = 1024;

  const sendText = (withButton: boolean) =>
    telegramCall<{ message_id: number }>(token, 'sendMessage', {
      chat_id,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: !buttonOk,
      ...(withButton && markup ? { reply_markup: markup } : {}),
    });

  const sendOne = async (m: Media, caption: string | null, withButton: boolean) => {
    const method = m.kind === 'video' ? 'sendVideo' : 'sendPhoto';
    const field = m.kind === 'video' ? 'video' : 'photo';
    if (m.url) {
      return telegramCall<{ message_id: number }>(token, method, {
        chat_id,
        [field]: m.url,
        ...(caption ? { caption, parse_mode: 'HTML' } : {}),
        ...(withButton && markup ? { reply_markup: markup } : {}),
        ...(m.kind === 'video' ? { supports_streaming: true } : {}),
      }, 120_000);
    }
    const fd = new FormData();
    fd.set('chat_id', chat_id);
    fd.set(field, blobOf(m), m.filename);
    if (caption) {
      fd.set('caption', caption);
      fd.set('parse_mode', 'HTML');
    }
    if (withButton && markup) fd.set('reply_markup', JSON.stringify(markup));
    if (m.kind === 'video') fd.set('supports_streaming', 'true');
    return telegramCall<{ message_id: number }>(token, method, fd, 120_000);
  };

  const run = async (withButton: boolean): Promise<number> => {
    if (!media.length) return (await sendText(withButton)).message_id;
    if (media.length === 1) {
      if (text.length <= CAPTION_MAX) return (await sendOne(media[0], text, withButton)).message_id;
      const first = await sendOne(media[0], null, false);
      await sendText(withButton);
      return first.message_id;
    }
    // Album: Telegram allows no button on albums, so the order link rides in the caption (or a follow-up message).
    const fd = new FormData();
    fd.set('chat_id', chat_id);
    const items = media.slice(0, 10).map((m, i) => {
      const ref = m.url ?? `attach://file${i}`;
      if (!m.url) fd.set(`file${i}`, blobOf(m), m.filename);
      return { type: m.kind, media: ref, ...(i === 0 && text.length <= CAPTION_MAX ? { caption: text, parse_mode: 'HTML' } : {}) };
    });
    fd.set('media', JSON.stringify(items));
    const msgs = await telegramCall<{ message_id: number }[]>(token, 'sendMediaGroup', fd, 180_000);
    if (text.length > CAPTION_MAX || buttonOk) await sendText(withButton);
    return msgs[0].message_id;
  };

  let messageId: number;
  try {
    messageId = await run(true);
  } catch (e) {
    if (markup && e instanceof HttpError && /BUTTON_URL_INVALID|button/i.test(e.message)) messageId = await run(false);
    else throw e;
  }
  return { externalPostId: String(messageId), externalPostUrl: telegramPostUrl(account.pageId, messageId) };
}

// ───────────────────────── Facebook Page ─────────────────────────

async function graph<T>(path: string, body: URLSearchParams | FormData, timeoutMs = 60_000): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${metaBase()}/${path}`, { method: 'POST', body, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw new HttpError(502, `Facebook is not reachable: ${e instanceof Error ? e.message : String(e)}`);
  }
  const json = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!res.ok || json.error) throw new HttpError(502, `Facebook: ${json.error?.message || res.statusText}`);
  return json;
}

async function publishFacebook(account: SocialAccount, post: SocialPost, link: string | null, media: Media[]) {
  const token = decryptToken(account.accessTokenEncrypted);
  const page = encodeURIComponent(account.pageId);
  const message = link ? `${post.caption}\n\n🛒 Order: ${link}` : post.caption;
  const form = (m: Media, extra: Record<string, string>) => {
    const fd = new FormData();
    fd.set('access_token', token);
    for (const [k, v] of Object.entries(extra)) fd.set(k, v);
    if (m.url) fd.set(m.kind === 'video' ? 'file_url' : 'url', m.url);
    else fd.set('source', blobOf(m), m.filename);
    return fd;
  };
  const urlOf = (id: string) => (id ? `https://www.facebook.com/${id}` : null);

  const video = media.find((m) => m.kind === 'video');
  if (video) {
    const r = await graph<{ id: string }>(`${page}/videos`, form(video, { description: message }), 300_000);
    return { externalPostId: r.id, externalPostUrl: urlOf(r.id) };
  }
  if (media.length === 1) {
    const r = await graph<{ id: string; post_id?: string }>(`${page}/photos`, form(media[0], { caption: message }), 120_000);
    const id = r.post_id || r.id;
    return { externalPostId: id, externalPostUrl: urlOf(id) };
  }
  const body = new URLSearchParams({ access_token: token, message });
  if (media.length > 1) {
    // Several photos → upload unpublished, then one feed post that attaches them all.
    const ids: string[] = [];
    for (const m of media.slice(0, 10)) ids.push((await graph<{ id: string }>(`${page}/photos`, form(m, { published: 'false' }), 120_000)).id);
    ids.forEach((id, i) => body.set(`attached_media[${i}]`, JSON.stringify({ media_fbid: id })));
  } else if (link && isPublicUrl(link)) {
    body.set('link', link);
  }
  const r = await graph<{ id: string }>(`${page}/feed`, body);
  return { externalPostId: r.id, externalPostUrl: urlOf(r.id) };
}

// ───────────────────────── TikTok ─────────────────────────

export function tiktokConfig() {
  const clientKey = process.env.TIKTOK_CLIENT_KEY || '';
  const clientSecret = process.env.TIKTOK_CLIENT_SECRET || '';
  const redirectUri = process.env.TIKTOK_REDIRECT_URI || '';
  return { configured: Boolean(clientKey && clientSecret && redirectUri), clientKey, clientSecret, redirectUri };
}

const stateSecret = () => crypto.createHash('sha256').update(`tiktok-oauth:${process.env.SESSION_SECRET || 'nexora-dev'}`).digest();

/** Signed OAuth state so the callback knows which workspace/user started the connection (valid 15 minutes). */
export function tiktokOAuthState(companyId: string, userId: string) {
  const payload = `${companyId}.${userId}.${Date.now()}`;
  const sig = crypto.createHmac('sha256', stateSecret()).update(payload).digest('base64url');
  return `${Buffer.from(payload).toString('base64url')}.${sig}`;
}

export function readTiktokOAuthState(state: string) {
  const [p, sig] = state.split('.');
  if (!p || !sig) return null;
  const payload = Buffer.from(p, 'base64url').toString();
  const expect = crypto.createHmac('sha256', stateSecret()).update(payload).digest('base64url');
  if (expect.length !== sig.length || !crypto.timingSafeEqual(Buffer.from(expect), Buffer.from(sig))) return null;
  const [companyId, userId, ts] = payload.split('.');
  if (!companyId || !userId || Date.now() - Number(ts) > 15 * 60_000) return null;
  return { companyId, userId };
}

export function tiktokAuthorizeUrl(state: string) {
  const cfg = tiktokConfig();
  if (!cfg.configured) return null;
  const q = new URLSearchParams({ client_key: cfg.clientKey, response_type: 'code', scope: 'user.info.basic,video.publish', redirect_uri: cfg.redirectUri, state });
  return `https://www.tiktok.com/v2/auth/authorize/?${q.toString()}`;
}

interface TiktokToken {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  open_id: string;
  error?: string;
  error_description?: string;
}

async function tiktokToken(params: Record<string, string>): Promise<TiktokToken> {
  const cfg = tiktokConfig();
  const res = await fetch(`${tiktokApiBase()}/v2/oauth/token/`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_key: cfg.clientKey, client_secret: cfg.clientSecret, ...params }),
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await res.json().catch(() => ({}))) as TiktokToken;
  if (!res.ok || json.error || !json.access_token) throw new HttpError(502, `TikTok: ${json.error_description || json.error || res.statusText}`);
  return json;
}

export async function exchangeTiktokCode(code: string) {
  const t = await tiktokToken({ code, grant_type: 'authorization_code', redirect_uri: tiktokConfig().redirectUri });
  const info = await tiktokJson<{ data?: { user?: { display_name?: string; open_id?: string } } }>(t.access_token, '/v2/user/info/?fields=open_id,display_name', null, 'GET');
  return { token: t, displayName: info.data?.user?.display_name || 'TikTok account' };
}

async function tiktokJson<T>(accessToken: string, path: string, body: unknown, method: 'POST' | 'GET' = 'POST'): Promise<T> {
  const res = await fetch(`${tiktokApiBase()}${path}`, {
    method,
    headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json; charset=UTF-8' },
    body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  const json = (await res.json().catch(() => ({}))) as T & { error?: { code?: string; message?: string } };
  if (!res.ok || (json.error && json.error.code && json.error.code !== 'ok')) throw new HttpError(502, `TikTok: ${json.error?.message || json.error?.code || res.statusText}`);
  return json;
}

/** Fresh access token for an API-mode TikTok account (TikTok access tokens live 24h; refresh tokens a year). */
async function tiktokAccessToken(account: SocialAccount) {
  if (account.tokenExpiresAt && account.tokenExpiresAt.getTime() > Date.now() + 5 * 60_000) return decryptToken(account.accessTokenEncrypted);
  if (!account.refreshTokenEncrypted) throw new HttpError(401, 'TikTok connection expired — connect TikTok again.');
  const t = await tiktokToken({ grant_type: 'refresh_token', refresh_token: decryptToken(account.refreshTokenEncrypted) });
  await prisma.socialAccount.update({
    where: { id: account.id },
    data: { accessTokenEncrypted: encryptToken(t.access_token), refreshTokenEncrypted: encryptToken(t.refresh_token), tokenExpiresAt: new Date(Date.now() + t.expires_in * 1000), status: 'CONNECTED' },
  });
  return t.access_token;
}

/** Uploads a video with TikTok's Content Posting API (Direct Post). The post goes to PROCESSING; the scheduler polls it. */
async function publishTiktokApi(account: SocialAccount, post: SocialPost, link: string | null, video: Media) {
  const token = await tiktokAccessToken(account);
  const creator = await tiktokJson<{ data?: { privacy_level_options?: string[] } }>(token, '/v2/post/publish/creator_info/query/', {});
  const options = creator.data?.privacy_level_options ?? ['SELF_ONLY'];
  // Apps TikTok has not audited yet may only post privately; TikTok enforces that on its side too.
  const privacy = options.includes('PUBLIC_TO_EVERYONE') ? 'PUBLIC_TO_EVERYONE' : options[0];
  const title = (link ? `${post.caption}\n\n🛒 ${link}` : post.caption).slice(0, 2200);
  let source: Record<string, unknown>;
  let bytes: Buffer | null = null;
  if (video.url) source = { source: 'PULL_FROM_URL', video_url: video.url };
  else {
    bytes = video.bytes!;
    const size = bytes.length;
    const MB = 1024 * 1024;
    const chunk = size <= 64 * MB ? size : 10 * MB;
    source = { source: 'FILE_UPLOAD', video_size: size, chunk_size: chunk, total_chunk_count: size <= 64 * MB ? 1 : Math.floor(size / chunk) };
  }
  const init = await tiktokJson<{ data?: { publish_id?: string; upload_url?: string } }>(token, '/v2/post/publish/video/init/', {
    post_info: { title, privacy_level: privacy, disable_comment: false, disable_duet: false, disable_stitch: false },
    source_info: source,
  });
  const publishId = init.data?.publish_id;
  if (!publishId) throw new HttpError(502, 'TikTok did not return a publish id');
  if (bytes && init.data?.upload_url) {
    const total = bytes.length;
    const chunkSize = Number(source.chunk_size);
    const count = Number(source.total_chunk_count);
    for (let i = 0; i < count; i++) {
      const start = i * chunkSize;
      const end = i === count - 1 ? total - 1 : start + chunkSize - 1; // the last chunk takes the remainder
      const res = await fetch(init.data.upload_url, {
        method: 'PUT',
        headers: { 'content-type': video.mime || 'video/mp4', 'content-range': `bytes ${start}-${end}/${total}` },
        body: new Uint8Array(bytes.subarray(start, end + 1)),
        signal: AbortSignal.timeout(300_000),
      });
      if (!res.ok) throw new HttpError(502, `TikTok upload failed (${res.status})`);
    }
  }
  return { publishId, privacy };
}

/** Polls TikTok for posts still processing. */
async function pollTiktok(post: SocialPost & { socialAccount: SocialAccount }) {
  const token = await tiktokAccessToken(post.socialAccount);
  const r = await tiktokJson<{ data?: { status?: string; fail_reason?: string; publicaly_available_post_id?: (string | number)[] } }>(token, '/v2/post/publish/status/fetch/', {
    publish_id: post.externalPublishId,
  });
  const status = r.data?.status;
  if (status === 'PUBLISH_COMPLETE') {
    const id = r.data?.publicaly_available_post_id?.[0];
    return prisma.socialPost.update({
      where: { id: post.id },
      data: { status: 'PUBLISHED', publishedAt: new Date(), externalPostId: id ? String(id) : post.externalPublishId, externalPostUrl: id ? `https://www.tiktok.com/video/${id}` : null, errorLog: null },
    });
  }
  if (status === 'FAILED') return prisma.socialPost.update({ where: { id: post.id }, data: { status: 'FAILED', errorLog: `TikTok: ${r.data?.fail_reason || 'failed'}` } });
  return post;
}

// ───────────────────────── Publish one post ─────────────────────────

/** Publishes one post to its channel and stores the outcome (PUBLISHED / READY_TO_POST / PROCESSING / FAILED). Never throws. */
export async function publishSocialPost(postId: string) {
  const post = await prisma.socialPost.findUniqueOrThrow({ where: { id: postId }, include: { socialAccount: true } });
  const account = post.socialAccount;
  const link = trackedLink(post);
  const images = Array.isArray(post.imageUrls) ? (post.imageUrls as string[]).filter(Boolean) : [];
  try {
    if (account.status !== 'CONNECTED') throw new HttpError(409, `${account.pageName} is not connected`);
    if (account.platform === 'TIKTOK') {
      if (account.publishMode === 'API' && post.videoUrl && tiktokConfig().configured) {
        const video = await resolveMedia(post.companyId, post.videoUrl, 'video');
        const r = await publishTiktokApi(account, post, link, video);
        return await prisma.socialPost.update({
          where: { id: post.id },
          data: { status: 'PROCESSING', externalPublishId: r.publishId, errorLog: r.privacy === 'SELF_ONLY' ? 'Posted as private (TikTok has not approved the app for public posts yet).' : null },
        });
      }
      // Assisted: the owner downloads the media, copies the caption and posts in the TikTok app, then marks it posted.
      return await prisma.socialPost.update({ where: { id: post.id }, data: { status: 'READY_TO_POST', errorLog: null } });
    }
    const media: Media[] = [];
    if (post.videoUrl) media.push(await resolveMedia(post.companyId, post.videoUrl, 'video'));
    else for (const u of images.slice(0, 10)) media.push(await resolveMedia(post.companyId, u, 'photo'));
    const r = account.platform === 'TELEGRAM_CHANNEL' ? await publishTelegram(account, post, link, media) : await publishFacebook(account, post, link, media);
    return await prisma.socialPost.update({
      where: { id: post.id },
      data: { status: 'PUBLISHED', publishedAt: new Date(), externalPostId: r.externalPostId, externalPostUrl: r.externalPostUrl, errorLog: null },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.warn({ postId, platform: account.platform, err: msg }, 'social publish failed');
    return prisma.socialPost.update({ where: { id: post.id }, data: { status: 'FAILED', errorLog: msg.slice(0, 1000) } });
  }
}

// ───────────────────────── Scheduler ─────────────────────────

/** Publishes due scheduled posts and checks TikTok uploads still processing. Safe to run from several processes. */
export async function runSocialSchedulerTick(now = new Date()) {
  const due = await prisma.socialPost.findMany({ where: { status: 'SCHEDULED', scheduledAt: { lte: now } }, select: { id: true }, take: 25, orderBy: { scheduledAt: 'asc' } });
  let published = 0;
  let failed = 0;
  for (const { id } of due) {
    const claimed = await prisma.socialPost.updateMany({ where: { id, status: 'SCHEDULED' }, data: { status: 'PUBLISHING' } });
    if (!claimed.count) continue;
    const p = await publishSocialPost(id);
    if (p.status === 'FAILED') {
      failed++;
      await notifyPostFailed(p).catch(() => null);
    } else published++;
  }
  const processing = await prisma.socialPost.findMany({ where: { status: 'PROCESSING', externalPublishId: { not: null } }, include: { socialAccount: true }, take: 25 });
  for (const p of processing) await pollTiktok(p).catch((e) => logger.warn({ postId: p.id, err: String(e) }, 'tiktok status poll failed'));
  return { published, failed, polled: processing.length };
}

async function notifyPostFailed(p: SocialPost) {
  await emitNotification({
    companyId: p.companyId,
    userId: p.createdById ?? null,
    category: 'SYSTEM',
    title: 'A scheduled social post failed',
    titleKm: 'ការបង្ហោះតាមកាលវិភាគបរាជ័យ',
    body: (p.errorLog ?? '').slice(0, 200),
    bodyKm: (p.errorLog ?? '').slice(0, 200),
    link: '/app/social',
    entityType: 'social_post',
    entityId: p.id,
  });
}

let timer: NodeJS.Timeout | null = null;
export function startSocialScheduler() {
  if (timer || process.env.NODE_ENV === 'test' || process.env.SOCIAL_SCHEDULER === 'off') return;
  timer = setInterval(() => void runSocialSchedulerTick().catch((e) => logger.warn({ err: String(e) }, 'social scheduler tick failed')), 60_000);
  timer.unref();
}
export function stopSocialScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
}

// ───────────────────────── AI captions ─────────────────────────

interface CaptionProduct {
  name: string;
  nameKm: string | null;
  price: number;
  discount: number;
  currency: string;
  description: string | null;
}

const money = (n: number, c: string) => (c === 'KHR' ? `${Math.round(n).toLocaleString('en-US')}៛` : `$${n.toFixed(2)}`);

/** Deterministic captions (used when the AI model is offline, and as the model's starting point). */
export function templateCaptions(products: CaptionProduct[], lang: 'km' | 'en' | 'both', brand: string) {
  const lines = products.map((p) => {
    const price = p.price - p.discount;
    const was = p.discount > 0 ? ` (${lang === 'en' ? 'was' : 'ធម្មតា'} ${money(p.price, p.currency)})` : '';
    const name = lang === 'km' ? p.nameKm || p.name : lang === 'both' && p.nameKm ? `${p.nameKm} | ${p.name}` : p.name;
    return `✅ ${name} — ${money(price, p.currency)}${was}`;
  });
  const km = '🔥 មានលក់ហើយ! ទំនិញថ្មីពី ' + brand;
  const en = `🔥 New from ${brand}!`;
  const ctaKm = '📩 កម្មង់ភ្លាមៗ តាមតំណខាងក្រោម ឬ ឆាតមកយើង។ ដឹកជញ្ជូនទូទាំងប្រទេស 🚚';
  const ctaEn = '📩 Order with the link below or message us. Nationwide delivery 🚚';
  const head = lang === 'km' ? km : lang === 'en' ? en : `${km}\n${en}`;
  const cta = lang === 'km' ? ctaKm : lang === 'en' ? ctaEn : `${ctaKm}\n${ctaEn}`;
  const tags = ['#Cambodia', '#PhnomPenh', '#OnlineShop', ...products.slice(0, 2).map((p) => `#${p.name.replace(/[^A-Za-z0-9]/g, '')}`)].filter((t) => t.length > 2);
  const body = `${head}\n\n${lines.join('\n')}\n\n${cta}`;
  return {
    TELEGRAM_CHANNEL: body,
    FACEBOOK_PAGE: `${body}\n\n${tags.join(' ')}`,
    TIKTOK: `${head}\n${lines.slice(0, 3).join('\n')}\n🛒 ${lang === 'en' ? 'Link in bio' : 'តំណក្នុង Bio'}\n${[...tags, '#fyp', '#TikTokShop'].join(' ')}`.slice(0, 2000),
  } as Record<SocialPlatform, string>;
}

const PLATFORM_STYLE: Record<SocialPlatform, string> = {
  TELEGRAM_CHANNEL: 'Telegram channel post: clear list with emoji bullets, prices, call to order. No hashtags. Max 900 characters.',
  FACEBOOK_PAGE: 'Facebook Page post: friendly hook line, benefits, prices, call to order, 3-5 hashtags at the end. Max 1200 characters.',
  TIKTOK: 'TikTok video caption: very short catchy hook, 1-2 lines, price, "link in bio", 4-6 hashtags including #fyp. Max 300 characters.',
};

/** Writes a caption per platform with the company's AI model (Ollama); falls back to templates when it's offline. */
export async function generateCaptions(params: { companyId: string; productIds: string[]; lang: 'km' | 'en' | 'both'; platforms: SocialPlatform[]; note?: string }) {
  const [products, company, branding] = await Promise.all([
    prisma.product.findMany({ where: { companyId: params.companyId, id: { in: params.productIds } }, select: { name: true, nameKm: true, sellingPrice: true, discountAmount: true, currency: true, description: true } }),
    prisma.company.findUniqueOrThrow({ where: { id: params.companyId }, select: { name: true, displayName: true } }),
    prisma.salesStoreBranding.findUnique({ where: { companyId: params.companyId }, select: { brandName: true } }),
  ]);
  if (!products.length) throw new HttpError(422, 'Pick at least one product');
  const brand = branding?.brandName || company.displayName || company.name;
  const list: CaptionProduct[] = products.map((p) => ({ name: p.name, nameKm: p.nameKm, price: p.sellingPrice, discount: p.discountAmount, currency: p.currency, description: p.description }));
  const fallback = templateCaptions(list, params.lang, brand);
  const out: Partial<Record<SocialPlatform, string>> = {};
  let source: 'AI' | 'TEMPLATE' = 'AI';
  const settings = await loadAgentSettings(params.companyId).catch(() => null);
  const model = settings?.model || config.aiAgent.model;
  const facts = list
    .map((p) => `- ${p.name}${p.nameKm ? ` (${p.nameKm})` : ''}: ${money(p.price - p.discount, p.currency)}${p.discount > 0 ? `, normal price ${money(p.price, p.currency)}` : ''}${p.description ? `. ${p.description.slice(0, 200)}` : ''}`)
    .join('\n');
  const language = params.lang === 'km' ? 'Khmer only' : params.lang === 'en' ? 'English only' : 'Khmer first, then English';
  for (const platform of params.platforms) {
    if (source === 'TEMPLATE') {
      out[platform] = fallback[platform];
      continue;
    }
    try {
      const res = await fetch(`${config.aiAgent.ollamaUrl}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: AbortSignal.timeout(60_000),
        body: JSON.stringify({
          model,
          stream: false,
          ...thinkingOff(model),
          options: { temperature: 0.7, num_predict: 400 },
          messages: [
            {
              role: 'system',
              content: `You write social media sales posts for "${brand}", a shop in Cambodia. ${PLATFORM_STYLE[platform]} Write in ${language}. Use ONLY the products and prices given — never invent prices, discounts, stock or delivery promises. Do not include any URL (the order link is added automatically). Output only the post text.`,
            },
            { role: 'user', content: `Products:\n${facts}${params.note ? `\nOwner's note: ${params.note.slice(0, 300)}` : ''}` },
          ],
        }),
      });
      if (!res.ok) throw new Error(`model ${res.status}`);
      const data = (await res.json()) as { message?: { content?: string } };
      const text = withoutThinking(data.message?.content ?? '').replace(/https?:\/\/\S+/g, '').trim();
      if (text.length < 10) throw new Error('empty');
      out[platform] = text.slice(0, platform === 'TIKTOK' ? 2000 : 3500);
    } catch {
      source = 'TEMPLATE';
      out[platform] = fallback[platform];
    }
  }
  return { captions: out, source, model };
}

// ───────────────────────── Performance ─────────────────────────

/** Clicks, orders and revenue per channel and per post — "which channel sells?". */
export async function socialPerformance(companyId: string, since?: Date) {
  const posts = await prisma.socialPost.findMany({
    where: { companyId, ...(since ? { createdAt: { gte: since } } : {}) },
    select: {
      id: true,
      caption: true,
      status: true,
      clicks: true,
      campaignId: true,
      campaignName: true,
      createdAt: true,
      publishedAt: true,
      externalPostUrl: true,
      socialAccount: { select: { platform: true, pageName: true } },
      orders: { where: { status: { notIn: ['CANCELLED', 'REFUNDED'] } }, select: { grandTotal: true, paidAmount: true } },
    },
    orderBy: { createdAt: 'desc' },
  });
  const byPlatform: Record<string, { platform: string; posts: number; published: number; clicks: number; orders: number; revenue: number; collected: number }> = {};
  const rows = posts.map((p) => {
    const platform = p.socialAccount.platform;
    const orders = p.orders.length;
    const revenue = p.orders.reduce((s, o) => s + o.grandTotal, 0);
    const collected = p.orders.reduce((s, o) => s + o.paidAmount, 0);
    const b = (byPlatform[platform] ??= { platform, posts: 0, published: 0, clicks: 0, orders: 0, revenue: 0, collected: 0 });
    b.posts++;
    if (p.status === 'PUBLISHED') b.published++;
    b.clicks += p.clicks;
    b.orders += orders;
    b.revenue += revenue;
    b.collected += collected;
    return {
      id: p.id,
      platform,
      pageName: p.socialAccount.pageName,
      caption: p.caption.slice(0, 120),
      status: p.status,
      campaignId: p.campaignId,
      campaignName: p.campaignName,
      createdAt: p.createdAt,
      externalPostUrl: p.externalPostUrl,
      clicks: p.clicks,
      orders,
      revenue: Number(revenue.toFixed(2)),
      conversionPct: p.clicks ? Number(((orders / p.clicks) * 100).toFixed(1)) : null,
    };
  });
  const channels = Object.values(byPlatform)
    .map((b) => ({ ...b, revenue: Number(b.revenue.toFixed(2)), collected: Number(b.collected.toFixed(2)), conversionPct: b.clicks ? Number(((b.orders / b.clicks) * 100).toFixed(1)) : null }))
    .sort((a, b) => b.revenue - a.revenue || b.orders - a.orders);
  return { channels, posts: rows.slice(0, 100), best: channels[0]?.orders ? channels[0].platform : null };
}
