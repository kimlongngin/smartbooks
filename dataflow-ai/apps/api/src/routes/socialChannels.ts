import { randomUUID } from 'node:crypto';
import { assertSocialAccountSlot } from '../lib/planLimits';
import { Router } from 'express';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma, ah, parse, HttpError, audit, notFound } from '../lib/core';
import { resolveActiveCompany, assertCompanyRole } from '../middleware/company';
import { withQuota } from '../lib/subscriptions';
import { encryptToken, getMetaOAuthConfig, buildMetaOAuthUrl } from '../lib/commerceEngine';
import { publicWebUrl } from '../lib/payLinks';
import { prepareTelegramInbox, subscribePageToInbox } from '../lib/socialInbox';
import {
  exchangeTiktokCode,
  generateCaptions,
  newTrackingCode,
  publishSocialPost,
  readTiktokOAuthState,
  socialPerformance,
  tiktokAuthorizeUrl,
  tiktokConfig,
  tiktokOAuthState,
  trackedLink,
  verifyTelegramChannel,
  SOCIAL_PLATFORMS,
} from '../lib/socialPublisher';

/** Post once → Telegram channel, Facebook Page and TikTok. Mounted under /commerce (sales_commerce module). */
export const socialChannelsRouter = Router();

const accountSelect = {
  id: true,
  platform: true,
  pageId: true,
  pageName: true,
  publishMode: true,
  status: true,
  tokenExpiresAt: true,
  connectedByName: true,
  inboxEnabled: true,
  inboxCheckedAt: true,
  inboxError: true,
  createdAt: true,
} as const;

const postInclude = { socialAccount: { select: { id: true, platform: true, pageName: true, pageId: true, publishMode: true } } } as const;

function withLink<T extends { productIds: Prisma.JsonValue; productLink: string | null; trackingCode: string | null }>(p: T) {
  return { ...p, orderLink: trackedLink(p) };
}

socialChannelsRouter.get(
  '/social/channels',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const items = await prisma.socialAccount.findMany({
      where: { companyId: company!.id, status: { not: 'DISCONNECTED' }, platform: { in: [...SOCIAL_PLATFORMS] } },
      orderBy: [{ platform: 'asc' }, { createdAt: 'desc' }],
      select: accountSelect,
    });
    res.json({
      items,
      facebook: {
        oauthConfigured: getMetaOAuthConfig().configured,
        oauthUrl: buildMetaOAuthUrl(company!.id),
        // Messenger and comments need Meta to reach this server: a public HTTPS address and these two settings.
        inbox: { webhookPath: '/api/v1/public/meta/webhook', configured: Boolean(process.env.META_APP_SECRET && process.env.META_VERIFY_TOKEN) },
      },
      tiktok: { apiConfigured: tiktokConfig().configured },
    });
  }),
);

/** Connect a Telegram channel or group: the owner makes a bot with @BotFather and adds it as admin. */
socialChannelsRouter.post(
  '/social/channels/telegram',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const body = parse(
      z.object({
        botToken: z.string().trim().regex(/^\d{5,}:[A-Za-z0-9_-]{30,}$/, 'That does not look like a bot token from @BotFather (123456:ABC…)'),
        chat: z.string().trim().min(2).max(120),
      }),
      req.body,
    );
    const info = await verifyTelegramChannel(body.botToken, body.chat);
    await assertSocialAccountSlot(company!.id, 'TELEGRAM_CHANNEL', info.pageId);
    const account = await prisma.socialAccount.upsert({
      where: { companyId_platform_pageId: { companyId: company!.id, platform: 'TELEGRAM_CHANNEL', pageId: info.pageId } },
      create: {
        companyId: company!.id,
        platform: 'TELEGRAM_CHANNEL',
        pageId: info.pageId,
        pageName: info.pageName,
        accessTokenEncrypted: encryptToken(body.botToken),
        scopes: [`bot:@${info.botUsername}`, info.chatType],
        publishMode: 'API',
        status: 'CONNECTED',
        connectedById: req.user!.id,
        connectedByName: req.user!.name,
      },
      update: { pageName: info.pageName, accessTokenEncrypted: encryptToken(body.botToken), scopes: [`bot:@${info.botUsername}`, info.chatType], status: 'CONNECTED' },
      select: accountSelect,
    });
    await audit(req, 'commerce.social_connect', 'social_account', account.id, { companyId: company!.id, platform: 'TELEGRAM_CHANNEL', pageId: account.pageId });
    res.status(201).json({ account, bot: `@${info.botUsername}` });
  }),
);

/**
 * Customers' messages into the Sales Inbox, and replies back out: Telegram (people who write to the bot) and
 * Facebook (Messenger and Page comments). TikTok has no API for comments, so it cannot be turned on.
 */
socialChannelsRouter.patch(
  '/social/channels/:id/inbox',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const { enabled } = parse(z.object({ enabled: z.boolean() }), req.body);
    const account = await prisma.socialAccount.findFirst({ where: { id: req.params.id, companyId: company!.id, status: { not: 'DISCONNECTED' } } });
    if (!account) throw notFound('Channel');
    if (account.platform === 'TIKTOK') throw new HttpError(409, 'TikTok does not let other apps read or answer comments, so TikTok stays assisted.');
    let warning: string | null = null;
    if (enabled && account.platform === 'TELEGRAM_CHANNEL') {
      await prepareTelegramInbox(account).catch((err) => {
        throw new HttpError(502, `Could not turn on the bot's inbox: ${(err as Error).message}`);
      });
    }
    if (enabled && account.platform === 'FACEBOOK_PAGE') {
      warning = await subscribePageToInbox(account).catch((err) => (err as Error).message);
      if (!process.env.META_APP_SECRET || !process.env.META_VERIFY_TOKEN) {
        warning = 'Facebook messages need META_APP_SECRET and META_VERIFY_TOKEN on the server, and the webhook set in the Meta app.';
      }
    }
    const updated = await prisma.socialAccount.update({
      where: { id: account.id },
      data: { inboxEnabled: enabled, inboxError: enabled ? warning : null },
      select: accountSelect,
    });
    await audit(req, 'commerce.social_inbox', 'social_account', account.id, { companyId: company!.id, platform: account.platform, enabled });
    res.json({ account: updated, warning });
  }),
);

/** TikTok in assisted mode: AutoBooks prepares everything; the owner posts in the TikTok app. */
socialChannelsRouter.post(
  '/social/channels/tiktok',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const { username } = parse(z.object({ username: z.string().trim().min(2).max(60) }), req.body);
    const handle = `@${username.replace(/^https?:\/\/(www\.)?tiktok\.com\//i, '').replace(/^@/, '').replace(/[/?#].*$/, '')}`;
    if (!/^@[A-Za-z0-9._]{2,30}$/.test(handle)) throw new HttpError(422, 'Enter your TikTok username, e.g. @myshop');
    await assertSocialAccountSlot(company!.id, 'TIKTOK', handle);
    const account = await prisma.socialAccount.upsert({
      where: { companyId_platform_pageId: { companyId: company!.id, platform: 'TIKTOK', pageId: handle } },
      create: {
        companyId: company!.id,
        platform: 'TIKTOK',
        pageId: handle,
        pageName: handle,
        accessTokenEncrypted: '',
        publishMode: 'ASSISTED',
        status: 'CONNECTED',
        connectedById: req.user!.id,
        connectedByName: req.user!.name,
      },
      update: { status: 'CONNECTED' },
      select: accountSelect,
    });
    await audit(req, 'commerce.social_connect', 'social_account', account.id, { companyId: company!.id, platform: 'TIKTOK', mode: account.publishMode });
    res.status(201).json({ account });
  }),
);

socialChannelsRouter.get(
  '/social/tiktok/connect',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const url = tiktokAuthorizeUrl(tiktokOAuthState(company!.id, req.user!.id));
    if (!url) throw new HttpError(409, 'TikTok API is not set up on this server (TIKTOK_CLIENT_KEY, TIKTOK_CLIENT_SECRET, TIKTOK_REDIRECT_URI).');
    res.json({ url });
  }),
);

/** TikTok redirects the owner's browser here after they approve AutoBooks. */
socialChannelsRouter.get(
  '/social/tiktok/callback',
  ah(async (req, res) => {
    const back = (q: string) => res.redirect(`${publicWebUrl()}/app/social?tiktok=${q}`);
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const st = readTiktokOAuthState(typeof req.query.state === 'string' ? req.query.state : '');
    if (!code || !st || st.userId !== req.user!.id) return back('error');
    const member = await prisma.companyMember.findFirst({ where: { companyId: st.companyId, userId: req.user!.id, status: 'ACTIVE', role: { in: ['OWNER', 'ADMIN'] } } });
    if (!member) return back('error');
    const { token, displayName } = await exchangeTiktokCode(code);
    try {
      await assertSocialAccountSlot(st.companyId, 'TIKTOK', token.open_id);
    } catch {
      return back('plan_limit');
    }
    const account = await prisma.socialAccount.upsert({
      where: { companyId_platform_pageId: { companyId: st.companyId, platform: 'TIKTOK', pageId: token.open_id } },
      create: {
        companyId: st.companyId,
        platform: 'TIKTOK',
        pageId: token.open_id,
        pageName: displayName,
        accessTokenEncrypted: encryptToken(token.access_token),
        refreshTokenEncrypted: encryptToken(token.refresh_token),
        tokenExpiresAt: new Date(Date.now() + token.expires_in * 1000),
        scopes: ['user.info.basic', 'video.publish'],
        publishMode: 'API',
        status: 'CONNECTED',
        connectedById: req.user!.id,
        connectedByName: req.user!.name,
      },
      update: {
        pageName: displayName,
        accessTokenEncrypted: encryptToken(token.access_token),
        refreshTokenEncrypted: encryptToken(token.refresh_token),
        tokenExpiresAt: new Date(Date.now() + token.expires_in * 1000),
        publishMode: 'API',
        status: 'CONNECTED',
      },
    });
    await audit(req, 'commerce.social_connect', 'social_account', account.id, { companyId: st.companyId, platform: 'TIKTOK', mode: 'API' });
    back('connected');
  }),
);

socialChannelsRouter.post(
  '/social/ai-captions',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        productIds: z.array(z.string().uuid()).min(1).max(10),
        lang: z.enum(['km', 'en', 'both']).default('both'),
        platforms: z.array(z.enum(SOCIAL_PLATFORMS)).min(1).default([...SOCIAL_PLATFORMS]),
        note: z.string().trim().max(300).optional(),
      }),
      req.body,
    );
    res.json(await generateCaptions({ companyId: company!.id, ...body }));
  }),
);

/** Post once → every selected channel. One post per channel, each with its own tracked order link. */
socialChannelsRouter.post(
  '/social/campaigns',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        name: z.string().trim().max(120).optional().nullable(),
        accountIds: z.array(z.string().uuid()).min(1, 'Pick at least one channel').max(10),
        caption: z.string().trim().min(2).max(4000),
        /** Optional caption per platform (TELEGRAM_CHANNEL / FACEBOOK_PAGE / TIKTOK); falls back to `caption`. */
        captions: z.record(z.enum(SOCIAL_PLATFORMS), z.string().trim().max(4000)).optional(),
        imageUrls: z.array(z.string().trim().min(1).max(1000)).max(10).default([]),
        videoUrl: z.string().trim().max(1000).optional().nullable(),
        productIds: z.array(z.string().uuid()).max(10).default([]),
        productLink: z.string().trim().url().max(1000).optional().nullable(),
        scheduledAt: z.string().datetime().optional().nullable(),
        publishNow: z.boolean().default(true),
      }),
      req.body,
    );
    const accounts = await prisma.socialAccount.findMany({ where: { id: { in: body.accountIds }, companyId: company!.id, status: 'CONNECTED' } });
    if (accounts.length !== new Set(body.accountIds).size) throw notFound('Connected channel');
    const hasMedia = Boolean(body.videoUrl) || body.imageUrls.length > 0;
    if (accounts.some((a) => a.platform === 'TIKTOK') && !hasMedia) throw new HttpError(422, 'TikTok needs a video or photos — add media or untick TikTok.');
    if (body.productIds.length) {
      const n = await prisma.product.count({ where: { companyId: company!.id, id: { in: body.productIds } } });
      if (n !== new Set(body.productIds).size) throw notFound('Product');
    }
    const scheduledAt = body.scheduledAt ? new Date(body.scheduledAt) : null;
    if (scheduledAt && scheduledAt.getTime() < Date.now() - 60_000) throw new HttpError(422, 'The schedule time is in the past.');

    const campaignId = randomUUID();
    const posts = [];
    for (const account of accounts) {
      const caption = body.captions?.[account.platform as (typeof SOCIAL_PLATFORMS)[number]]?.trim() || body.caption;
      let post = await withQuota(company!.id, 'social_posts', () =>
        prisma.socialPost.create({
          data: {
            companyId: company!.id,
            socialAccountId: account.id,
            campaignId,
            campaignName: body.name || null,
            caption,
            imageUrls: body.imageUrls as Prisma.InputJsonValue,
            videoUrl: body.videoUrl || null,
            productIds: body.productIds as Prisma.InputJsonValue,
            productLink: body.productLink ?? null,
            trackingCode: newTrackingCode(),
            status: scheduledAt ? 'SCHEDULED' : body.publishNow ? 'PUBLISHING' : 'DRAFT',
            scheduledAt,
            createdById: req.user!.id,
            createdByName: req.user!.name,
          },
        }),
      );
      if (!scheduledAt && body.publishNow) post = await publishSocialPost(post.id);
      posts.push(post);
    }
    await audit(req, 'commerce.social_campaign', 'social_campaign', campaignId, {
      companyId: company!.id,
      channels: accounts.map((a) => a.platform),
      results: posts.map((p) => p.status),
    });
    const full = await prisma.socialPost.findMany({ where: { campaignId }, include: postInclude, orderBy: { createdAt: 'asc' } });
    res.status(201).json({ campaignId, posts: full.map(withLink) });
  }),
);

socialChannelsRouter.get(
  '/social/campaigns',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const posts = await prisma.socialPost.findMany({
      where: { companyId: company!.id },
      include: { ...postInclude, _count: { select: { orders: { where: { status: { notIn: ['CANCELLED', 'REFUNDED'] } } } } } },
      orderBy: { createdAt: 'desc' },
      take: 150,
    });
    res.json({ items: posts.map(withLink) });
  }),
);

/** Publish now / retry a draft, failed or scheduled post. */
socialChannelsRouter.post(
  '/social/posts/:id/publish',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const claimed = await prisma.socialPost.updateMany({
      where: { id: req.params.id, companyId: company!.id, status: { in: ['DRAFT', 'FAILED', 'SCHEDULED'] } },
      data: { status: 'PUBLISHING', scheduledAt: null },
    });
    if (!claimed.count) throw new HttpError(409, 'This post is already published or being published.');
    await publishSocialPost(req.params.id);
    const post = await prisma.socialPost.findUniqueOrThrow({ where: { id: req.params.id }, include: postInclude });
    res.json({ post: withLink(post) });
  }),
);

/** Assisted TikTok: the owner posted it in the app — record it (and the video link, if they paste it). */
socialChannelsRouter.post(
  '/social/posts/:id/mark-posted',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const { externalPostUrl } = parse(z.object({ externalPostUrl: z.string().trim().url().max(500).optional().nullable() }), req.body);
    if (externalPostUrl && !/^https:\/\/(www\.|vm\.|vt\.|m\.)?tiktok\.com\//i.test(externalPostUrl)) throw new HttpError(422, 'Paste the TikTok video link (https://www.tiktok.com/…)');
    const done = await prisma.socialPost.updateMany({
      where: { id: req.params.id, companyId: company!.id, status: 'READY_TO_POST' },
      data: { status: 'PUBLISHED', publishedAt: new Date(), externalPostUrl: externalPostUrl ?? null, errorLog: null },
    });
    if (!done.count) throw new HttpError(409, 'Only posts waiting to be posted in the TikTok app can be marked as posted.');
    const post = await prisma.socialPost.findUniqueOrThrow({ where: { id: req.params.id }, include: postInclude });
    res.json({ post: withLink(post) });
  }),
);

socialChannelsRouter.get(
  '/social/performance',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const days = Math.min(365, Math.max(1, Number(req.query.days) || 30));
    res.json({ days, ...(await socialPerformance(company!.id, new Date(Date.now() - days * 86_400_000))) });
  }),
);
